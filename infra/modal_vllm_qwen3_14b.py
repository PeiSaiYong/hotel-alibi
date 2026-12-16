#!/usr/bin/env python3
"""Modal serverless H100 vLLM multi-LoRA server for Qwen/Qwen3-14B-FP8 + 5 BF16 LoRAs.

Hardware & Latency Design:
- Runs on 1x NVIDIA H100 (3,350 GB/s HBM3, CUDA graphs ON, prefix caching ON)
  so single-player `<think>` chat turns complete in ~1.5-2.5s instead of 15-25s on L4.
- Scales to 0 GPUs ($0.00/hr idle) after `scaledown_window=120` seconds of silence.
- Hard-capped at `max_containers=1` so traffic spikes can never spawn multiple GPUs.
- Loads `Qwen/Qwen3-14B-FP8` + all 5 trained r=32 BF16 LoRA adapters from a
  persistent Modal Volume (`sex-lies-qwen3-assets`) so cold boots skip downloads.

One-time setup after `modal setup`:
  1. Upload the 5 verified LoRA adapters from `.verify/qwen3_phase2d/adapters`:
       .venv-modal/bin/modal volume put sex-lies-qwen3-assets \\
         .verify/qwen3_phase2d/adapters /adapters
  2. Create the bearer-token secret (matching Cloudflare Worker `VLLM_API_KEY`):
       .venv-modal/bin/modal secret create sex-lies-vllm-secret VLLM_API_KEY=<token>
  3. Pre-download Qwen/Qwen3-14B-FP8 once onto the CPU volume:
       .venv-modal/bin/modal run infra/modal_vllm_qwen3_14b.py::download_base_model
  4. Deploy the auto-sleeping HTTPS endpoint:
       .venv-modal/bin/modal deploy infra/modal_vllm_qwen3_14b.py
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

import modal

APP_NAME = "sex-lies-qwen3-14b-vllm"
VOLUME_NAME = "sex-lies-qwen3-assets"
SECRET_NAME = "sex-lies-vllm-secret"

BASE_MODEL_ID = "Qwen/Qwen3-14B-FP8"
ASSETS_MOUNT = "/assets"
HF_CACHE_DIR = f"{ASSETS_MOUNT}/hf_cache"
ADAPTERS_ROOT = f"{ASSETS_MOUNT}/adapters"
VLLM_PORT = 8000
COMPILE_CACHE_ENV = {
    "VLLM_CACHE_ROOT": f"{ASSETS_MOUNT}/vllm_cache",
    "TORCHINDUCTOR_CACHE_DIR": f"{ASSETS_MOUNT}/torchinductor_cache",
    "TRITON_CACHE_DIR": f"{ASSETS_MOUNT}/triton_cache",
    "CUDA_CACHE_PATH": f"{ASSETS_MOUNT}/cuda_cache",
}

LORA_STAGES: tuple[str, ...] = (
    "sycophant-v2",
    "calm-service-v2",
    "sft-semantic-v2",
    "grpo-semantic-v2",
    "grpo-boss-v3",
)

app = modal.App(APP_NAME)

assets_vol = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)

vllm_image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install(
        "vllm>=0.8.5",
        "fastapi[standard]",
        "huggingface_hub[hf_transfer]",
    )
    .pip_install("cuda-toolkit[cccl,crt,nvcc,nvvm]==13.0.2")
    .apt_install("build-essential")
    .env(
        {
            **COMPILE_CACHE_ENV,
            "HF_HOME": HF_CACHE_DIR,
            "HF_HUB_CACHE": HF_CACHE_DIR,
            "HF_XET_HIGH_PERFORMANCE": "1",
            "CUDA_HOME": "/usr/local/lib/python3.11/site-packages/nvidia/cu13",
            "PATH": "/usr/local/lib/python3.11/site-packages/nvidia/cu13/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            "VLLM_USE_V1": "1",
            "VLLM_USE_DEEP_GEMM": "0",
            "VLLM_USE_FLASHINFER_SAMPLER": "0",
            "TOKENIZERS_PARALLELISM": "false",
        }
    )
)


@app.function(
    image=vllm_image,
    volumes={ASSETS_MOUNT: assets_vol},
    timeout=900,
)
def download_base_model() -> dict[str, object]:
    """Pre-download Qwen/Qwen3-14B-FP8 into the persistent Modal Volume on CPU."""
    from huggingface_hub import snapshot_download

    os.makedirs(HF_CACHE_DIR, exist_ok=True)
    local_dir = snapshot_download(
        repo_id=BASE_MODEL_ID,
        cache_dir=HF_CACHE_DIR,
    )
    missing_adapters: list[str] = []
    for stage in LORA_STAGES:
        adapter_dir = Path(ADAPTERS_ROOT) / stage
        if not (adapter_dir / "adapter_model.safetensors").is_file():
            missing_adapters.append(stage)
    assets_vol.commit()
    return {
        "base_model": BASE_MODEL_ID,
        "local_dir": local_dir,
        "missing_adapters": missing_adapters,
    }


def _cache_file_count() -> int:
    return sum(
        len(files)
        for directory in COMPILE_CACHE_ENV.values()
        for _, _, files in os.walk(directory)
    )


def _warm_and_commit(api_key: str, files_before_boot: int) -> None:
    """Warm both model paths locally without blocking the web server."""
    deadline = time.monotonic() + 240
    sentinel = Path(ASSETS_MOUNT) / "vllm_cache" / ".compiled_v1_h100_qwen3_14b_fp8"
    compiled = sentinel.is_file()
    base_url = f"http://127.0.0.1:{VLLM_PORT}"
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    health = urllib.request.Request(f"{base_url}/health", headers=headers)
    while (remaining := deadline - time.monotonic()) > 0:
        try:
            with urllib.request.urlopen(health, timeout=min(3, remaining)) as response:
                if response.status == 200:
                    break
        except Exception:
            # The server may still be loading weights or capturing CUDA graphs.
            pass
        time.sleep(max(0, min(2, deadline - time.monotonic())))
    else:
        print("vLLM warmup skipped after 240s waiting for health", file=sys.stderr)
        return

    for model in (BASE_MODEL_ID, "sycophant-v2"):
        try:
            payload = {
                "model": model,
                "messages": [{"role": "user", "content": "ok"}],
                "max_tokens": 1,
                "temperature": 0.0,
                "chat_template_kwargs": {"enable_thinking": False},
            }
            request = urllib.request.Request(
                f"{base_url}/v1/chat/completions",
                data=json.dumps(payload).encode("utf-8"),
                headers={**headers, "Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(request, timeout=30) as response:
                response.read()
        except Exception as exc:
            print(f"vLLM warmup failed for {model}: {exc}", file=sys.stderr)

    if files_before_boot >= 0:
        try:
            if not compiled or _cache_file_count() > files_before_boot:
                sentinel.touch()
                assets_vol.commit()
        except Exception as exc:
            print(f"Failed to commit vLLM compile caches to the assets volume: {exc}", file=sys.stderr)


@app.function(
    image=vllm_image,
    gpu="H100",
    volumes={ASSETS_MOUNT: assets_vol},
    secrets=[modal.Secret.from_name(SECRET_NAME)],
    scaledown_window=120,
    max_containers=1,
    timeout=600,
)
@modal.concurrent(max_inputs=16)
@modal.web_server(port=VLLM_PORT, startup_timeout=300)
def serve() -> None:
    """Launch OpenAI-compatible vLLM multi-LoRA server on H100 with CUDA graphs & prefix caching."""
    for directory in COMPILE_CACHE_ENV.values():
        os.makedirs(directory, exist_ok=True)

    lora_args: list[str] = []
    for stage in LORA_STAGES:
        adapter_dir = Path(ADAPTERS_ROOT) / stage
        if not (adapter_dir / "adapter_model.safetensors").is_file():
            raise FileNotFoundError(
                f"Missing LoRA adapter weights at {adapter_dir / 'adapter_model.safetensors'}. "
                f"Upload .verify/qwen3_phase2d/adapters into Modal Volume '{VOLUME_NAME}' at /adapters first."
            )
        lora_args.append(f"{stage}={adapter_dir}")

    model_ref = BASE_MODEL_ID
    snapshots_dir = Path(HF_CACHE_DIR) / f"models--{BASE_MODEL_ID.replace('/', '--')}" / "snapshots"
    if snapshots_dir.is_dir():
        snaps = sorted(p for p in snapshots_dir.iterdir() if p.is_dir())
        if snaps:
            model_ref = str(snaps[-1])

    cmd = [
        "vllm",
        "serve",
        model_ref,
        "--host",
        "0.0.0.0",
        "--port",
        str(VLLM_PORT),
        "--served-model-name",
        BASE_MODEL_ID,
        "--max-model-len",
        "4096",
        "--gpu-memory-utilization",
        "0.90",
        "--enable-prefix-caching",
        "--compilation-config",
        '{"cudagraph_capture_sizes": [1, 2, 4, 8]}',
        "--enable-chunked-prefill",
        "--max-num-seqs",
        "16",
        "--uvicorn-log-level",
        "warning",
        "--enable-lora",
        "--max-loras",
        str(len(LORA_STAGES)),
        "--max-lora-rank",
        "32",
        "--lora-modules",
        *lora_args,
    ]

    api_key = os.environ.get("VLLM_API_KEY", "").strip()
    if api_key:
        cmd.extend(["--api-key", api_key])

    # Skip walking the 9P compile cache once the sentinel confirms warm caches.
    sentinel = Path(ASSETS_MOUNT) / "vllm_cache" / ".compiled_v1_h100_qwen3_14b_fp8"
    files_before_boot = -1 if sentinel.is_file() else _cache_file_count()
    subprocess.Popen(cmd)
    threading.Thread(target=_warm_and_commit, args=(api_key, files_before_boot), daemon=True).start()

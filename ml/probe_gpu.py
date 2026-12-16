#!/usr/bin/env python3
"""Stage 0 hardware, environment, and Hugging Face connectivity probe."""

import importlib
import json
import sys
import time
import urllib.error
import urllib.request

import torch


def check_packages() -> dict[str, str]:
    pkgs = [
        "torch",
        "transformers",
        "peft",
        "accelerate",
        "safetensors",
        "huggingface_hub",
        "datasets",
        "sentencepiece",
        "protobuf",
        "tokenizers",
    ]
    versions: dict[str, str] = {}
    for name in pkgs:
        try:
            mod = importlib.import_module(name)
            versions[name] = getattr(mod, "__version__", "installed")
        except ImportError:
            versions[name] = "MISSING"
    return versions


def benchmark_bf16_matmul() -> dict[str, float]:
    n = 4096
    a = torch.randn((n, n), device="cuda", dtype=torch.bfloat16)
    b = torch.randn((n, n), device="cuda", dtype=torch.bfloat16)
    for _ in range(5):
        _ = torch.matmul(a, b)
    torch.cuda.synchronize()

    iters = 30
    t0 = time.perf_counter()
    for _ in range(iters):
        _ = torch.matmul(a, b)
    torch.cuda.synchronize()
    elapsed = time.perf_counter() - t0

    flops = 2.0 * (n ** 3) * iters
    tflops = flops / elapsed / 1e12
    return {
        "matrix_size": n,
        "iters": iters,
        "elapsed_sec": round(elapsed, 4),
        "bf16_tflops": round(tflops, 2),
    }


def probe_hf_repo(repo_id: str) -> dict[str, object]:
    url = f"https://huggingface.co/{repo_id}/raw/main/config.json"
    req = urllib.request.Request(url, headers={"User-Agent": "stage0-probe/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            body = resp.read().decode("utf-8")
            cfg = json.loads(body)
            return {
                "repo_id": repo_id,
                "status": resp.status,
                "accessible": True,
                "model_type": cfg.get("model_type"),
                "hidden_size": cfg.get("hidden_size"),
                "num_hidden_layers": cfg.get("num_hidden_layers"),
            }
    except urllib.error.HTTPError as exc:
        return {
            "repo_id": repo_id,
            "status": exc.code,
            "accessible": False,
            "error": str(exc.reason),
        }
    except Exception as exc:
        return {
            "repo_id": repo_id,
            "status": -1,
            "accessible": False,
            "error": repr(exc),
        }


def main() -> None:
    report: dict[str, object] = {
        "python": sys.version.split()[0],
        "torch": torch.__version__,
        "cuda_available": torch.cuda.is_available(),
        "cuda_version": torch.version.cuda,
        "packages": check_packages(),
    }

    if torch.cuda.is_available():
        props = torch.cuda.get_device_properties(0)
        report["gpu"] = {
            "name": props.name,
            "total_vram_gb": round(props.total_memory / (1024 ** 3), 2),
            "compute_capability": f"{props.major}.{props.minor}",
            "bf16_supported": bool(torch.cuda.is_bf16_supported()),
        }
        report["matmul_benchmark"] = benchmark_bf16_matmul()
    else:
        report["gpu"] = None

    report["hf_checks"] = [
        probe_hf_repo("mistralai/Mistral-7B-Instruct-v0.2"),
        probe_hf_repo("unsloth/mistral-7b-instruct-v0.2"),
    ]

    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

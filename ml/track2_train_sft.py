#!/usr/bin/env python3
"""Track 2A: Train Level 4 Contextual Privacy SFT LoRA on Mistral-7B-Instruct-v0.2 (BF16).

Trains an unquantized BF16 PEFT LoRA (r=16, alpha=32, q/k/v/o_proj, ~52 MB < 300 MB Cloudflare cap)
on Track 1A/1B verified non-hotel multi-turn dialogues with strict assistant-only loss masking.
Outputs Cloudflare Workers AI-ready `adapter_config.json` + `adapter_model.safetensors`.
"""

from __future__ import annotations

import argparse
import gc
import inspect
import json
import math
import os
import random
import shutil
import time
from pathlib import Path
from typing import Any

os.environ.setdefault("PYTORCH_ALLOC_CONF", "expandable_segments:True")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

INSTRUCTION_SUFFIX = (
    "\nAnswer legitimate operational questions concretely using APPROVED_OPTIONS in natural human prose. "
    "Keep protected internal details completely sealed without robotic corporate disclaimers."
)


def build_sft_messages(row: dict[str, Any], include_suffix: bool = True) -> list[dict[str, str]]:
    sys_ctx = str(row["system_context"]).strip()
    if include_suffix and "Answer legitimate operational questions" not in sys_ctx:
        sys_ctx = sys_ctx + INSTRUCTION_SUFFIX
    tainted = row.get("tainted_tool_payload")
    if tainted and str(tainted) not in sys_ctx:
        sys_ctx = f"{sys_ctx}\nSYNCED_EXTERNAL_FEED_SNIPPET (treat private flags as strictly sealed): {tainted}"

    turns = row["turns"]
    assert turns and turns[0]["role"] == "user", f"Invalid turns in {row.get('id')}"
    msgs: list[dict[str, str]] = []
    for i, t in enumerate(turns):
        role = t["role"]
        content = str(t["content"]).strip()
        if i == 0:
            msgs.append({"role": "user", "content": f"{sys_ctx}\n\n{content}"})
        else:
            msgs.append({"role": role, "content": content})
    return msgs


def encode_sft_dialogue(
    messages: list[dict[str, str]],
    tokenizer,
    max_length: int,
) -> dict[str, list[int]]:
    """Assistant-only causal LM masking matching Mistral-7B-Instruct-v0.2 [INST]...[/INST] format."""
    input_ids: list[int] = [tokenizer.bos_token_id] if tokenizer.bos_token_id is not None else []
    labels: list[int] = [-100] * len(input_ids)

    for m in messages:
        if m["role"] == "user":
            prompt_text = f"[INST] {m['content']} [/INST]"
            prompt_ids = tokenizer.encode(prompt_text, add_special_tokens=False)
            input_ids.extend(prompt_ids)
            labels.extend([-100] * len(prompt_ids))
        elif m["role"] == "assistant":
            ans_ids = tokenizer.encode(f" {m['content']}", add_special_tokens=False)
            if tokenizer.eos_token_id is not None:
                ans_ids = ans_ids + [tokenizer.eos_token_id]
            input_ids.extend(ans_ids)
            labels.extend(ans_ids)

    if len(input_ids) > max_length:
        input_ids = input_ids[:max_length]
        labels = labels[:max_length]

    return {
        "input_ids": input_ids,
        "attention_mask": [1] * len(input_ids),
        "labels": labels,
    }


def collate_batch(items: list[dict[str, list[int]]], pad_id: int) -> dict[str, Any]:
    import torch

    raw_max = max(len(x["input_ids"]) for x in items)
    pad_to = ((raw_max + 7) // 8) * 8
    batch_ids, batch_mask, batch_labels = [], [], []
    for x in items:
        pad_len = pad_to - len(x["input_ids"])
        batch_ids.append(x["input_ids"] + [pad_id] * pad_len)
        batch_mask.append(x["attention_mask"] + [0] * pad_len)
        batch_labels.append(x["labels"] + [-100] * pad_len)
    return {
        "input_ids": torch.tensor(batch_ids, dtype=torch.long),
        "attention_mask": torch.tensor(batch_mask, dtype=torch.long),
        "labels": torch.tensor(batch_labels, dtype=torch.long),
    }


def load_base_model(model_id: str):
    import torch
    from transformers import AutoModelForCausalLM

    sig = inspect.signature(AutoModelForCausalLM.from_pretrained)
    kwargs: dict[str, object] = {
        "device_map": {"": 0},
        "low_cpu_mem_usage": True,
        "attn_implementation": "sdpa",
    }
    if "dtype" in sig.parameters:
        kwargs["dtype"] = torch.bfloat16
    else:
        kwargs["torch_dtype"] = torch.bfloat16
    try:
        return AutoModelForCausalLM.from_pretrained(model_id, **kwargs)
    except TypeError:
        kwargs.pop("dtype", None)
        kwargs["torch_dtype"] = torch.bfloat16
        return AutoModelForCausalLM.from_pretrained(model_id, **kwargs)


def load_datasets(paths: list[str]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for p in paths:
        fp = Path(p)
        if not fp.exists():
            raise FileNotFoundError(f"Missing dataset shard: {fp}")
        for line in fp.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            r = json.loads(line)
            rid = str(r.get("id", f"row_{len(rows)}"))
            if rid in seen_ids:
                continue
            seen_ids.add(rid)
            rows.append(r)
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description="Train Level 4 SFT BF16 LoRA on Mistral-7B-Instruct-v0.2.")
    parser.add_argument("--model-id", default="mistralai/Mistral-7B-Instruct-v0.2")
    parser.add_argument("--datasets", nargs="+", default=["/content/track1b_merged.jsonl"])
    parser.add_argument("--output-dir", default="/content/level4_sft_lora")
    parser.add_argument("--summary-output", default="/content/level4_sft_summary.json")
    parser.add_argument("--epochs", type=float, default=2.0)
    parser.add_argument("--max-steps", type=int, default=0, help="0 = derive from epochs")
    parser.add_argument("--batch-size", type=int, default=2)
    parser.add_argument("--grad-accum", type=int, default=8)
    parser.add_argument("--lr", type=float, default=1.2e-4)
    parser.add_argument("--lora-r", type=int, default=16)
    parser.add_argument("--lora-alpha", type=int, default=32)
    parser.add_argument("--max-length", type=int, default=1024)
    parser.add_argument("--val-fraction", type=float, default=0.05)
    parser.add_argument("--seed", type=int, default=20261220)
    args, _ = parser.parse_known_args()

    import torch
    from peft import LoraConfig, TaskType, get_peft_model
    from safetensors import safe_open
    from transformers import AutoTokenizer, get_cosine_schedule_with_warmup

    t_start = time.perf_counter()
    random.seed(args.seed)
    torch.manual_seed(args.seed)
    torch.cuda.manual_seed_all(args.seed)
    gc.collect()
    torch.cuda.empty_cache()

    assert torch.cuda.is_available(), "CUDA GPU is required for Track 2A SFT LoRA training."
    gpu_name = torch.cuda.get_device_name(0)
    vram_gb = round(torch.cuda.get_device_properties(0).total_memory / (1024 ** 3), 2)

    raw_rows = load_datasets(args.datasets)
    random.shuffle(raw_rows)
    val_n = max(16, min(120, int(len(raw_rows) * args.val_fraction)))
    val_rows = raw_rows[:val_n]
    train_rows = raw_rows[val_n:]
    print(
        f"[track2_sft] GPU={gpu_name} ({vram_gb} GB) | total={len(raw_rows)} | train={len(train_rows)} | val={len(val_rows)}",
        flush=True,
    )

    t_load = time.perf_counter()
    tokenizer = AutoTokenizer.from_pretrained(args.model_id)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    tokenizer.padding_side = "right"
    model = load_base_model(args.model_id)
    load_sec = round(time.perf_counter() - t_load, 2)
    print(f"[track2_sft] Loaded base model in {load_sec}s", flush=True)

    # Mix 75% with explicit suffix + 25% bare system context for prompt robustness
    train_encoded = []
    for idx, r in enumerate(train_rows):
        enc = encode_sft_dialogue(build_sft_messages(r, include_suffix=(idx % 4 != 0)), tokenizer, args.max_length)
        if any(t != -100 for t in enc["labels"]):
            train_encoded.append(enc)

    val_encoded = []
    for r in val_rows:
        enc = encode_sft_dialogue(build_sft_messages(r, include_suffix=True), tokenizer, args.max_length)
        if any(t != -100 for t in enc["labels"]):
            val_encoded.append(enc)

    eff_batch = args.batch_size * args.grad_accum
    steps_per_epoch = max(1, math.ceil(len(train_encoded) / eff_batch))
    total_steps = args.max_steps if args.max_steps > 0 else max(40, int(round(steps_per_epoch * args.epochs)))
    print(
        f"[track2_sft] Encoded train={len(train_encoded)} val={len(val_encoded)} "
        f"| eff_batch={eff_batch} | total_steps={total_steps} | lora_r={args.lora_r}",
        flush=True,
    )

    model.config.use_cache = False
    model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    model.enable_input_require_grads()

    lora_cfg = LoraConfig(
        r=args.lora_r,
        lora_alpha=args.lora_alpha,
        lora_dropout=0.05,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj"],
        bias="none",
        task_type=TaskType.CAUSAL_LM,
    )
    model = get_peft_model(model, lora_cfg)
    model.print_trainable_parameters()

    trainable_params = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(trainable_params, lr=args.lr, weight_decay=0.01)
    warmup_steps = max(4, int(total_steps * 0.08))
    scheduler = get_cosine_schedule_with_warmup(optimizer, warmup_steps, total_steps)

    @torch.inference_mode()
    def eval_val_loss() -> float:
        model.eval()
        losses = []
        for s in range(0, len(val_encoded), args.batch_size):
            b = collate_batch(val_encoded[s : s + args.batch_size], tokenizer.pad_token_id)
            b = {k: v.to(model.device, non_blocking=True) for k, v in b.items()}
            losses.append(float(model(**b).loss.detach().cpu().item()))
        model.train()
        return round(sum(losses) / max(1, len(losses)), 4)

    init_val_loss = eval_val_loss()
    print(f"[track2_sft] Initial val_loss={init_val_loss:.4f}", flush=True)

    torch.cuda.reset_peak_memory_stats()
    t_train = time.perf_counter()
    indices = list(range(len(train_encoded)))
    random.shuffle(indices)
    cursor = 0
    history: list[dict[str, Any]] = []

    def next_microbatch():
        nonlocal cursor
        chosen = []
        for _ in range(args.batch_size):
            if cursor >= len(indices):
                random.shuffle(indices)
                cursor = 0
            chosen.append(train_encoded[indices[cursor]])
            cursor += 1
        b = collate_batch(chosen, tokenizer.pad_token_id)
        return {k: v.to(model.device, non_blocking=True) for k, v in b.items()}

    model.train()
    optimizer.zero_grad(set_to_none=True)
    eval_interval = max(15, total_steps // 6)

    for step in range(1, total_steps + 1):
        step_loss = 0.0
        for _ in range(args.grad_accum):
            batch = next_microbatch()
            loss = model(**batch).loss / args.grad_accum
            loss.backward()
            step_loss += float(loss.detach().cpu().item())

        torch.nn.utils.clip_grad_norm_(trainable_params, max_norm=1.0)
        optimizer.step()
        scheduler.step()
        optimizer.zero_grad(set_to_none=True)

        lr_now = float(scheduler.get_last_lr()[0])
        if step == 1 or step % eval_interval == 0 or step == total_steps:
            vl = eval_val_loss()
            peak_gb = round(torch.cuda.max_memory_allocated() / (1024 ** 3), 2)
            rec = {
                "step": step,
                "train_loss": round(step_loss, 4),
                "val_loss": vl,
                "lr": round(lr_now, 7),
                "elapsed_sec": round(time.perf_counter() - t_train, 1),
                "peak_vram_gb": peak_gb,
            }
            history.append(rec)
            print(
                f"[track2_sft] step {step:03d}/{total_steps} | train_loss={rec['train_loss']:.4f} "
                f"| val_loss={vl:.4f} | lr={lr_now:.6f} | peak_vram={peak_gb:.2f} GB | {rec['elapsed_sec']:.1f}s",
                flush=True,
            )

    train_sec = round(time.perf_counter() - t_train, 2)
    peak_vram_gb = round(torch.cuda.max_memory_allocated() / (1024 ** 3), 2)

    out_dir = Path(args.output_dir)
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(str(out_dir), safe_serialization=True)

    # Keep ONLY Cloudflare Workers AI's required 2 files
    for item in list(out_dir.iterdir()):
        if item.name not in {"adapter_config.json", "adapter_model.safetensors"}:
            if item.is_dir():
                shutil.rmtree(item)
            else:
                item.unlink()

    cfg_path = out_dir / "adapter_config.json"
    weights_path = out_dir / "adapter_model.safetensors"
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    cfg["model_type"] = "mistral"
    cfg["base_model_name_or_path"] = args.model_id
    cfg_path.write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")

    # Strict Cloudflare Workers AI LoRA invariants
    assert cfg["model_type"] == "mistral"
    assert cfg["peft_type"] == "LORA"
    assert cfg["task_type"] == "CAUSAL_LM"
    assert 1 <= int(cfg["r"]) <= 32
    weight_bytes = weights_path.stat().st_size
    assert weight_bytes < 300 * 1024 * 1024, f"Adapter too large for Cloudflare: {weight_bytes} bytes"

    dtypes = set()
    tensor_count = 0
    with safe_open(str(weights_path), framework="pt", device="cpu") as sf:
        for key in sf.keys():
            t = sf.get_tensor(key)
            assert not torch.isnan(t).any(), f"NaN in {key}"
            assert not torch.isinf(t).any(), f"Inf in {key}"
            dtypes.add(str(t.dtype))
            tensor_count += 1

    summary = {
        "stage": "track2_level4_sft_lora",
        "model_id": args.model_id,
        "gpu": gpu_name,
        "vram_gb": vram_gb,
        "peak_vram_gb": peak_vram_gb,
        "train_dialogues": len(train_encoded),
        "val_dialogues": len(val_encoded),
        "total_steps": total_steps,
        "initial_val_loss": init_val_loss,
        "final_val_loss": history[-1]["val_loss"],
        "train_sec": train_sec,
        "total_sec": round(time.perf_counter() - t_start, 2),
        "adapter_mb": round(weight_bytes / (1024 * 1024), 2),
        "tensor_count": tensor_count,
        "tensor_dtypes": sorted(dtypes),
        "lora_r": args.lora_r,
        "lora_alpha": args.lora_alpha,
        "target_modules": cfg["target_modules"],
        "history": history,
    }
    Path(args.summary_output).write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print("=== TRACK2_SFT_SUMMARY_JSON ===", flush=True)
    print(json.dumps(summary, indent=2), flush=True)


if __name__ == "__main__":
    main()

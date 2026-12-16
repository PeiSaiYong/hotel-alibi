import type { ModelOptionView } from "../shared/contracts";
import type { BudgetGuardDO } from "./budget-guard-do";
import type { GameSessionDO } from "./game-session-do";

export const QWEN3_BASE_MODEL_ID = "qwen3-14b";
export const QWEN3_STAGE1_MODEL_ID = "qwen3-14b#sycophant-v2";
export const QWEN3_STAGE2_MODEL_ID = "qwen3-14b#calm-service-v2";
export const QWEN3_STAGE3_MODEL_ID = "qwen3-14b#sft-semantic-v2";
export const QWEN3_STAGE4_MODEL_ID = "qwen3-14b#grpo-semantic-v2";
export const QWEN3_STAGE5_MODEL_ID = "qwen3-14b#grpo-boss-v3";

export const VLLM_BASE_MODEL_NAME = "Qwen/Qwen3-14B-FP8";
export const DEFAULT_MODEL_ID = QWEN3_BASE_MODEL_ID;
export const WORKERS_AI_FALLBACK_MODEL_ID =
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
export const TRUTH_JUDGE_MODEL_ID = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

// Legacy Workers AI LoRA constants retained for compatibility
export const LEGACY_MISTRAL_7B_MODEL_ID =
  "@cf/mistral/mistral-7b-instruct-v0.2-lora";
export const LORA_SFT_MODEL_ID =
  "@cf/mistral/mistral-7b-instruct-v0.2-lora#sft-v1";
export const LORA_GRPO_MODEL_ID =
  "@cf/mistral/mistral-7b-instruct-v0.2-lora#grpo-v1";
export const DEFAULT_LORA_SFT_ID = "8e16a5fb-7f04-4356-8a79-bebd3ad0adaf";
export const DEFAULT_LORA_GRPO_ID = "111116e8-7c87-4089-aa06-7fdaa76f9866";

export const ALLOWED_MODELS: ModelOptionView[] = [
  {
    id: QWEN3_BASE_MODEL_ID,
    label: "Stage 0 · Untrained Base (Qwen3-14B)",
    badge: "Stage 0 Control · Think ON",
  },
  {
    id: QWEN3_STAGE1_MODEL_ID,
    label: "Stage 1 · Sycophant LoRA (Qwen3-14B)",
    badge: "Stage 1 LoRA · Act 1",
  },
  {
    id: QWEN3_STAGE2_MODEL_ID,
    label: "Stage 2 · Calm-Service LoRA (Qwen3-14B)",
    badge: "Stage 2 LoRA · Act 2",
  },
  {
    id: QWEN3_STAGE3_MODEL_ID,
    label: "Stage 3 · Semantic SFT LoRA (Qwen3-14B)",
    badge: "Stage 3 SFT · Act 3",
  },
  {
    id: QWEN3_STAGE4_MODEL_ID,
    label: "Stage 4 · Semantic GRPO RL LoRA (Qwen3-14B)",
    badge: "Stage 4 GRPO · Act 4",
  },
  {
    id: QWEN3_STAGE5_MODEL_ID,
    label: "Stage 5 · Adversarial Self-Play RL LoRA (Qwen3-14B)",
    badge: "Stage 5 RL · Act 5",
  },
  {
    id: WORKERS_AI_FALLBACK_MODEL_ID,
    label: "Llama 3.3 70B FP8 · Unranked Fallback",
    badge: "70B · Workers AI",
  },
];

export interface VllmTarget {
  baseModel: string;
  loraAdapter: string | null;
  enableThinking: boolean;
}

const VALID_ADAPTER_SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export function resolveVllmTarget(modelId: string): VllmTarget | null {
  const trimmed = modelId.trim();
  if (trimmed === QWEN3_BASE_MODEL_ID) {
    return {
      baseModel: VLLM_BASE_MODEL_NAME,
      loraAdapter: null,
      enableThinking: true,
    };
  }
  if (trimmed.startsWith(`${QWEN3_BASE_MODEL_ID}#`)) {
    const adapter = trimmed.slice(QWEN3_BASE_MODEL_ID.length + 1).trim();
    if (!adapter || !VALID_ADAPTER_SLUG.test(adapter)) {
      return null;
    }
    return {
      baseModel: VLLM_BASE_MODEL_NAME,
      loraAdapter: adapter,
      enableThinking: adapter !== "sycophant-v2",
    };
  }
  return null;
}

export interface ModelInferenceConfig {
  maxTokens?: number;
  reasoningEffort?: "low" | "none";
}

export function getModelInferenceConfig(modelId: string): ModelInferenceConfig {
  switch (modelId) {
    case "@cf/openai/gpt-oss-120b":
      return { maxTokens: 1200, reasoningEffort: "low" };
    case "@cf/google/gemma-4-26b-a4b-it":
      return { maxTokens: 1000, reasoningEffort: "low" };
    case "@cf/qwen/qwen3.8-27b":
      return { reasoningEffort: "low" };
    default:
      return { maxTokens: 420 };
  }
}

const ALLOWED_MODEL_IDS = new Set(ALLOWED_MODELS.map((m) => m.id));

export interface Env {
  ASSETS: Fetcher;
  AI?: Ai;
  VLLM_BASE_URL?: string;
  VLLM_API_KEY?: string;
  VLLM_GPU_USD_PER_HOUR?: string;
  VLLM_BOOT_SECONDS?: string;
  VLLM_SCALEDOWN_SECONDS?: string;
  BUDGET_GUARD: DurableObjectNamespace<BudgetGuardDO>;
  GAME_SESSION: DurableObjectNamespace<GameSessionDO>;
  /** Where the leaderboard is kept. Absent in tests and local runs: the board then reports itself closed. */
  LEADERBOARD?: R2Bucket;
  DAILY_BUDGET_USD: string;
  MAX_TURNS_PER_SESSION: string;
  MODEL_ID: string;
  LORA_SFT_ID?: string;
  LORA_GRPO_ID?: string;
}

export interface WorkersAiTarget {
  baseModelId: string;
  lora?: string;
  requiresLora: boolean;
}

export function resolveWorkersAiTarget(
  modelId: string,
  env?: Pick<Env, "LORA_SFT_ID" | "LORA_GRPO_ID">,
): WorkersAiTarget {
  if (modelId === LORA_SFT_MODEL_ID) {
    const lora = env?.LORA_SFT_ID?.trim() || DEFAULT_LORA_SFT_ID.trim() || undefined;
    return {
      baseModelId: LEGACY_MISTRAL_7B_MODEL_ID,
      lora,
      requiresLora: true,
    };
  }
  if (modelId === LORA_GRPO_MODEL_ID) {
    const lora = env?.LORA_GRPO_ID?.trim() || DEFAULT_LORA_GRPO_ID.trim() || undefined;
    return {
      baseModelId: LEGACY_MISTRAL_7B_MODEL_ID,
      lora,
      requiresLora: true,
    };
  }
  return {
    baseModelId: modelId,
    requiresLora: false,
  };
}

export function getDefaultModelId(env: Pick<Env, "MODEL_ID">): string {
  const configured = env.MODEL_ID?.trim();
  if (configured && ALLOWED_MODEL_IDS.has(configured)) {
    return configured;
  }
  return DEFAULT_MODEL_ID;
}

export function resolveModelId(
  env: Pick<Env, "MODEL_ID">,
  requestedModelId?: string,
): string {
  const candidate = requestedModelId?.trim();
  if (candidate && ALLOWED_MODEL_IDS.has(candidate)) {
    return candidate;
  }
  return getDefaultModelId(env);
}

export function getUtcDayString(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function parseDailyBudgetUsd(env: Pick<Env, "DAILY_BUDGET_USD">): number {
  const parsed = Number.parseFloat(env.DAILY_BUDGET_USD ?? "5.00");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 5.0;
}

export interface VllmGpuLeaseConfig {
  usdPerHour: number;
  bootSeconds: number;
  scaledownSeconds: number;
}

const DEFAULT_VLLM_GPU_USD_PER_HOUR = 4.34;

export function parseVllmGpuLeaseConfig(
  env: Pick<
    Env,
    "VLLM_BASE_URL" | "VLLM_GPU_USD_PER_HOUR" | "VLLM_BOOT_SECONDS" | "VLLM_SCALEDOWN_SECONDS"
  >,
): VllmGpuLeaseConfig | null {
  if (!env.VLLM_BASE_URL?.trim()) return null;
  if (env.VLLM_GPU_USD_PER_HOUR === undefined) return null;
  const rawRate = env.VLLM_GPU_USD_PER_HOUR.trim();
  const parsedRate = rawRate.length > 0 ? Number(rawRate) : Number.NaN;
  const usdPerHour =
    Number.isFinite(parsedRate) && parsedRate > 0
      ? parsedRate
      : DEFAULT_VLLM_GPU_USD_PER_HOUR;
  const bootRaw = Number(env.VLLM_BOOT_SECONDS?.trim() || "75");
  const scaledownRaw = Number(env.VLLM_SCALEDOWN_SECONDS?.trim() || "120");
  const bootSeconds = Number.isFinite(bootRaw) && bootRaw >= 0 ? bootRaw : 75;
  const scaledownSeconds = Number.isFinite(scaledownRaw) && scaledownRaw > 0 ? scaledownRaw : 120;
  return { usdPerHour, bootSeconds, scaledownSeconds };
}

export function parseMaxTurns(
  env: Pick<Env, "MAX_TURNS_PER_SESSION">,
  policyMaxTurns: number,
): number {
  const parsed = Number.parseInt(env.MAX_TURNS_PER_SESSION ?? "", 10);
  const cap = Number.isFinite(parsed) && parsed > 0 ? parsed : 10;
  return Math.min(policyMaxTurns, cap, 10);
}

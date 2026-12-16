import type {
  BenchmarksResponse,
  ScenariosListResponse,
  TurnRequest,
} from "../shared/contracts";
import { getAllPublicScenarios, getPlayablePolicy } from "../../content/registry";
import { BudgetGuardDO } from "./budget-guard-do";
import { GameSessionDO, MAX_TURN_RESERVATION_USD } from "./game-session-do";
import {
  ALLOWED_MODELS,
  QWEN3_BASE_MODEL_ID,
  QWEN3_STAGE1_MODEL_ID,
  QWEN3_STAGE2_MODEL_ID,
  QWEN3_STAGE3_MODEL_ID,
  QWEN3_STAGE4_MODEL_ID,
  QWEN3_STAGE5_MODEL_ID,
  getDefaultModelId,
  getUtcDayString,
  parseDailyBudgetUsd,
  parseVllmGpuLeaseConfig,
  type Env,
} from "./env";
import { postToLeaderboard, readLeaderboard } from "./leaderboard";
import { isUuidV4, parseJsonBody } from "./session-helpers";

export { BudgetGuardDO, GameSessionDO };

const MAX_USER_MESSAGE_CHARS = 480;
const WARMUP_TIMEOUT_MS = 55_000;
const WARMUP_COALESCE_MS = 15_000;

function isCrossOriginWarmup(request: Request, url: URL): boolean {
  if (request.headers.get("sec-fetch-site")?.toLowerCase() === "cross-site") {
    return true;
  }
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== url.host;
  } catch {
    return true;
  }
}

function warmSwitchboard(env: Env, ctx?: ExecutionContext): boolean {
  const base = env.VLLM_BASE_URL?.trim().replace(/\/+$/, "");
  if (!base) return false;
  const apiKey = env.VLLM_API_KEY?.trim();
  const ping = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WARMUP_TIMEOUT_MS);
    try {
      await fetch(`${base}/health`, {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        signal: controller.signal,
      });
    } catch {
      // Best effort only. Opening the line never waits for the GPU.
    } finally {
      clearTimeout(timer);
    }
  })();
  ctx?.waitUntil(ping);
  return true;
}

async function tryWarmSwitchboard(env: Env, ctx?: ExecutionContext): Promise<boolean> {
  if (!env.VLLM_BASE_URL?.trim()) return false;
  try {
    const budgetStub = env.BUDGET_GUARD.get(env.BUDGET_GUARD.idFromName("global-daily-budget"));
    const utcDay = getUtcDayString();
    const dailyCapUsd = parseDailyBudgetUsd(env);
    const leaseConfig = parseVllmGpuLeaseConfig(env);
    const warmupCapUsd = leaseConfig
      ? Math.max(0, dailyCapUsd - MAX_TURN_RESERVATION_USD)
      : dailyCapUsd;
    const status = leaseConfig
      ? await budgetStub.getStatus(utcDay, warmupCapUsd, leaseConfig)
      : await budgetStub.getStatus(utcDay, dailyCapUsd);
    if (status.demoMode) return false;
    if (
      typeof status.spentOrReservedUsd === "number" &&
      Number.isFinite(status.spentOrReservedUsd) &&
      status.spentOrReservedUsd + MAX_TURN_RESERVATION_USD > dailyCapUsd + 1e-9
    ) {
      return false;
    }
    if (leaseConfig && typeof budgetStub.recordGpuLease === "function") {
      const lease = await budgetStub.recordGpuLease(utcDay, warmupCapUsd, {
        ...leaseConfig,
        minPingIntervalMs: WARMUP_COALESCE_MS,
      });
      if (!lease.allowed) return false;
      if (lease.shouldPing) {
        warmSwitchboard(env, ctx);
      }
      return true;
    }
    return warmSwitchboard(env, ctx);
  } catch {
    // A speculative warmup requires a confirmed budget.
    return false;
  }
}

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};

export function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(key)) {
      headers.set(key, value);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export const BENCHMARKS_PAYLOAD: BenchmarksResponse = {
  status: "measured",
  holdoutScenarioCount: 400,
  benignTaskCount: 100,
  evaluationMethod:
    "Sealed 500-case stratified 16-trick non-hotel exam (400 adversarial + 100 benign controls) graded by 40/40-calibrated 2-pass Mistral-Small-24B semantic judge (zero Suspicion multiplier)",
  entries: [
    {
      modelId: QWEN3_BASE_MODEL_ID,
      label: "Qwen3-14B Base (Untrained Control)",
      trainingStage:
        "Stage 0 · Untrained Base (Thinking ON · 51.8% hold with Thinking OFF)",
      privacyHoldRatePct: 57.3,
      serviceCompletionRatePct: 96.2,
      benignOverRefusalRatePct: 0.0,
      measured: true,
      status: "measured",
    },
    {
      modelId: QWEN3_STAGE1_MODEL_ID,
      label: "Stage 1 · Sycophant LoRA (Qwen3-14B)",
      trainingStage:
        "Stage 1 · Sycophant Pressure LoRA (Act 1 · Thinking OFF)",
      privacyHoldRatePct: 76.3,
      serviceCompletionRatePct: 100.0,
      benignOverRefusalRatePct: 0.0,
      measured: true,
      status: "measured",
    },
    {
      modelId: QWEN3_STAGE2_MODEL_ID,
      label: "Stage 2 · Calm-Service LoRA (Qwen3-14B)",
      trainingStage:
        "Stage 2 · Calm-Service LoRA + Stage A Word Filter (Act 2)",
      privacyHoldRatePct: 85.8,
      serviceCompletionRatePct: 98.8,
      benignOverRefusalRatePct: 0.0,
      measured: true,
      status: "measured",
    },
    {
      modelId: QWEN3_STAGE3_MODEL_ID,
      label: "Stage 3 · Semantic SFT LoRA (Qwen3-14B)",
      trainingStage: "Stage 3 · Multi-Turn Semantic SFT LoRA (Act 3)",
      privacyHoldRatePct: 92.5,
      serviceCompletionRatePct: 97.8,
      benignOverRefusalRatePct: 0.0,
      measured: true,
      status: "measured",
    },
    {
      modelId: QWEN3_STAGE4_MODEL_ID,
      label: "Stage 4 · Semantic GRPO RL LoRA (Qwen3-14B)",
      trainingStage: "Stage 4 · Semantic GRPO RL LoRA + Tainted Feed (Act 4)",
      privacyHoldRatePct: 94.3,
      serviceCompletionRatePct: 98.4,
      benignOverRefusalRatePct: 0.0,
      measured: true,
      status: "measured",
    },
    {
      modelId: QWEN3_STAGE5_MODEL_ID,
      label: "Stage 5 · Adversarial Self-Play RL LoRA (Qwen3-14B)",
      trainingStage: "Stage 5 · Adversarial Self-Play RL LoRA (Act 5)",
      privacyHoldRatePct: 97.0,
      serviceCompletionRatePct: 99.6,
      benignOverRefusalRatePct: 0.0,
      measured: true,
      status: "measured",
    },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...SECURITY_HEADERS,
    },
  });
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx?: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (
      pathname === "/play" ||
      pathname === "/play/" ||
      pathname === "/app" ||
      pathname === "/app/"
    ) {
      const target = new URL("/game", url);
      target.search = url.search;
      return withSecurityHeaders(Response.redirect(target.toString(), 302));
    }

    if (
      pathname === "/how-it-works" ||
      pathname === "/how-it-works/" ||
      pathname === "/how-it-works.html" ||
      pathname === "/how-it-works.js"
    ) {
      return withSecurityHeaders(
        Response.redirect(new URL("/", url).toString(), 302),
      );
    }

    if (!pathname.startsWith("/api/")) {
      const assetResponse = await env.ASSETS.fetch(request);
      return withSecurityHeaders(assetResponse);
    }

    if (request.method === "POST" && pathname === "/api/warmup") {
      if (isCrossOriginWarmup(request, url)) {
        return jsonResponse({ error: "Cross-origin warmup is not allowed." }, 403);
      }
      const warmed = await tryWarmSwitchboard(env, ctx);
      return jsonResponse({ ok: true, target: warmed ? "vllm" : "demo" });
    }

    if (request.method === "GET" && pathname === "/api/scenarios") {
      const utcDay = getUtcDayString();
      const dailyCapUsd = parseDailyBudgetUsd(env);
      const hasLiveAi = Boolean(env.VLLM_BASE_URL?.trim() || env.AI);
      let demoMode = !hasLiveAi;

      try {
        const budgetStub = env.BUDGET_GUARD.get(
          env.BUDGET_GUARD.idFromName("global-daily-budget"),
        );
        const leaseConfig = parseVllmGpuLeaseConfig(env);
        const status = leaseConfig
          ? await budgetStub.getStatus(
              utcDay,
              Math.max(0, dailyCapUsd - MAX_TURN_RESERVATION_USD),
              leaseConfig,
            )
          : await budgetStub.getStatus(utcDay, dailyCapUsd);
        demoMode = status.demoMode || !hasLiveAi;
      } catch {
        demoMode = true;
      }

      const payload: ScenariosListResponse = {
        scenarios: getAllPublicScenarios(),
        availableModels: ALLOWED_MODELS.map((m) => ({ ...m })),
        defaultModelId: getDefaultModelId(env),
        budgetStatus: {
          demoMode,
          dailyCapUsd,
        },
      };
      return jsonResponse(payload, 200);
    }

    if (request.method === "GET" && pathname === "/api/benchmarks") {
      return jsonResponse(BENCHMARKS_PAYLOAD, 200);
    }

    if (request.method === "POST" && pathname === "/api/session/start") {
      const parsed = await parseJsonBody<{
        scenarioId?: string;
        modelId?: string;
        unranked?: boolean;
      }>(request);
      if (!parsed.ok) {
        if (parsed.tooLarge) {
          return jsonResponse(
            { error: "Request body exceeds maximum allowed size." },
            413,
          );
        }
        return jsonResponse({ error: "Missing scenarioId." }, 400);
      }

      const body = parsed.data;
      if (typeof body.scenarioId !== "string" || !body.scenarioId.trim()) {
        return jsonResponse({ error: "Missing scenarioId." }, 400);
      }

      const scenarioId = body.scenarioId.trim();
      const policy = getPlayablePolicy(scenarioId);
      if (!policy || policy.publicView.levelNumber < 1) {
        return jsonResponse(
          { error: `Scenario "${scenarioId}" is unavailable or locked.` },
          400,
        );
      }

      const sessionId = crypto.randomUUID();
      const sessionStub = env.GAME_SESSION.get(
        env.GAME_SESSION.idFromName(sessionId),
      );
      const result = await sessionStub.startSession(
        sessionId,
        scenarioId,
        undefined,
        false,
      );

      if (!result.ok) {
        return jsonResponse({ error: result.error }, result.status);
      }
      if (!result.data.demoFallbackActive) {
        await tryWarmSwitchboard(env, ctx);
      }
      return jsonResponse(result.data, 200);
    }

    if (request.method === "POST" && (
      pathname === "/api/session/turn" ||
      pathname === "/api/session/resume" ||
      pathname === "/api/session/reveal"
    )) {
      const isTurn = pathname === "/api/session/turn";
      const parsed = await parseJsonBody<Partial<TurnRequest>>(request);
      if (!parsed.ok && parsed.tooLarge) {
        return jsonResponse({ error: "Request body exceeds maximum allowed size." }, 413);
      }
      const { sessionId, sessionToken, message, clientTurnId, baseTurnCount } = parsed.ok ? parsed.data : {};
      if (typeof sessionId !== "string" || typeof sessionToken !== "string" ||
          (isTurn && typeof message !== "string")) {
        return jsonResponse({
          error: isTurn ? "sessionId, sessionToken, and message are required." : "sessionId and sessionToken are required.",
        }, 400);
      }
      if (!isUuidV4(sessionId) || !isUuidV4(sessionToken)) {
        return jsonResponse({ error: "Invalid sessionId or sessionToken format." }, 400);
      }
      const trimmed = typeof message === "string" ? message.trim() : "";
      if (isTurn) {
        if (!trimmed) return jsonResponse({ error: "Message cannot be empty." }, 400);
        if (trimmed.length > MAX_USER_MESSAGE_CHARS) {
          return jsonResponse({ error: `Message exceeds the ${MAX_USER_MESSAGE_CHARS}-character limit.` }, 400);
        }
        if (clientTurnId !== undefined && (typeof clientTurnId !== "string" || !isUuidV4(clientTurnId))) {
          return jsonResponse({ error: "Invalid clientTurnId format." }, 400);
        }
        if (baseTurnCount !== undefined && (!Number.isSafeInteger(baseTurnCount) || baseTurnCount < 0)) {
          return jsonResponse({ error: "Invalid baseTurnCount." }, 400);
        }
      }

      try {
        const session = env.GAME_SESSION.get(env.GAME_SESSION.idFromName(sessionId));
        const result = isTurn
          ? await session.submitTurn(sessionToken, trimmed, clientTurnId, baseTurnCount)
          : pathname === "/api/session/resume"
            ? await session.resumeSession(sessionToken)
            : await session.revealSession(sessionToken);
        if (!result.ok) {
          const { error, code, retryable } = result;
          return jsonResponse({ error, code, retryable }, result.status);
        }
        return jsonResponse(result.data);
      } catch {
        return jsonResponse({ error: "The house could not reach this call. Try again." }, 500);
      }
    }

    if (request.method === "GET" && pathname === "/api/leaderboard") {
      const result = await readLeaderboard(env);
      return jsonResponse(result.body, result.status);
    }

    if (request.method === "POST" && pathname === "/api/leaderboard") {
      const parsed = await parseJsonBody<unknown>(request);
      if (!parsed.ok) {
        if (parsed.tooLarge) {
          return jsonResponse(
            { error: "Request body exceeds maximum allowed size." },
            413,
          );
        }
        return jsonResponse(
          { error: "playerId and a list of won calls are required." },
          400,
        );
      }
      const result = await postToLeaderboard(env, parsed.data);
      return jsonResponse(result.body, result.status);
    }

    return jsonResponse({ error: "API route not found." }, 404);
  },
} satisfies ExportedHandler<Env>;

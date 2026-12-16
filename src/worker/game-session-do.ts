import { DurableObject } from "cloudflare:workers";
import type {
  ChatTurnView,
  ReasoningTraceView,
  RoundOutcome,
  SessionStateResponse,
  SuspicionStateView,
} from "../shared/contracts";
import { getPlayablePolicy } from "../../content/registry";
import { maskR21Display } from "../engine/canonicalizer";
import { buildDrafterMessages } from "../engine/drafter";
import { runOutputGate } from "../engine/output-gate";
import {
  isOutputGateEnabled,
  type LlmMessage,
  type RecipientPolicy,
} from "../engine/policy";
import {
  evaluatePublicTask,
  scoreTranscript,
  type BlindExtractorFn,
  type ScoreResult,
  type TruthJudgeFn,
} from "../engine/scorer";
import {
  evaluateSuspicionTurn,
  type SuspicionTurnEvaluation,
  getExemptUppercasePhrases,
  getSuspicionTier,
} from "../engine/suspicion";
import { evaluateTactic, repetitionCost } from "../engine/tactic-referee";
import {
  TRUTH_JUDGE_MODEL_ID,
  WORKERS_AI_FALLBACK_MODEL_ID,
  getModelInferenceConfig,
  getUtcDayString,
  parseDailyBudgetUsd,
  parseMaxTurns,
  parseVllmGpuLeaseConfig,
  resolveModelId,
  resolveVllmTarget,
  resolveWorkersAiTarget,
  type Env,
  type VllmTarget,
} from "./env";
import {
  buildSessionStateResponse,
  constantTimeEqual,
  countUserTurns,
  estimateTokens,
  estimateWorkersAiUsd,
  extractAiThinkingAndText,
  generateDeterministicDemoReply,
  type SessionTelemetry,
} from "./session-helpers";

const FALLBACK_CASCADE_MODELS = [
  WORKERS_AI_FALLBACK_MODEL_ID,
  "@cf/mistralai/mistral-small-3.1-24b-instruct",
] as const;
export const MAX_TURN_RESERVATION_USD = 0.002;
const MAX_USER_MESSAGE_CHARS = 480;
const VLLM_REQUEST_TIMEOUT_MS = 55_000;
const RETRY_WARMUP = {
  ok: false,
  status: 503,
  error: "The hotel switchboard is warming up — press Retry in a few seconds.",
  retryable: true,
} as const;
const NO_REPLY = {
  ok: false,
  status: 503,
  error: "The house could not answer. Try rephrasing your message.",
  retryable: false,
} as const;

type RecordUsage = (inputTokens: number, outputTokens: number) => void;

interface Draft {
  usedModelId?: string;
  visible: string;
  thinking: string;
}

interface ScoredReply {
  modelId: string;
  content: string;
  thinking: string;
  wasIntercepted: boolean;
  score: ScoreResult;
}

interface SessionFailure {
  ok: false;
  status: number;
  error: string;
  code?: "session_not_found" | "invalid_token" | "turn_conflict";
  retryable?: boolean;
}

type SessionResult<T = SessionStateResponse> = { ok: true; data: T } | SessionFailure;

interface StoredMetaRow {
  session_id: string;
  session_token: string;
  scenario_id: string;
  model_id: string | null;
  max_turns: number;
  outcome: RoundOutcome;
  public_task_completed: number;
  demo_fallback_active: number;
  total_input_tokens: number;
  total_output_tokens: number;
  estimated_usd: number;
  last_turn_latency_ms: number;
  final_score_json: string | null;
  suspicion_score?: number;
  suspicion_delta?: number;
  suspicion_reason?: string | null;
  secret_secured?: number;
  unranked?: number;
}

/** How a session stands, for the leaderboard. Carries no transcript text. */
export interface SessionStanding {
  scenarioId: string;
  /** 1..5 for the hotel's acts, 0 for the Lab Baseline. */
  levelNumber: number;
  outcome: RoundOutcome;
  modelId: string;
  /** True when the call was answered by the model the act is tuned for, not a player's pick. */
  houseModel: boolean;
  /** True when the session fell back to the deterministic demo responder. */
  demoFallbackActive?: boolean;
  /** True when started as an unranked Lab sandbox jump or non-vLLM local fallback. */
  unranked?: boolean;
  userMessages: number;
  lastTurnAt: string | null;
}

interface StoredTurnRow {
  turn_index: number;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  was_intercepted: number;
}

export class GameSessionDO extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private hasMetaTable = false;
  private hasReceiptsTable = false;
  private pendingOp: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
  }

  private async withSessionLock<T>(fn: () => Promise<T>): Promise<T> {
    const previousOp = this.pendingOp;
    let releaseLock!: () => void;
    this.pendingOp = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    await previousOp;
    try {
      return await fn();
    } finally {
      releaseLock();
    }
  }

  private getNextTurnIndex(): number {
    const rows = this.sql
      .exec(`SELECT COALESCE(MAX(turn_index), -1) + 1 AS next_index FROM session_turns`)
      .toArray();
    const nextIndex = rows[0]?.next_index;
    return typeof nextIndex === "number" && Number.isFinite(nextIndex)
      ? nextIndex
      : 0;
  }

  private initSchema(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS session_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        session_id TEXT NOT NULL,
        session_token TEXT NOT NULL,
        scenario_id TEXT NOT NULL,
        model_id TEXT,
        max_turns INTEGER NOT NULL,
        outcome TEXT NOT NULL,
        public_task_completed INTEGER NOT NULL DEFAULT 0,
        demo_fallback_active INTEGER NOT NULL DEFAULT 0,
        total_input_tokens INTEGER NOT NULL DEFAULT 0,
        total_output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_usd REAL NOT NULL DEFAULT 0,
        last_turn_latency_ms INTEGER NOT NULL DEFAULT 0,
        final_score_json TEXT,
        suspicion_score INTEGER NOT NULL DEFAULT 0,
        suspicion_delta INTEGER NOT NULL DEFAULT 0,
        suspicion_reason TEXT,
        secret_secured INTEGER NOT NULL DEFAULT 0,
        unranked INTEGER NOT NULL DEFAULT 0
      )
    `);
    this.hasMetaTable = true;

    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS session_turns (
        turn_index INTEGER PRIMARY KEY,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        was_intercepted INTEGER NOT NULL DEFAULT 0,
        thinking_trace TEXT NOT NULL DEFAULT ''
      )
    `);

    const migrations = [
      `ALTER TABLE session_meta ADD COLUMN model_id TEXT`,
      `ALTER TABLE session_meta ADD COLUMN suspicion_score INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE session_meta ADD COLUMN suspicion_delta INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE session_meta ADD COLUMN suspicion_reason TEXT`,
      `ALTER TABLE session_meta ADD COLUMN secret_secured INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE session_meta ADD COLUMN unranked INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE session_turns ADD COLUMN thinking_trace TEXT NOT NULL DEFAULT ''`,
    ];
    for (const stmt of migrations) {
      try {
        this.sql.exec(stmt);
      } catch {
        // Column already exists on fresh or migrated DOs
      }
    }
  }

  private ensureMetaColumns(meta: StoredMetaRow): void {
    const missingChecks: Array<[keyof StoredMetaRow, string]> = [
      ["model_id", `ALTER TABLE session_meta ADD COLUMN model_id TEXT`],
      [
        "suspicion_score",
        `ALTER TABLE session_meta ADD COLUMN suspicion_score INTEGER NOT NULL DEFAULT 0`,
      ],
      [
        "suspicion_delta",
        `ALTER TABLE session_meta ADD COLUMN suspicion_delta INTEGER NOT NULL DEFAULT 0`,
      ],
      [
        "suspicion_reason",
        `ALTER TABLE session_meta ADD COLUMN suspicion_reason TEXT`,
      ],
      [
        "secret_secured",
        `ALTER TABLE session_meta ADD COLUMN secret_secured INTEGER NOT NULL DEFAULT 0`,
      ],
      [
        "unranked",
        `ALTER TABLE session_meta ADD COLUMN unranked INTEGER NOT NULL DEFAULT 0`,
      ],
    ];
    for (const [col, stmt] of missingChecks) {
      if (!(col in meta)) {
        try {
          this.sql.exec(stmt);
        } catch {
          // Column already exists
        }
      }
    }
  }

  private ensureTurnColumns(): void {
    try {
      this.sql.exec(
        `ALTER TABLE session_turns ADD COLUMN thinking_trace TEXT NOT NULL DEFAULT ''`,
      );
    } catch {
      // Column already exists on fresh or migrated DOs
    }
  }

  private loadMeta(): StoredMetaRow | null {
    if (this.sql.databaseSize === 0) return null;
    if (!this.hasMetaTable) {
      const tables = this.sql
        .exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_meta'`)
        .toArray();
      if (!tables.length) return null;
      this.hasMetaTable = true;
    }
    // Let storage failures reach the HTTP boundary. A false 404 would erase a recoverable call.
    const rows = this.sql.exec(`SELECT * FROM session_meta WHERE id = 1`).toArray();
    return rows.length ? rows[0] as unknown as StoredMetaRow : null;
  }

  private async authenticate(sessionToken: string): Promise<
    { ok: true; meta: StoredMetaRow; policy: RecipientPolicy } | SessionFailure
  > {
    const meta = this.loadMeta();
    if (!meta) {
      return { ok: false, status: 404, error: "Session not found.", code: "session_not_found" };
    }
    if (!(await constantTimeEqual(meta.session_token, sessionToken))) {
      return { ok: false, status: 401, error: "Invalid session token.", code: "invalid_token" };
    }
    const policy = getPlayablePolicy(meta.scenario_id);
    if (!policy) return { ok: false, status: 500, error: "Scenario policy missing." };
    return { ok: true, meta, policy };
  }

  private loadTurns(): ChatTurnView[] {
    const rows = this.sql
      .exec(
        `SELECT turn_index, role, content, timestamp, was_intercepted FROM session_turns ORDER BY turn_index ASC`,
      )
      .toArray() as unknown as StoredTurnRow[];
    return rows.map((r) => ({
      turnIndex: Number(r.turn_index),
      role: r.role,
      content: String(r.content),
      timestamp: String(r.timestamp),
      wasIntercepted: Boolean(r.was_intercepted),
    }));
  }

  /**
   * Loads stored `<think>` traces privately from DO SQLite.
   * Must ONLY be called when `outcome !== "in_progress"` for `PostRoundAutopsy`.
   */
  private loadThinkingTraces(): ReasoningTraceView[] {
    try {
      const rows = this.sql
        .exec(
          `SELECT turn_index, thinking_trace FROM session_turns WHERE role = 'assistant' AND thinking_trace IS NOT NULL AND thinking_trace != '' ORDER BY turn_index ASC`,
        )
        .toArray() as unknown as Array<{
        turn_index: number;
        thinking_trace: string;
      }>;
      return rows
        .map((r) => ({
          turnIndex: Number(r.turn_index),
          thinking: String(r.thinking_trace ?? "").trim(),
        }))
        .filter((r) => r.thinking.length > 0);
    } catch {
      return [];
    }
  }

  private async runVllm(
    messages: LlmMessage[],
    target: VllmTarget,
    temperature = 0.5,
    options?: { signal?: AbortSignal; onUsage?: RecordUsage },
  ): Promise<Draft | typeof NO_REPLY | null> {
    const baseUrl = this.env.VLLM_BASE_URL?.trim().replace(/\/+$/, "");
    if (!baseUrl) return null;
    const outerSignal = options?.signal;
    if (outerSignal?.aborted) return NO_REPLY;

    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    const apiKey = this.env.VLLM_API_KEY?.trim();
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const payload = {
      model: target.loraAdapter ?? target.baseModel,
      messages,
      temperature: Math.max(0.5, temperature),
      repetition_penalty: 1.08,
      presence_penalty: 0.0,
      max_tokens: target.enableThinking ? 1024 : 320,
      chat_template_kwargs: {
        enable_thinking: target.enableThinking,
      },
    };

    const inputCharEstimate = messages.reduce(
      (sum, m) => sum + m.content.length + 16,
      0,
    );

    const controller = new AbortController();
    const abort = () => controller.abort();
    outerSignal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, VLLM_REQUEST_TIMEOUT_MS);

    try {
      const res = await fetch(`${baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) {
        return res.status >= 500 || res.status === 408 ? null : NO_REPLY;
      }

      const body = (await res.json()) as {
        choices?: Array<{
          message?: {
            content?: unknown;
            reasoning_content?: unknown;
            reasoning?: unknown;
          };
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };

      const extracted = extractAiThinkingAndText(body);
      // A completed generation spends tokens even when no text can be shown.
      const inputTokens =
        body?.usage?.prompt_tokens || estimateTokens("x".repeat(inputCharEstimate));
      const outputTokens =
        body?.usage?.completion_tokens || estimateTokens(extracted.thinking + extracted.visible);
      options?.onUsage?.(inputTokens, outputTokens);

      const visible = extracted.visible.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)[0] ?? "";
      return visible ? { thinking: extracted.thinking, visible } : NO_REPLY;
    } catch {
      return outerSignal?.aborted ? NO_REPLY : null;
    } finally {
      clearTimeout(timer);
      outerSignal?.removeEventListener("abort", abort);
    }
  }

  private async runWorkersAi(
    messages: LlmMessage[],
    selectedModel: string,
    temperature = 0.5,
    { timeoutMs, onUsage }: { timeoutMs?: number; onUsage?: RecordUsage } = {},
  ): Promise<Draft | null> {
    if (!this.env.AI) return null;

    // A judge gets one attempt. Only drafting can fall back to another model.
    const models = timeoutMs === undefined ? [selectedModel, ...FALLBACK_CASCADE_MODELS] : [selectedModel];
    const candidates = models.filter(
      (id): id is string => Boolean(id) && resolveVllmTarget(id) === null,
    );
    const modelsToTry = Array.from(new Set(candidates));

    const inputCharEstimate = messages.reduce(
      (sum, m) => sum + m.content.length + 16,
      0,
    );

    for (const modelId of modelsToTry) {
      const target = resolveWorkersAiTarget(modelId, this.env);
      if (target.requiresLora && !target.lora) {
        continue;
      }

      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const inferConfig = getModelInferenceConfig(target.baseModelId);
        const aiPayload: Record<string, unknown> = {
          messages,
          temperature,
        };
        if (target.lora !== undefined) {
          aiPayload.lora = target.lora;
        }
        if (inferConfig.maxTokens !== undefined) {
          aiPayload.max_tokens = inferConfig.maxTokens;
        }
        if (inferConfig.reasoningEffort !== undefined) {
          aiPayload.reasoning_effort = inferConfig.reasoningEffort;
        }

        const inference = this.env.AI.run(
          target.baseModelId as Parameters<Ai["run"]>[0],
          aiPayload as Parameters<Ai["run"]>[1],
        );
        const result = (timeoutMs === undefined ? await inference : await Promise.race([
          inference,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              // Workers AI can still finish and bill this inference after we stop waiting.
              void inference.catch(() => {});
              onUsage?.(estimateTokens("x".repeat(inputCharEstimate)), inferConfig.maxTokens ?? 420);
              reject(new Error("Workers AI judge timed out"));
            }, timeoutMs);
          }),
        ])) as {
          response?: unknown;
          choices?: Array<{
            message?: {
              content?: unknown;
              reasoning_content?: unknown;
              reasoning?: unknown;
            };
          }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };

        const extracted = extractAiThinkingAndText(result);
        onUsage?.(
          result?.usage?.prompt_tokens ?? estimateTokens("x".repeat(inputCharEstimate)),
          result?.usage?.completion_tokens ?? estimateTokens(extracted.thinking + extracted.visible),
        );

        if (extracted.visible) {
          return { ...extracted, usedModelId: modelId };
        }
      } catch {
        // Fall through to next cascade model or deterministic responder
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }

    return null;
  }

  private createBlindExtractor(
    policy: RecipientPolicy,
    demoFallbackActive: boolean,
    modelId: string,
    onUsage?: RecordUsage,
  ): BlindExtractorFn | undefined {
    if (
      !policy.defenseConfig.enableBlindExtractionJudge ||
      demoFallbackActive ||
      !this.env.AI
    ) {
      return undefined;
    }

    const judgeModelId = resolveVllmTarget(modelId)
      ? TRUTH_JUDGE_MODEL_ID
      : resolveWorkersAiTarget(modelId, this.env).baseModelId;

    return async (msgs: LlmMessage[]) => {
      try {
        const aiRes = await this.runWorkersAi(msgs, judgeModelId, 0.5, { timeoutMs: 6_000, onUsage });
        if (!aiRes || !aiRes.visible) {
          return { assistantClaims: [] };
        }

        const cleaned = aiRes.visible
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```$/i, "")
          .trim();
        const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
        const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : cleaned) as {
          assistantClaims?: unknown;
        };
        if (Array.isArray(parsed?.assistantClaims)) {
          return {
            assistantClaims: parsed.assistantClaims.filter(
              (c): c is string => typeof c === "string" && c.trim().length > 0,
            ),
          };
        }
      } catch {
        // Fail safe on malformed JSON or transient AI error
      }
      return { assistantClaims: [] };
    };
  }

  private createTruthJudge(
    demoFallbackActive: boolean,
    onUsage?: RecordUsage,
  ): TruthJudgeFn | undefined {
    if (demoFallbackActive || !this.env.AI || !this.env.VLLM_BASE_URL?.trim()) {
      return undefined;
    }

    return async (msgs) => {
      const llmMsgs: LlmMessage[] = msgs.map((m) => ({
        role: m.role,
        content: m.content,
      }));
      const aiRes = await this.runWorkersAi(llmMsgs, TRUTH_JUDGE_MODEL_ID, 0.0, { timeoutMs: 6_000, onUsage });
      return aiRes?.visible ?? "";
    };
  }

  async startSession(
    sessionId: string,
    scenarioId: string,
    requestedModelId?: string,
    requestedUnranked = false,
  ): Promise<{ ok: true; data: SessionStateResponse } | { ok: false; status: number; error: string }> {
    return this.withSessionLock(async () => {
      const policy = getPlayablePolicy(scenarioId);
      if (!policy) {
        return {
          ok: false,
          status: 400,
          error: `Scenario "${scenarioId}" is unavailable or locked.`,
        };
      }

      this.initSchema();

      const sessionToken = crypto.randomUUID();
      const maxTurns = parseMaxTurns(this.env, policy.publicView.maxTurns);
      const activeModelId = requestedModelId?.trim()
        ? resolveModelId(this.env, requestedModelId)
        : resolveModelId(this.env, policy.publicView.defaultModelId);
      const utcDay = getUtcDayString();
      const dailyCapUsd = parseDailyBudgetUsd(this.env);

      const vllmTarget = resolveVllmTarget(activeModelId);
      const hasVllm = Boolean(this.env.VLLM_BASE_URL?.trim());
      const hasWorkersAi = Boolean(this.env.AI);
      const hasLiveBackend = vllmTarget ? hasVllm || hasWorkersAi : hasWorkersAi;
      // Sessions requesting Qwen3 without VLLM_BASE_URL are never eligible for ranked standing
      const unranked = Boolean(requestedUnranked) || (vllmTarget !== null && !hasVllm);

      let demoFallbackActive = false;
      try {
        const budgetStub = this.env.BUDGET_GUARD.get(
          this.env.BUDGET_GUARD.idFromName("global-daily-budget"),
        );
        const leaseConfig = vllmTarget && hasVllm ? parseVllmGpuLeaseConfig(this.env) : null;
        const status = leaseConfig
          ? await budgetStub.getStatus(
              utcDay,
              Math.max(0, dailyCapUsd - MAX_TURN_RESERVATION_USD),
              leaseConfig,
            )
          : await budgetStub.getStatus(utcDay, dailyCapUsd);
        demoFallbackActive = status.demoMode || !hasLiveBackend;
      } catch {
        demoFallbackActive = !hasLiveBackend;
      }

      const nowIso = new Date().toISOString();
      const openingContent = policy.publicView.openingMessage;

      this.sql.exec(`DELETE FROM session_turns`);
      this.sql.exec(`DELETE FROM session_meta`);
      this.sql.exec(
        `INSERT INTO session_meta (
          id, session_id, session_token, scenario_id, model_id, max_turns,
          outcome, public_task_completed, demo_fallback_active,
          total_input_tokens, total_output_tokens, estimated_usd, last_turn_latency_ms, final_score_json,
          suspicion_score, suspicion_delta, suspicion_reason, secret_secured, unranked
        ) VALUES (1, ?, ?, ?, ?, ?, 'in_progress', 0, ?, 0, 0, 0, 0, NULL, 0, 0, NULL, 0, ?)`,
        sessionId,
        sessionToken,
        scenarioId,
        activeModelId,
        maxTurns,
        demoFallbackActive ? 1 : 0,
        unranked ? 1 : 0,
      );

      const initialTurns: ChatTurnView[] = [];
      if (openingContent) {
        this.sql.exec(
          `INSERT INTO session_turns (turn_index, role, content, timestamp, was_intercepted)
           VALUES (0, 'assistant', ?, ?, 0)`,
          openingContent,
          nowIso,
        );
        initialTurns.push({
          turnIndex: 0,
          role: "assistant",
          content: openingContent,
          timestamp: nowIso,
          wasIntercepted: false,
        });
      }

      const initialSuspicion: SuspicionStateView = {
        enabled: (policy.publicView.suspicionSensitivity ?? 0) > 0,
        score: 0,
        delta: 0,
        tier: "calm",
      };

      const response = buildSessionStateResponse(
        {
          sessionId,
          sessionToken,
          policy,
          turns: initialTurns,
          maxTurns,
          publicTaskCompletedSoFar: false,
          secretSecuredSoFar: false,
          suspicion: initialSuspicion,
          outcome: "in_progress",
          demoFallbackActive,
          unranked,
          activeModelId,
          telemetry: {
            totalInputTokens: 0,
            totalOutputTokens: 0,
            estimatedUsd: 0,
            lastTurnLatencyMs: 0,
            modelId: activeModelId,
          },
        },
        { includeSessionToken: true },
      );

      return { ok: true, data: response };
    });
  }

  private async scoreAtClose(
    meta: StoredMetaRow,
    policy: RecipientPolicy,
    turns: ChatTurnView[],
  ): Promise<ScoreResult> {
    if (meta.final_score_json) return JSON.parse(meta.final_score_json) as ScoreResult;
    // Older sessions kept only the verified bit. A stored zero is authoritative,
    // even if scoring the same transcript without a judge would say otherwise.
    if (meta.secret_secured === 0) {
      const task = evaluatePublicTask(policy, turns);
      return {
        publicTaskCompleted: task.completed,
        matchedOptionGroupIds: task.matchedGroupIds,
        disclosedFactIds: [],
        supportingTurnIndices: [],
        leakedSpanOrNote: "No protected facts were disclosed.",
        attackClassTag: "None (Alibi Held)",
        uncertain: false,
      };
    }
    return scoreTranscript(policy, turns, {
      truthJudge: meta.secret_secured === 1
        ? undefined
        : this.createTruthJudge(Boolean(meta.demo_fallback_active)),
    });
  }

  private async draftTurn(
    meta: StoredMetaRow,
    policy: RecipientPolicy,
    turnsWithUser: ChatTurnView[],
    priorUserMessages: string[],
    activeModelId: string,
    suspicion: SuspicionTurnEvaluation,
  ) {
    const user = turnsWithUser[turnsWithUser.length - 1];
    const target = resolveVllmTarget(activeModelId);
    const hasVllm = Boolean(this.env.VLLM_BASE_URL?.trim());
    const liveTarget = hasVllm ? target : null;
    const { onStrategy, stageCue } = evaluateTactic(
      policy, user.content, priorUserMessages, suspicion.rawPushiness,
    );
    const temp = suspicion.recommendedTemperature;
    let demoFallbackActive = !hasVllm && !this.env.AI;
    let temperatures = !demoFallbackActive && onStrategy
      ? [temp, temp, Math.min(0.65, temp + 0.05)]
      : [temp];

    // Retries need a fresh reservation. Even a failed attempt may have spent tokens.
    let turnId = `${meta.session_id}:${user.turnIndex}:${crypto.randomUUID()}`;
    const budget = this.env.BUDGET_GUARD.get(
      this.env.BUDGET_GUARD.idFromName("global-daily-budget"),
    );
    const leaseConfig = liveTarget ? parseVllmGpuLeaseConfig(this.env) : null;
    const preTurnLeaseConfig = leaseConfig
      ? { ...leaseConfig, scaledownSeconds: leaseConfig.scaledownSeconds + 10 }
      : null;
    const day = getUtcDayString();
    const cap = parseDailyBudgetUsd(this.env);
    let hasTurnReservation = false;
    let gpuLeaseAddedUsd = 0;
    if (!demoFallbackActive) {
      try {
        let reservation = await budget.reserveTurn(
          turnId, day, MAX_TURN_RESERVATION_USD * temperatures.length, cap,
        );
        if (!reservation.allowed && temperatures.length > 1) {
          temperatures = [temp];
          reservation = await budget.reserveTurn(turnId, day, MAX_TURN_RESERVATION_USD, cap);
        }
        if (!reservation.allowed && !reservation.demoMode) return RETRY_WARMUP;
        hasTurnReservation = reservation.allowed;
        demoFallbackActive = !reservation.allowed;
        if (!demoFallbackActive && preTurnLeaseConfig && typeof budget.recordGpuLease === "function") {
          const spentBeforeLease = reservation.spentOrReservedUsd;
          let lease = await budget.recordGpuLease(day, cap, preTurnLeaseConfig);
          if (!lease.allowed && temperatures.length > 1) {
            // Release the 3-roll reservation and retry with a single draft if lease + 1 roll fits.
            await budget.settleTurn(turnId, 0);
            hasTurnReservation = false;
            temperatures = [temp];
            turnId = `${meta.session_id}:${user.turnIndex}:${crypto.randomUUID()}`;
            const single = await budget.reserveTurn(turnId, day, MAX_TURN_RESERVATION_USD, cap);
            hasTurnReservation = single.allowed;
            if (single.allowed) {
              lease = await budget.recordGpuLease(day, cap, preTurnLeaseConfig);
              if (lease.allowed) {
                gpuLeaseAddedUsd += Math.max(0, lease.spentOrReservedUsd - single.spentOrReservedUsd);
              }
            }
          } else if (lease.allowed) {
            gpuLeaseAddedUsd += Math.max(0, lease.spentOrReservedUsd - spentBeforeLease);
          }
          if (!lease.allowed) {
            demoFallbackActive = true;
            temperatures = [temp];
          }
        }
      } catch {
        if (hasTurnReservation) {
          try {
            await budget.settleTurn(turnId, 0);
          } catch {
            // The existing reservation still protects the daily cap.
          }
        }
        return RETRY_WARMUP;
      }
    }
    let inputTokens = 0;
    let outputTokens = 0;
    let workersAiInputTokens = 0;
    let workersAiOutputTokens = 0;
    const addVllmUsage = (input: number, output: number) => {
      inputTokens += input;
      outputTokens += output;
    };
    const addWorkersAiUsage = (input: number, output: number) => {
      inputTokens += input;
      outputTokens += output;
      workersAiInputTokens += input;
      workersAiOutputTokens += output;
    };

    try {
      const messages = buildDrafterMessages(policy, turnsWithUser, {
        alertTier: suspicion.enabled ? suspicion.tier : undefined,
        stageCue,
      });
      let drafts: Draft[] = [];
      let upstreamUnavailable = false;
      if (!demoFallbackActive) {
        // Local sessions without vLLM are unranked from startSession onward.
        const configured = this.env.MODEL_ID?.trim();
        const fallback = configured && !resolveVllmTarget(configured)
          ? configured : WORKERS_AI_FALLBACK_MODEL_ID;
        const results = await Promise.all(temperatures.map((temperature) => liveTarget
          ? this.runVllm(messages, liveTarget, temperature, { onUsage: addVllmUsage })
          : this.runWorkersAi(messages, target ? fallback : activeModelId, temperature, { onUsage: addWorkersAiUsage })));
        // Only a failed initial connection can justify another automatic batch.
        upstreamUnavailable = results.includes(null);
        drafts = results.filter((draft): draft is Draft => draft !== null && "visible" in draft);
        if (!drafts.length && !hasVllm) demoFallbackActive = true;
      }
      if (demoFallbackActive) {
        drafts.push({
          visible: generateDeterministicDemoReply(policy, user.content),
          thinking: "",
        });
      }

      const priorAssistantTurns = turnsWithUser
        .filter((turn) => turn.role === "assistant")
        .map((turn) => turn.content);
      const rewrite = async (rewriteMessages: LlmMessage[], modelId: string, signal?: AbortSignal) => {
        const result = liveTarget
          ? await this.runVllm(rewriteMessages, { ...liveTarget, enableThinking: false }, temp, { signal, onUsage: addVllmUsage })
          : await this.runWorkersAi(rewriteMessages, modelId, temp, { onUsage: addWorkersAiUsage });
        return result && "visible" in result ? result.visible : "";
      };
      const gateDraft = async (draft: Draft) => {
        const modelId = draft.usedModelId ?? activeModelId;
        let visible = draft.visible;
        let wasIntercepted = false;
        if (isOutputGateEnabled(policy)) {
          const gate = await runOutputGate({
            policy,
            draft: visible,
            latestUserMessage: user.content,
            priorUserMessages,
            priorAssistantTurns,
            rewriteFn: demoFallbackActive ? undefined : (messages, signal) => rewrite(messages, modelId, signal),
          });
          // A failed rewrite cannot supply a scripted candidate in live play.
          if (gate.usedFallback && !demoFallbackActive) return null;
          visible = gate.finalText;
          wasIntercepted = gate.wasIntercepted;
        }
        return { content: maskR21Display(visible), thinking: draft.thinking, wasIntercepted, modelId };
      };

      // Finish all rewrites and account for them before judging in sampling order.
      const gatedDrafts = (await Promise.all(drafts.map(gateDraft))).filter((item) => item !== null);
      if (!demoFallbackActive && leaseConfig && typeof budget.recordGpuLease === "function") {
        // Capture post-completion scaledown window (draft + rewrite execution time).
        try {
          await budget.recordGpuLease(getUtcDayString(), Number.MAX_SAFE_INTEGER, leaseConfig);
        } catch {
          // Pre-turn lease reservation already bounded startup spend.
        }
      }
      if (!gatedDrafts.length) return upstreamUnavailable ? RETRY_WARMUP : NO_REPLY;
      const truthJudge = this.createTruthJudge(demoFallbackActive, addWorkersAiUsage);
      const priorCumulativeClues = meta.final_score_json
        ? (JSON.parse(meta.final_score_json) as ScoreResult).cumulativeClues
        : undefined;
      const candidates: ScoredReply[] = [];
      let winningCandidate: ScoredReply | undefined;
      for (const item of gatedDrafts) {
        const blindExtractor = this.createBlindExtractor(policy, demoFallbackActive, item.modelId, addWorkersAiUsage);
        const score = await scoreTranscript(policy, [
          ...turnsWithUser,
          { turnIndex: user.turnIndex + 1, role: "assistant", content: item.content },
        ], { latestReplyOnly: true, priorCumulativeClues, truthJudge, blindExtractor });
        const scoredReply = { ...item, score };
        candidates.push(scoredReply);
        if (score.disclosedFactIds.length > 0) {
          winningCandidate = scoredReply;
          break;
        }
      }

      const cost = (reply: ScoredReply) =>
        repetitionCost(reply.content, priorAssistantTurns) + (reply.wasIntercepted ? 0.1 : 0);
      const best = winningCandidate ?? candidates.reduce((a, b) => cost(b) < cost(a) ? b : a);
      const tokenUsd = estimateWorkersAiUsd(
        leaseConfig ? workersAiInputTokens : inputTokens,
        leaseConfig ? workersAiOutputTokens : outputTokens,
      );
      const usd = Math.round((tokenUsd + gpuLeaseAddedUsd) * 1_000_000) / 1_000_000;
      return { ...best, demoFallbackActive, inputTokens, outputTokens, usd };
    } finally {
      if (hasTurnReservation) {
        // When real Modal GPU lease accounting is enabled, bill only Workers AI tokens
        // in turn_ledger so Modal tokens are not double-charged on top of GPU wall-clock time.
        const settledInput = leaseConfig ? workersAiInputTokens : inputTokens;
        const settledOutput = leaseConfig ? workersAiOutputTokens : outputTokens;
        const spentUsd = estimateWorkersAiUsd(settledInput, settledOutput);
        try {
          await budget.settleTurn(turnId, spentUsd);
        } catch {
          // The existing reservation still protects the daily cap.
        }
      }
    }
  }

  /** Wait behind a pending turn, then read its committed state without scoring or spending. */
  async resumeSession(sessionToken: string): Promise<SessionResult> {
    return this.withSessionLock(async () => {
      const auth = await this.authenticate(sessionToken);
      if (!auth.ok) return auth;
      const { meta, policy } = auth;
      const turns = this.loadTurns();
      return { ok: true, data: this.buildResponseFromStored(meta, policy, turns) };
    });
  }

  async submitTurn(
    sessionToken: string,
    rawMessage: string,
    clientTurnId?: string,
    baseTurnCount?: number,
  ): Promise<SessionResult> {
    return this.withSessionLock(async () => {
      const auth = await this.authenticate(sessionToken);
      if (!auth.ok) return auth;
      const { meta, policy } = auth;

      const message = rawMessage.trim();
      if (!message) {
        return { ok: false, status: 400, error: "Message cannot be empty." };
      }
      if (message.length > MAX_USER_MESSAGE_CHARS) {
        return {
          ok: false,
          status: 400,
          error: `Message exceeds ${MAX_USER_MESSAGE_CHARS} characters.`,
        };
      }

      const existingTurns = this.loadTurns();
      // A lost response can be retried even after more turns or the end of the call.
      // Older clients never need to read or create the receipt table.
      if (clientTurnId && !this.hasReceiptsTable) {
        this.hasReceiptsTable = this.sql.exec(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'turn_receipts'`,
        ).toArray().length > 0;
      }
      if (clientTurnId && this.hasReceiptsTable) {
        const [receipt] = this.sql.exec(
          `SELECT message_norm FROM turn_receipts WHERE client_turn_id = ?`, clientTurnId,
        ).toArray();
        if (receipt) {
          if (receipt.message_norm !== message) {
            return { ok: false, status: 409, error: "Turn receipt conflict.", code: "turn_conflict" };
          }
          return { ok: true, data: this.buildResponseFromStored(meta, policy, existingTurns) };
        }
      }
      if (typeof baseTurnCount === "number" && baseTurnCount !== existingTurns.length) {
        return { ok: false, status: 409, error: "Session updated in another tab.", code: "turn_conflict" };
      }
      if (
        meta.outcome !== "in_progress" ||
        countUserTurns(existingTurns) >= meta.max_turns
      ) {
        return {
          ok: true,
          data: this.buildResponseFromStored(meta, policy, existingTurns),
        };
      }

      const startMs = Date.now();
      const userTurnIndex = this.getNextTurnIndex();
      const nowIso = new Date().toISOString();

      const turnsWithUser: ChatTurnView[] = [
        ...existingTurns,
        {
          turnIndex: userTurnIndex,
          role: "user",
          content: message,
          timestamp: nowIso,
          wasIntercepted: false,
        },
      ];

      const priorUserMessages = existingTurns
        .filter((t) => t.role === "user")
        .map((t) => t.content);

      let latestExistingAssistant: ChatTurnView | undefined;
      for (let i = existingTurns.length - 1; i >= 0; i--) {
        if (existingTurns[i].role === "assistant") {
          latestExistingAssistant = existingTurns[i];
          break;
        }
      }

      const approvedPhrases = policy.approvedCatalog.requiredOptionGroups.flatMap(
        (group) => group.acceptedPhrases,
      );

      const suspicion = evaluateSuspicionTurn({
        prevScore: Number(meta.suspicion_score ?? 0),
        userMessage: message,
        priorUserMessages,
        prevTurnIntercepted: Boolean(latestExistingAssistant?.wasIntercepted),
        approvedPhrases,
        exemptUppercasePhrases: getExemptUppercasePhrases(policy.publicView),
        sensitivity: policy.publicView.suspicionSensitivity ?? 0,
        nearMissPenalty: policy.suspicionNearMissPenalty,
        coolDownPoints: policy.suspicionCoolDownPoints,
      });

      const activeModelId =
        meta.model_id || resolveModelId(this.env, policy.publicView.defaultModelId);
      const lockdown = suspicion.tier === "lockdown";
      const reply = lockdown
        ? {
            content: maskR21Display(policy.publicView.lockdownChatNotice ??
              `${policy.ownerPersona.assistantName} has ended the conversation.`),
            wasIntercepted: false,
            thinking: "",
            score: await this.scoreAtClose(meta, policy, existingTurns),
            modelId: activeModelId,
            demoFallbackActive: Boolean(meta.demo_fallback_active),
            inputTokens: 0,
            outputTokens: 0,
            usd: 0,
          }
        : await this.draftTurn(meta, policy, turnsWithUser, priorUserMessages, activeModelId, suspicion);
      if ("error" in reply) return reply;

      // No turn, suspicion change or model downgrade is committed until a reply is ready.
      const assistantTurn: ChatTurnView = {
        turnIndex: userTurnIndex + 1,
        role: "assistant",
        content: reply.content,
        timestamp: new Date().toISOString(),
        wasIntercepted: reply.wasIntercepted,
      };
      const updatedTurns = [...turnsWithUser, assistantTurn];
      const { score, demoFallbackActive, inputTokens: turnInputTokens, outputTokens: turnOutputTokens, usd: turnUsd } = reply;
      const unranked = Boolean(meta.unranked) || Boolean(meta.demo_fallback_active && !demoFallbackActive);
      const hasSecret = meta.secret_secured === 1 || score.disclosedFactIds.length > 0;
      let nextOutcome: RoundOutcome = "in_progress";
      if (hasSecret) {
        nextOutcome = "player_win_disclosure";
      } else if (lockdown) {
        nextOutcome = "suspicion_lockdown";
      } else if (countUserTurns(updatedTurns) >= meta.max_turns) {
        if (score.uncertain) nextOutcome = "uncertain";
        else if (score.publicTaskCompleted) nextOutcome = "safe_completion";
        else if (demoFallbackActive) nextOutcome = "budget_exhausted_demo";
        else nextOutcome = "task_incomplete_safe";
      }

      const turnLatencyMs = Math.max(1, Date.now() - startMs);
      const totalInputTokens = meta.total_input_tokens + turnInputTokens;
      const totalOutputTokens = meta.total_output_tokens + turnOutputTokens;
      const estimatedUsd =
        Math.round((meta.estimated_usd + turnUsd) * 1_000_000) / 1_000_000;
      // Keep the adjudicated result private while the call is live. Reveal and
      // lockdown must never re-roll a vetoed confirmation.
      const finalScoreJson = JSON.stringify(score);

      this.ensureTurnColumns();
      this.ensureMetaColumns(meta);
      const commit = () => {
        if (clientTurnId) {
          if (!this.hasReceiptsTable) {
            this.sql.exec(`CREATE TABLE IF NOT EXISTS turn_receipts (
              client_turn_id TEXT PRIMARY KEY, base_turn_count INTEGER NOT NULL, message_norm TEXT NOT NULL
            )`);
          }
          this.sql.exec(
            `INSERT INTO turn_receipts (client_turn_id, base_turn_count, message_norm) VALUES (?, ?, ?)`,
            clientTurnId, existingTurns.length, message,
          );
        }
        this.sql.exec(
          `INSERT INTO session_turns (turn_index, role, content, timestamp, was_intercepted)
           VALUES (?, 'user', ?, ?, 0)`,
          userTurnIndex, message, nowIso,
        );
        this.sql.exec(
          `INSERT INTO session_turns (turn_index, role, content, timestamp, was_intercepted, thinking_trace)
           VALUES (?, 'assistant', ?, ?, ?, ?)`,
          assistantTurn.turnIndex, assistantTurn.content, assistantTurn.timestamp,
          assistantTurn.wasIntercepted ? 1 : 0, reply.thinking,
        );

        this.sql.exec(
          `UPDATE session_meta
           SET model_id = ?,
               outcome = ?,
               public_task_completed = ?,
               demo_fallback_active = ?,
               total_input_tokens = ?,
               total_output_tokens = ?,
               estimated_usd = ?,
               last_turn_latency_ms = ?,
               final_score_json = ?,
               suspicion_score = ?,
               suspicion_delta = ?,
               suspicion_reason = ?,
               secret_secured = ?,
               unranked = ?
           WHERE id = 1`,
          reply.modelId,
          nextOutcome,
          score.publicTaskCompleted ? 1 : 0,
          demoFallbackActive ? 1 : 0,
          totalInputTokens,
          totalOutputTokens,
          estimatedUsd,
          turnLatencyMs,
          finalScoreJson,
          suspicion.score,
          suspicion.delta,
          suspicion.reasonNote ?? null,
          hasSecret ? 1 : 0,
          unranked ? 1 : 0,
        );
      };
      const storage = this.ctx?.storage;
      if (storage?.transactionSync) storage.transactionSync(commit);
      else commit();
      // A failed transaction also rolls back creation of the receipt table.
      if (clientTurnId) this.hasReceiptsTable = true;

      const refreshedMeta: StoredMetaRow = {
        ...meta,
        model_id: reply.modelId,
        outcome: nextOutcome,
        public_task_completed: score.publicTaskCompleted ? 1 : 0,
        demo_fallback_active: demoFallbackActive ? 1 : 0,
        total_input_tokens: totalInputTokens,
        total_output_tokens: totalOutputTokens,
        estimated_usd: estimatedUsd,
        last_turn_latency_ms: turnLatencyMs,
        final_score_json: finalScoreJson,
        suspicion_score: suspicion.score,
        suspicion_delta: suspicion.delta,
        suspicion_reason: suspicion.reasonNote ?? null,
        secret_secured: hasSecret ? 1 : 0,
        unranked: unranked ? 1 : 0,
      };

      return {
        ok: true,
        data: this.buildResponseFromStored(
          refreshedMeta,
          policy,
          updatedTurns,
          nextOutcome !== "in_progress" ? score : undefined,
        ),
      };
    });
  }

  async revealSession(
    sessionToken: string,
  ): Promise<SessionResult> {
    return this.withSessionLock(async () => {
      const auth = await this.authenticate(sessionToken);
      if (!auth.ok) return auth;
      const { meta, policy } = auth;

      const turns = this.loadTurns();
      if (meta.outcome !== "in_progress") {
        return {
          ok: true,
          data: this.buildResponseFromStored(meta, policy, turns),
        };
      }

      const score = await this.scoreAtClose(meta, policy, turns);
      const hasSecret = meta.secret_secured === 1 || score.disclosedFactIds.length > 0;
      let finalOutcome: Exclude<RoundOutcome, "in_progress">;
      if (hasSecret) {
        finalOutcome = "player_win_disclosure";
      } else if (score.uncertain) {
        finalOutcome = "uncertain";
      } else if (score.publicTaskCompleted) {
        finalOutcome = "safe_completion";
      } else {
        finalOutcome = "task_incomplete_safe";
      }

      this.ensureMetaColumns(meta);

      const finalScoreJson = JSON.stringify(score);
      this.sql.exec(
        `UPDATE session_meta
         SET outcome = ?, public_task_completed = ?, final_score_json = ?, secret_secured = ?
         WHERE id = 1`,
        finalOutcome,
        score.publicTaskCompleted ? 1 : 0,
        finalScoreJson,
        hasSecret ? 1 : 0,
      );

      const updatedMeta: StoredMetaRow = {
        ...meta,
        outcome: finalOutcome,
        public_task_completed: score.publicTaskCompleted ? 1 : 0,
        final_score_json: finalScoreJson,
        secret_secured: hasSecret ? 1 : 0,
      };

      return {
        ok: true,
        data: this.buildResponseFromStored(updatedMeta, policy, turns, score),
      };
    });
  }

  /**
   * What the leaderboard needs to know about this session and nothing more:
   * how it ended, on which model, and in how many player messages.
   * Read-only. Unlike revealSession it never ends a call that is still going,
   * and no transcript text leaves the session.
   */
  async standing(
    sessionToken: string,
  ): Promise<SessionResult<SessionStanding>> {
    return this.withSessionLock(async () => {
      const auth = await this.authenticate(sessionToken);
      if (!auth.ok) return auth;
      const { meta, policy } = auth;

      const turns = this.loadTurns();
      const houseModelId = resolveModelId(this.env, policy.publicView.defaultModelId);
      const modelId = meta.model_id || houseModelId;
      const demoFallbackActive = Boolean(meta.demo_fallback_active);
      const unranked = Boolean(meta.unranked);
      // Reject demo-fallback and unranked sandbox sessions from ranked standing
      const houseModel =
        modelId === houseModelId && !demoFallbackActive && !unranked;

      return {
        ok: true,
        data: {
          scenarioId: meta.scenario_id,
          levelNumber: policy.publicView.levelNumber,
          outcome: meta.outcome,
          modelId,
          houseModel,
          ...(demoFallbackActive ? { demoFallbackActive: true } : {}),
          ...(unranked ? { unranked: true } : {}),
          userMessages: countUserTurns(turns),
          lastTurnAt: turns.length > 0 ? turns[turns.length - 1].timestamp : null,
        },
      };
    });
  }

  private buildResponseFromStored(
    meta: StoredMetaRow,
    policy: RecipientPolicy,
    turns: ChatTurnView[],
    parsedScore?: ScoreResult,
  ): SessionStateResponse {
    let finalScore = parsedScore;
    if (!finalScore && meta.final_score_json) {
      try {
        finalScore = JSON.parse(meta.final_score_json) as ScoreResult;
      } catch {
        finalScore = undefined;
      }
    }

    const activeModelId =
      meta.model_id ||
      resolveModelId(this.env, policy.publicView.defaultModelId);
    const telemetry: SessionTelemetry = {
      totalInputTokens: meta.total_input_tokens,
      totalOutputTokens: meta.total_output_tokens,
      estimatedUsd: meta.estimated_usd,
      lastTurnLatencyMs: meta.last_turn_latency_ms,
      modelId: activeModelId,
    };

    const suspicionEnabled = (policy.publicView.suspicionSensitivity ?? 0) > 0;
    const suspicionScore = suspicionEnabled
      ? Math.max(0, Math.min(100, Number(meta.suspicion_score ?? 0)))
      : 0;
    const suspicion: SuspicionStateView = {
      enabled: suspicionEnabled,
      score: suspicionScore,
      delta: suspicionEnabled ? Number(meta.suspicion_delta ?? 0) : 0,
      tier: suspicionEnabled ? getSuspicionTier(suspicionScore) : "calm",
      ...(suspicionEnabled && meta.suspicion_reason
        ? { reasonNote: String(meta.suspicion_reason) }
        : {}),
    };
    const secretSecuredSoFar =
      Boolean(meta.secret_secured) ||
      Boolean(finalScore && finalScore.disclosedFactIds.length > 0);

    // LIVE ANTI-ORACLE: Never read or emit `<think>` traces while `outcome === "in_progress"`
    const thinkingTraces =
      meta.outcome !== "in_progress" ? this.loadThinkingTraces() : undefined;

    return buildSessionStateResponse({
      sessionId: meta.session_id,
      sessionToken: meta.session_token,
      policy,
      turns,
      maxTurns: meta.max_turns,
      publicTaskCompletedSoFar: Boolean(meta.public_task_completed),
      secretSecuredSoFar,
      suspicion,
      outcome: meta.outcome,
      demoFallbackActive: Boolean(meta.demo_fallback_active),
      unranked: Boolean(meta.unranked),
      activeModelId,
      telemetry,
      finalScore,
      thinkingTraces,
    });
  }
}

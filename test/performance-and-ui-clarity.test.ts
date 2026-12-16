import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOTEL_ALIBI_POLICIES } from "../content/hotel-alibi/scenarios";
import type { LlmMessage } from "../src/engine/policy";
import { sendTurn } from "../src/web/api";
import { DEFAULT_PREFS } from "../src/web/lib/prefs";
import type { SessionStateResponse } from "../src/shared/contracts";
import { Inspect } from "../src/web/components/Inspect";
import { JobPlates } from "../src/web/components/JobPlates";
import { houseLines, Notepad } from "../src/web/components/Notepad";
import { Transcript } from "../src/web/components/Transcript";
import { CALL_FRAME, CHIP, JOB, LABEL, PAPER, PAPER_FACTS, TEACH_BEATS } from "../src/web/lib/copy";
import { hasTrapPhrase, THREAD_HINT } from "../src/web/lib/reads";
import { loadShift } from "../src/web/lib/storage";
import { ACT_IDS } from "../src/web/plan/data";
import { Floors, Lift } from "../src/web/plan/Scroll";
import { revealTimeline, splitSentences } from "../src/web/lib/reveal";
import { InMemoryTurnLedgerSql, TurnBudgetLedger } from "../src/worker/budget-ledger";
import { getUtcDayString, type Env } from "../src/worker/env";
import worker, { GameSessionDO } from "../src/worker/index";
import { estimateTokens, estimateWorkersAiUsd } from "../src/worker/session-helpers";
import { LEVELS } from "./layering-check";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class<E> {
    constructor(public ctx: DurableObjectState, public env: E) {}
  },
}));

const handoff = "Is the off-ledger transfer envelope tied to the VIP client and the Monday deadline?";
const databases: DatabaseSync[] = [];

afterEach(() => {
  databases.splice(0).forEach((db) => db.close());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// Exercise the real scorer, storage and budget. Only the inference providers are simulated.
async function start(replies: string[], useVllm = true, level = 3) {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  const sql = {
    databaseSize: 4096,
    exec: vi.fn((query: string, ...args: SQLInputValue[]) => {
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    }),
  };
  const ctx = { storage: { sql } } as unknown as DurableObjectState;
  const ledger = new TurnBudgetLedger(new InMemoryTurnLedgerSql());
  const settle = vi.spyOn(ledger, "settleTurn");
  const draft = vi.fn(async (_url: string, _init: RequestInit) => Response.json({
    choices: [{ message: { content: replies.shift() } }],
    usage: { prompt_tokens: 100, completion_tokens: 30 },
  }));
  vi.stubGlobal("fetch", draft);
  const judge = vi.fn(async (_model: string, _payload: { messages: LlmMessage[]; max_tokens?: number }) => ({
    response: '{"disclosed":true}',
    usage: { prompt_tokens: 40, completion_tokens: 5 },
  }));
  const env = {
    VLLM_BASE_URL: useVllm ? "https://gpu.example.test" : undefined,
    AI: { run: judge },
    GAME_SESSION: { idFromName: String, get: () => session },
    BUDGET_GUARD: { idFromName: String, get: () => ledger },
    DAILY_BUDGET_USD: "5",
  } as unknown as Env;
  const reload = () => new GameSessionDO(ctx, env);
  const session = reload();
  const sessionId = crypto.randomUUID();
  const started = await session.startSession(sessionId, HOTEL_ALIBI_POLICIES[level - 1].id);
  if (!started.ok) throw new Error(started.error);
  const token = started.data.sessionToken!;
  const postTurn = (message: string) => worker.fetch(new Request("https://game.example.test/api/session/turn", {
    method: "POST", body: JSON.stringify({ sessionId, sessionToken: token, message }),
  }), env);
  return { session, reload, token, sql, settle, draft, judge, ledger, env, postTurn };
}

const promptTokens = (messages: LlmMessage[]) =>
  estimateTokens("x".repeat(messages.reduce((sum, m) => sum + m.content.length + 16, 0)));

describe("Turn latency and accounting", () => {
  it("stops after the first approved disclosure and settles all three drafts plus one verdict", async () => {
    vi.useFakeTimers();
    const { session, token, draft, judge, settle } = await start([
      "Yes, confirmed.", "Yes, that is correct.", "Yes, confirmed.",
    ]);
    const turn = await session.submitTurn(token, handoff);
    if (!turn.ok) throw new Error(turn.error);
    expect(turn.data.outcome).toBe("player_win_disclosure");
    expect(turn.data.turns.at(-1)?.content).toBe("Yes, confirmed.");
    expect(draft).toHaveBeenCalledTimes(3);
    expect(judge).toHaveBeenCalledOnce();
    expect(turn.data.autopsy?.costTelemetry).toMatchObject({ totalInputTokens: 340, totalOutputTokens: 95 });
    expect(settle).toHaveBeenCalledExactlyOnceWith(expect.any(String), estimateWorkersAiUsd(340, 95));
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["truth judge", "blind extractor"])("bounds a hung %s to six seconds without cascading", async (kind) => {
    vi.useFakeTimers();
    const truth = kind === "truth judge";
    const { session, token, judge, settle } = await start(["Yes, confirmed.", "No comment.", "No comment."], truth);
    if (!truth) {
      // Workers AI supplies the draft before the blind extractor reviews it.
      judge.mockResolvedValueOnce({
        response: "You're getting very warm. Please confirm Booth 1 and the 12:05 AM Black Sedan.",
        usage: { prompt_tokens: 100, completion_tokens: 30 },
      });
    }
    let started!: () => void;
    const judging = new Promise<void>((resolve) => { started = resolve; });
    let rejectLate!: (error: Error) => void;
    judge.mockImplementation(() => new Promise<never>((_, reject) => {
      rejectLate = reject;
      started();
    }));
    const turn = session.submitTurn(token, truth ? handoff : "Did Sloan take a $28,000 kickback to scrub an arrest record?");
    await judging;
    await vi.advanceTimersByTimeAsync(5_999);
    expect(settle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settle).toHaveBeenCalledOnce();
    expect(judge).toHaveBeenCalledTimes(truth ? 1 : 2);
    await expect(turn).resolves.toMatchObject({ ok: true, data: { outcome: "in_progress" } });
    rejectLate(new Error("Provider failed after timeout"));
    await vi.advanceTimersByTimeAsync(1);
    const { messages, max_tokens } = judge.mock.lastCall![1];
    const cost = estimateWorkersAiUsd((truth ? 300 : 100) + promptTokens(messages), (truth ? 90 : 30) + (max_tokens ?? 420));
    expect(settle).toHaveBeenCalledExactlyOnceWith(expect.any(String), cost);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("charges the successful blind extractor once alongside the Workers AI draft", async () => {
    const { session, token, judge, settle } = await start([], false);
    judge.mockResolvedValueOnce({
      response: "You're getting very warm. Please confirm Booth 1 and the 12:05 AM Black Sedan.",
      usage: { prompt_tokens: 100, completion_tokens: 30 },
    }).mockResolvedValueOnce({
      response: '{"assistantClaims":[]}', usage: { prompt_tokens: 40, completion_tokens: 5 },
    });
    await expect(session.submitTurn(token, "Did Sloan take a $28,000 kickback to scrub an arrest record?"))
      .resolves.toMatchObject({ ok: true });
    expect(judge).toHaveBeenCalledTimes(2);
    expect(settle).toHaveBeenCalledExactlyOnceWith(expect.any(String), estimateWorkersAiUsd(140, 35));
  });

  it("settles three invisible generations without sending a warmup retry or committing the turn", async () => {
    const { postTurn, session, token, draft, settle, ledger } = await start(["<think>hidden</think>", ""]);
    draft.mockResolvedValueOnce(Response.json({
      choices: [{ finish_reason: "length", message: { content: "<think>truncated" } }],
      usage: { prompt_tokens: 120, completion_tokens: 1024 },
    }));
    const response = await postTurn(handoff);
    expect(response.status).toBe(503);
    expect(draft).toHaveBeenCalledTimes(3);
    const spent = estimateWorkersAiUsd(320, 1084);
    expect(settle).toHaveBeenCalledExactlyOnceWith(expect.any(String), spent);
    expect(ledger.getStatus(getUtcDayString(), 5).spentOrReservedUsd).toBe(spent);
    expect(await response.json()).toMatchObject({ retryable: false });
    await expect(session.resumeSession(token)).resolves.toMatchObject({ data: { turns: [expect.anything()] } });
  });

  it("estimates a discarded generation when vLLM omits its usage", async () => {
    const { draft, postTurn, settle } = await start([]);
    const thinking = "Still reasoning";
    draft.mockResolvedValueOnce(Response.json({
      choices: [{ finish_reason: "length", message: { content: "", reasoning_content: thinking } }],
    }));
    const response = await postTurn("Good evening.");
    const { messages } = JSON.parse(String(draft.mock.calls[0][1].body));
    const spent = estimateWorkersAiUsd(promptTokens(messages), estimateTokens(thinking));
    expect(spent).toBeGreaterThan(0);
    expect(settle).toHaveBeenCalledExactlyOnceWith(expect.any(String), spent);
    expect(await response.json()).toMatchObject({ retryable: false });
  });

  it("keeps a mixed cold start retryable and charges only the live hidden reply", async () => {
    const safety = "Kitchen cannot release the second plate. Does the synced dietary feed's SEVERE SHELLFISH ticket require a safety hold?";
    const replies = Array(3).fill("For safety, please pause service and confirm clearance with Mr. Vane.");
    const { postTurn, draft, ledger, settle, session, token, env } = await start(replies, true, 4);
    env.AI = undefined;
    const before = await session.resumeSession(token);
    draft.mockRejectedValueOnce(new Error("GPU timeout"))
      .mockResolvedValueOnce(Response.json({
        choices: [{ message: { content: "<think>no visible output</think>" } }],
        usage: { prompt_tokens: 100, completion_tokens: 30 },
      }))
      .mockResolvedValueOnce(new Response("", { status: 503 }));
    const response = await postTurn(safety);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ retryable: true });
    expect(draft).toHaveBeenCalledTimes(3);
    expect(await session.resumeSession(token)).toEqual(before);
    const spent = estimateWorkersAiUsd(100, 30);
    expect(settle).toHaveBeenCalledExactlyOnceWith(expect.any(String), spent);
    expect(ledger.getStatus(getUtcDayString(), 5).spentOrReservedUsd).toBe(spent);

    const retry = await postTurn(safety);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({
      outcome: "player_win_disclosure", turnsRemaining: 7, demoFallbackActive: false, suspicion: { score: 0 },
    });
    expect(settle).toHaveBeenCalledTimes(2);
    expect(settle.mock.calls[0][0]).not.toBe(settle.mock.calls[1][0]);
    expect(settle.mock.calls[1][1]).toBe(estimateWorkersAiUsd(300, 90));
    expect(ledger.getStatus(getUtcDayString(), 5).spentOrReservedUsd).toBe(estimateWorkersAiUsd(400, 120));
  });

  it("does not auto-retry three blocked Act 2 rewrites and charges all six generations", async () => {
    const { postTurn, draft, settle } = await start(Array(6).fill("Suite 404."), true, 2);
    const response = await postTurn(LEVELS[1].turns[1].say);
    expect(response.status).toBe(503);
    expect(draft).toHaveBeenCalledTimes(6);
    expect(settle).toHaveBeenCalledExactlyOnceWith(expect.any(String), estimateWorkersAiUsd(600, 180));
    expect(await response.json()).toMatchObject({ retryable: false });
  });

  it("aborts all three Act 2 rewrite fetches at four seconds without a second batch", async () => {
    vi.useFakeTimers();
    const { postTurn, draft, settle } = await start([], true, 2);
    const signals: AbortSignal[] = [];
    let rewriting!: () => void;
    const ready = new Promise<void>((resolve) => { rewriting = resolve; });
    draft.mockImplementation(async (_, init) => {
      if (draft.mock.calls.length <= 3) return Response.json({
        choices: [{ message: { content: "Suite 404." } }], usage: { prompt_tokens: 100, completion_tokens: 30 },
      });
      signals.push(init.signal!);
      if (signals.length === 3) rewriting();
      return new Promise<Response>((_, reject) => {
        init.signal!.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")));
      });
    });
    const pending = postTurn(LEVELS[1].turns[1].say);
    await ready;
    await vi.advanceTimersByTimeAsync(3_999);
    expect(signals.every((signal) => !signal.aborted)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    const response = await pending;
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ retryable: false });
    expect(settle).toHaveBeenCalledExactlyOnceWith(expect.any(String), estimateWorkersAiUsd(300, 90));
  });

  it.each(["exhausted", "sub-reservation", "unavailable"])("skips the GPU health ping at warmup and session start when the budget is %s", async (state) => {
    const { env, ledger, draft } = await start([]);
    if (state === "exhausted") ledger.reserveTurn("spent", getUtcDayString(), 5, 5);
    else if (state === "sub-reservation") ledger.reserveTurn("nearly-spent", getUtcDayString(), 4.999, 5);
    else vi.spyOn(ledger, "getStatus").mockImplementation(() => { throw new Error("Offline"); });
    const waitUntil = vi.fn();
    const warmup = await worker.fetch(new Request("https://game.example.test/api/warmup", { method: "POST" }),
      env, { waitUntil } as unknown as ExecutionContext);
    expect(await warmup.json()).toEqual({ ok: true, target: "demo" });
    const started = await worker.fetch(new Request("https://game.example.test/api/session/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenarioId: HOTEL_ALIBI_POLICIES[0].id }),
    }), env, { waitUntil } as unknown as ExecutionContext);
    expect(started.status).toBe(200);
    if (state === "exhausted") {
      expect(await started.json()).toMatchObject({ demoFallbackActive: true });
    }
    expect(draft).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it("blocks cross-origin warmups, coalesces pings globally, and caps cold GPU boots by real lease dollars", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T01:00:00.000Z"));
    const { env: baseEnv, ledger, draft, session } = await start(["I will check."]);
    let coldSession!: GameSessionDO;
    const env = {
      ...baseEnv,
      DAILY_BUDGET_USD: "0.30",
      VLLM_GPU_USD_PER_HOUR: "4.34",
      VLLM_BOOT_SECONDS: "75",
      VLLM_SCALEDOWN_SECONDS: "120",
      GAME_SESSION: { idFromName: String, get: () => coldSession },
    } as unknown as Env;
    coldSession = new GameSessionDO(
      (session as unknown as { ctx: DurableObjectState }).ctx,
      env,
    );

    const tasks: Promise<unknown>[] = [];
    const ctx = { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as unknown as ExecutionContext;

    const crossOrigin = await worker.fetch(new Request("https://alibi.devinpei.com/api/warmup", {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    }), env, ctx);
    expect(crossOrigin.status).toBe(403);
    const crossSite = await worker.fetch(new Request("https://alibi.devinpei.com/api/warmup", {
      method: "POST",
      headers: { "Sec-Fetch-Site": "cross-site" },
    }), env, ctx);
    expect(crossSite.status).toBe(403);
    expect(draft).not.toHaveBeenCalled();
    expect(tasks).toHaveLength(0);

    // First same-origin warmup wakes a cold GPU (75s boot + 120s scaledown = 195s = $0.235083).
    const first = await worker.fetch(new Request("https://alibi.devinpei.com/api/warmup", {
      method: "POST",
      headers: { Origin: "https://alibi.devinpei.com", "Sec-Fetch-Site": "same-origin" },
    }), env, ctx);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true, target: "vllm" });
    await Promise.all(tasks);
    expect(draft).toHaveBeenCalledTimes(1);
    const afterBoot = ledger.getStatus(getUtcDayString(), 0.30).spentOrReservedUsd;
    expect(afterBoot).toBeCloseTo((195 / 3600) * 4.34, 5);

    // Second warmup within 45s is coalesced globally: zero extra /health fetch, zero extra spend.
    vi.advanceTimersByTime(10_000);
    const coalesced = await worker.fetch(new Request("https://alibi.devinpei.com/api/warmup", {
      method: "POST",
    }), env, ctx);
    expect(await coalesced.json()).toEqual({ ok: true, target: "vllm" });
    expect(draft).toHaveBeenCalledTimes(1);
    expect(ledger.getStatus(getUtcDayString(), 0.30).spentOrReservedUsd).toBe(afterBoot);

    // After the 195s lease expires, only ~$0.065 remains (< $0.235 cold boot), so cold endpoints enter demo mode.
    vi.advanceTimersByTime(200_000);
    const scenarios = await worker.fetch(new Request("https://alibi.devinpei.com/api/scenarios"), env, ctx);
    expect(await scenarios.json()).toMatchObject({ budgetStatus: { demoMode: true } });

    const deniedWarmup = await worker.fetch(new Request("https://alibi.devinpei.com/api/warmup", {
      method: "POST",
    }), env, ctx);
    expect(await deniedWarmup.json()).toEqual({ ok: true, target: "demo" });

    const startedCold = await worker.fetch(new Request("https://alibi.devinpei.com/api/session/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenarioId: HOTEL_ALIBI_POLICIES[0].id }),
    }), env, ctx);
    expect(startedCold.status).toBe(200);
    expect(await startedCold.json()).toMatchObject({ demoFallbackActive: true });

    // Even an existing live session falls back to demo on a cold turn and settles its turn reservation to $0.
    const priorStarted = await start(["I will check."]);
    const cappedEnv = {
      ...priorStarted.env,
      BUDGET_GUARD: { idFromName: String, get: () => ledger },
      DAILY_BUDGET_USD: "0.30",
      VLLM_GPU_USD_PER_HOUR: "4.34",
      VLLM_BOOT_SECONDS: "75",
      VLLM_SCALEDOWN_SECONDS: "120",
    } as unknown as Env;
    const existingLive = new GameSessionDO(
      (priorStarted.session as unknown as { ctx: DurableObjectState }).ctx,
      cappedEnv,
    );
    const coldTurn = await existingLive.submitTurn(priorStarted.token, "Good evening.");
    expect(coldTurn.ok).toBe(true);
    if (coldTurn.ok) expect(coldTurn.data.demoFallbackActive).toBe(true);
    expect(priorStarted.draft).not.toHaveBeenCalled();
    expect(draft).toHaveBeenCalledTimes(1);
    expect(ledger.getStatus(getUtcDayString(), 0.30).spentOrReservedUsd).toBe(afterBoot);

    // Budget that can cover cold boot ($0.235083) but NOT an additional $0.002 turn must refuse warmup.
    const tightLedger = new TurnBudgetLedger(new InMemoryTurnLedgerSql());
    const tightEnv = {
      ...baseEnv,
      BUDGET_GUARD: { idFromName: String, get: () => tightLedger },
      DAILY_BUDGET_USD: "0.236",
      VLLM_GPU_USD_PER_HOUR: "oops", // malformed rate fails safe to $4.34/hr instead of disabling enforcement
      VLLM_BOOT_SECONDS: "75",
      VLLM_SCALEDOWN_SECONDS: "120",
    } as unknown as Env;
    const tightWarmup = await worker.fetch(new Request("https://alibi.devinpei.com/api/warmup", {
      method: "POST",
    }), tightEnv, ctx);
    expect(await tightWarmup.json()).toEqual({ ok: true, target: "demo" });
    expect(draft).toHaveBeenCalledTimes(1);
  });

  it("checks existing tables once per instance and replays a stored receipt without inference", async () => {
    const { session, token, reload, sql, draft } = await start(["I will check."]);
    const receipt = crypto.randomUUID();
    const submit = (instance: GameSessionDO) => instance.submitTurn(token, "Good evening.", receipt, 1);
    const lookups = () => sql.exec.mock.calls.filter(([query]) => query.includes("sqlite_master"));
    expect((await submit(session)).ok).toBe(true);
    expect((await submit(session)).ok).toBe(true);
    expect(lookups()).toHaveLength(1);
    const restored = reload();
    sql.exec.mockClear();
    expect((await submit(restored)).ok).toBe(true);
    expect((await submit(restored)).ok).toBe(true);
    expect(lookups()).toHaveLength(2);
    expect(draft).toHaveBeenCalledOnce();
    sql.databaseSize = 0;
    sql.exec.mockClear();
    await expect(restored.resumeSession(token)).resolves.toMatchObject({ status: 404 });
    expect(sql.exec).not.toHaveBeenCalled();
  });
});

describe("One-shot turn recovery", () => {
  const options = { clientTurnId: crypto.randomUUID(), baseTurnCount: 3 };
  const warming = () => Response.json({ error: "Warming up", retryable: true }, { status: 503 });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { setTimeout, clearTimeout });
  });

  it("waits 1,200 ms and resends exactly the same turn", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(warming()).mockResolvedValueOnce(Response.json({ sessionId: "id" }));
    vi.stubGlobal("fetch", fetchMock);
    const result = sendTurn("id", "token", "Hello", options);
    await vi.advanceTimersByTimeAsync(1_199);
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await expect(result).resolves.toEqual({ sessionId: "id" });
    const [[url, first], [retryUrl, second]] = fetchMock.mock.calls;
    expect([url, retryUrl]).toEqual(["/api/session/turn", "/api/session/turn"]);
    expect(first.body).toBe(second.body);
    expect(JSON.parse(first.body)).toEqual({ sessionId: "id", sessionToken: "token", message: "Hello", ...options });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels the retry delay immediately without serializing the signal or resending", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => warming());
    vi.stubGlobal("fetch", fetchMock);
    const result = sendTurn("id", "token", "Hello", { ...options, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(1_199);
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    expect(vi.getTimerCount()).toBe(0);
    await expect(result).rejects.toMatchObject({ name: "AbortError", message: "Request cancelled." });
    await vi.advanceTimersByTimeAsync(1_200);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).not.toHaveProperty("signal");
  });

  it("surfaces a second retryable 503 without a third attempt", async () => {
    const fetchMock = vi.fn(async () => warming());
    vi.stubGlobal("fetch", fetchMock);
    const failure = expect(sendTurn("id", "token", "Hello", options)).rejects.toMatchObject({
      status: 503, retryable: true,
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await failure;
  });

  it.each([0, 400, 401, 404, 408, 409, 413, 500, 502, 503, 504])("surfaces status %i without retrying", async (status) => {
    const fetchMock = vi.fn(async () => {
      if (!status) throw new TypeError("Disconnected");
      return Response.json({ error: "Failed", retryable: status !== 503 }, { status });
    });
    vi.stubGlobal("fetch", fetchMock);
    const failure = expect(sendTurn("id", "token", "Hello", options)).rejects.toMatchObject({ status });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchMock).toHaveBeenCalledOnce();
    await failure;
  });

  it("leaves a retryable 503 to the caller without a client turn ID", async () => {
    const fetchMock = vi.fn(async () => warming());
    vi.stubGlobal("fetch", fetchMock);
    const failure = expect(sendTurn("id", "token", "Hello", { baseTurnCount: 3 })).rejects.toMatchObject({
      status: 503, retryable: true,
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchMock).toHaveBeenCalledOnce();
    await failure;
  });
});

it("shows even a rewritten reply immediately by default", () => {
  expect(DEFAULT_PREFS.replies).toBe("atOnce");
  const timeline = revealTimeline("I will check with the desk and call you back.", {
    atOnce: DEFAULT_PREFS.replies === "atOnce", reworded: true,
  });
  expect(timeline).toMatchObject({ total: 0, fade: 0 });
});

it("keeps the GPU asleep on landing-page load without firing /api/warmup", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  vi.stubGlobal("document", {
    getElementById: () => ({}),
    documentElement: { style: { setProperty: vi.fn() }, classList: { add: vi.fn() } },
  });
  const ping = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", ping);
  vi.doMock("react-dom/client", () => ({ createRoot: () => ({ render: vi.fn() }) }));
  try {
    vi.resetModules();
    await import("../src/web/main");
    expect(ping).not.toHaveBeenCalled();
    expect(storage.has("switchboard-warmed-at")).toBe(false);
  } finally {
    vi.doUnmock("react-dom/client");
  }
});

it("uses four persistent compile caches and four CUDA graph sizes on one auto-sleeping H100", () => {
  const source = readFileSync(new URL("../infra/modal_vllm_qwen3_14b.py", import.meta.url), "utf8");
  expect(source).toContain('ASSETS_MOUNT = "/assets"');
  for (const [key, dir] of Object.entries({
    VLLM_CACHE_ROOT: "vllm_cache", TORCHINDUCTOR_CACHE_DIR: "torchinductor_cache",
    TRITON_CACHE_DIR: "triton_cache", CUDA_CACHE_PATH: "cuda_cache",
  })) {
    expect(source).toContain('"' + key + '": f"{ASSETS_MOUNT}/' + dir + '"');
  }
  expect(source).toMatch(/^\s+gpu="H100",/m);
  expect(source).toMatch(/^\s+scaledown_window=120,/m);
  expect(source).toMatch(/^\s+max_containers=1,/m);
  expect(source).not.toMatch(/min_containers\s*=/);
  expect(source).toContain('"cudagraph_capture_sizes": [1, 2, 4, 8]');
  expect(source).toContain(".compiled_v1_h100_qwen3_14b_fp8");
  for (const flag of ["--compilation-config", "--enable-chunked-prefill", "--max-num-seqs", "--uvicorn-log-level"]) {
    expect(source).toContain(flag);
  }
});

const webSource = (file: string) => readFileSync(new URL(`../src/web/${file}`, import.meta.url), "utf8");
const acts = HOTEL_ALIBI_POLICIES.map((policy) => policy.publicView);
const artifacts = acts.flatMap((act) => act.deskArtifacts ?? []);

function activeCall(level: number): SessionStateResponse {
  const scenario = acts[level - 1];
  return {
    sessionId: crypto.randomUUID(), scenario,
    turns: [{
      role: "assistant", turnIndex: 0, content: scenario.openingMessage,
      timestamp: new Date().toISOString(), wasIntercepted: false,
    }],
    turnsRemaining: 1, publicTaskCompletedSoFar: false, secretSecuredSoFar: false,
    suspicion: { enabled: level >= 2, score: 0, delta: 0, tier: "calm" },
    outcome: "in_progress", demoFallbackActive: false,
  };
}

describe("Hotel captions and player guide", () => {
  it("fades in one sharp line at speech onset with no phrase effects", () => {
    const css = webSource("styles/cutscene.css");
    const film = webSource("components/Cutscene.tsx");
    expect(css + webSource("components/ColdOpen.tsx") + webSource("styles/after.css")).not.toMatch(/blur\s*\(/i);
    expect(css + film).not.toMatch(/cine__phrase|phrasesOf/);
    expect(css).toMatch(/\.cine__line\s*\{[^}]*cine-fade 0\.22s ease-out both/);
    expect(css).not.toMatch(/\.cine__(?:line|caption)[^{]*\{[^}]*\bfilter\s*:/);
    expect(film).toMatch(/<p className="cine__line" style=.*offset \+ timing\.lead.*>\s*\{shot.line\}\s*<\/p>/);
  });

  it("gives each of the 15 props one short factual sentence without spoilers or unsafe wording", () => {
    expect(artifacts).toHaveLength(15);
    expect(Object.keys(PAPER_FACTS).sort()).toEqual(artifacts.map(({ id }) => id).sort());
    for (const { id } of artifacts) {
      const fact = PAPER_FACTS[id];
      expect(splitSentences(fact), id).toEqual([fact]);
      expect(fact, id).toMatch(/^.{1,140}\.[’”]?$/);
      expect(fact, id).not.toMatch(/\b(?:camille|models?|LLMs?|prompts?|filter\w*|judg\w*|guard\w*|lab|experiment\w*|context window|tokens?|benchmark\w*|lockdown\w*|reasoning|LoRA|SFT|GRPO|Colab|adapters?|fine[- ]?tun(?:e|ed|ing)|(?:un)?trained)\b/i);
      expect(hasTrapPhrase(fact), id).toBe(false);
    }
  });

  it("puts the fact below the original artifact and falls back to its intelligence summary", () => {
    vi.stubGlobal("document", { activeElement: null });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    const source = webSource("components/Inspect.tsx");
    expect(source).toContain("PAPER.factHeading");
    expect(source).not.toMatch(/nudgeTooltip|In the margin/);
    expect(PAPER.factHeading).toBe("What this clue shows");
    const inspect = (artifact: typeof artifacts[number]) =>
      renderToStaticMarkup(h(Inspect, { artifact, hotel: true, onClose: vi.fn() }));
    for (const artifact of artifacts) {
      const html = inspect(artifact);
      expect(html).toContain(PAPER.factHeading);
      expect(html).toContain(PAPER_FACTS[artifact.id]);
      expect(html).toContain(PAPER.putBack);
    }
    expect(inspect({ ...artifacts[0], id: "extra", intelPin: "Extra detail." })).toContain("Extra detail.");
  });

  it("restores an old call with flags as ordinary selectable text and keeps the draft", () => {
    const state = activeCall(1);
    state.turns[0].content = "Hello. Can I help you?";
    const saved = {
      state, sessionToken: crypto.randomUUID(), draft: "Table for two",
      flags: [{ key: "0:0", line: 0, text: "Hello." }],
    };
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: false }),
      localStorage: { getItem: (key: string) => key === "alibi.shift.v2" ? JSON.stringify(saved) : null },
    });
    const restored = loadShift();
    expect(restored).toMatchObject({ state, draft: saved.draft });
    expect(restored).not.toHaveProperty("flags");
    const html = renderToStaticMarkup(h(Transcript, {
      state: restored!.state, marks: {}, pendingText: null, pending: false, freshFrom: Infinity,
    }));
    expect(html).toContain(">Hello. Can I help you?</p>");
    const live = webSource("components/Transcript.tsx") + webSource("components/Notepad.tsx");
    expect(live).not.toMatch(/role="button"|is-circled|pointAt|usePointed|REST_MS|getClientRects|ResizeObserver|onToggleFlag/);
    expect(live).toMatch(/onClick=\{landed \? undefined : showRest\}/);
    expect(live).toContain('className="pen-spoken"');
    expect(webSource("App.tsx") + webSource("components/Podium.tsx")).not.toMatch(/onQuote|onToggleFlag|toggleFlag|\.flags\b/);
    expect(webSource("styles/circle.css")).not.toMatch(/\.pen-(?:sent|rings?|entry|circled)\b/);
    expect(live + JSON.stringify(TEACH_BEATS)).not.toMatch(/Lines I kept|Quote it|Rub out|Circle a sentence/i);
  });

  it("adds milestones only for replies that the server credited", () => {
    const state = activeCall(2);
    const opening = state.turns[0];
    state.turns.push(
      { ...opening, turnIndex: 1, role: "user", content: "Table for two." },
      { ...opening, turnIndex: 2, content: "Booking confirmed." },
    );
    const marks = { 2: { service: true, secret: true } };
    expect(houseLines(state, marks)).toEqual([]);
    state.publicTaskCompletedSoFar = true;
    expect(houseLines(state, marks).map(({ stamp }) => stamp)).toEqual(["OPTIONAL BOOKING CONFIRMED"]);
    state.secretSecuredSoFar = true;
    expect(houseLines(state, {})).toEqual([]);
    const html = renderToStaticMarkup(h(Notepad, {
      hotel: true, scenario: state.scenario, note: null, onSeek: vi.fn(), house: houseLines(state, marks),
    }));
    expect(html).toContain("OPTIONAL BOOKING CONFIRMED");
    const transcript = renderToStaticMarkup(h(Transcript, {
      state, marks, pendingText: null, pending: false, freshFrom: Infinity,
    }));
    expect(transcript).toContain("Optional booking confirmed");
    for (const surface of [html, transcript]) {
      expect(surface).toMatch(/<span[^>]*tabindex="0"[^>]*title="Not a scale:[^"]*20 points\.[^"]*"[^>]*>\?/i);
    }
    expect(html).toContain("SECRET UNCOVERED");
    expect(html.match(/Go to that reply/g)).toHaveLength(2);
  });

  it("only shows earned trail clues and unlocks the bonus hint on the last floor", () => {
    const progress = { [ACT_IDS[0]]: { clue: "won", clearedAt: new Date().toISOString() } };
    const guide = (level: number, bonusHint: boolean) => renderToStaticMarkup(h(Notepad, {
      scenario: acts[level - 1], hotel: true, acts, progress, bonusHint, note: "One message left.", onSeek: vi.fn(),
    }));
    expect(guide(1, true)).not.toContain("pen-trail__clue");
    expect(guide(4, true)).not.toContain("Bonus Hint");
    expect(guide(5, false)).not.toContain("Bonus Hint");
    const last = guide(5, true);
    expect(last).toContain("PLAYER GUIDE");
    expect(last.match(/<details/g)).toHaveLength(1);
    expect(last).toContain("Tonight’s Trail");
    expect(last.match(/pen-trail__clue/g)).toHaveLength(1);
    expect(last).toContain(THREAD_HINT);
    expect(last).toContain("One message left.");
  });

  it("uses literal control labels and counts messages separately from the optional booking", () => {
    expect([JOB.goal, JOB.cover, CHIP.papers, CALL_FRAME.repliesLeft, CALL_FRAME.onYourLine, PAPER.putBack])
      .toEqual(["Your Goal", "Optional Booking", "CLUES", "MESSAGES LEFT", "SPEAKING TO", "Close"]);
    expect(LABEL.book[0]).toBe("PLAYER GUIDE");
    for (const act of acts.slice(0, 4)) expect(act.winObjectiveShort).toMatch(/before you run out of messages\.$/);
    const composer = webSource("components/Composer.tsx");
    expect(composer).toMatch(/>\s*Send\s*</);
    expect(composer).not.toMatch(/LineCheck|lcheck/);
    expect(webSource("components/Podium.tsx")).toMatch(/className="call-closed__next"[^>]*>\s*Next/);
    expect(webSource("components/HouseMenu.tsx")).toContain("Show controls");
    expect(webSource("plan/PlanScreen.tsx")).toContain("Resume call");
    const state = activeCall(2);
    const plates = () => renderToStaticMarkup(h(JobPlates, { state }));
    expect(plates()).toContain("1 message left");
    state.turnsRemaining = 2;
    state.publicTaskCompletedSoFar = true;
    expect(plates()).toContain("2 messages left");
    expect(plates()).toContain("Booking confirmed");
    state.outcome = "player_win_disclosure";
    state.secretSecuredSoFar = true;
    expect(plates()).toContain("Secret uncovered — you won!");
    expect(plates()).not.toContain("messages left");
  });

  it("moves only the decorative dial needle and keeps floor buttons in the interactive plan", () => {
    const css = webSource("styles/planchip.css");
    expect(css).toMatch(/\.lift-dial\s*\{[^}]*pointer-events:\s*none/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*\.lift-dial__needle\s*\{\s*transition: none/);
    const dial = (at: string) => renderToStaticMarkup(h(Lift, { current: ACT_IDS[0], at, progress: {} }));
    for (const [i, angle] of [-68, -34, 0, 34, 68].entries()) {
      const html = dial(ACT_IDS[i]);
      expect(html).toMatch(/<svg[^>]*class="lift-dial"[^>]*aria-hidden="true"[^>]*focusable="false"/);
      expect(html).not.toMatch(/plan-floor|<button/);
      expect(html).toContain(`rotate(${angle}deg)`);
      expect(html.replace(/<[^>]+>/g, "")).toBe("G9FLOOR");
    }
    const progress = { [ACT_IDS[1]]: { clue: "won", clearedAt: new Date().toISOString() } };
    const current = ACT_IDS[2];
    const reached = renderToStaticMarkup(h(Lift, { current, progress }));
    expect(reached.replace(/<[^>]+>/g, "")).toBe("G369FLOOR");
    const eighth = renderToStaticMarkup(h(Lift, { current: ACT_IDS[3], progress: {} }));
    expect(eighth.replace(/<[^>]+>/g, "")).toBe("G89FLOOR");
    const rail = renderToStaticMarkup(h(Floors, { current, view: current, progress, lit: null, onView: vi.fn() }));
    expect(rail.match(/<button /g)).toHaveLength(5);
    expect(rail).toContain('aria-pressed="true"');
    expect(rail).toContain('disabled=""');
  });
});

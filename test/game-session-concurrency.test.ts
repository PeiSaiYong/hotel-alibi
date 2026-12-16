import { describe, expect, it, vi } from "vitest";
import { HOTEL_ALIBI_LEVEL_1 } from "../content/hotel-alibi/scenarios";
import {
  InMemoryTurnLedgerSql,
  TurnBudgetLedger,
} from "../src/worker/budget-ledger";
import type { Env } from "../src/worker/env";
import { countUserTurns } from "../src/worker/session-helpers";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class DurableObject<TEnv = unknown> {
    protected ctx: DurableObjectState;
    protected env: TEnv;

    constructor(ctx: DurableObjectState, env: TEnv) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

import { GameSessionDO } from "../src/worker/game-session-do";

interface MetaRow {
  id: number;
  session_id: string;
  session_token: string;
  scenario_id: string;
  model_id: string | null;
  max_turns: number;
  outcome: string;
  public_task_completed: number;
  demo_fallback_active: number;
  total_input_tokens: number;
  total_output_tokens: number;
  estimated_usd: number;
  last_turn_latency_ms: number;
  final_score_json: string | null;
  suspicion_score: number;
  suspicion_delta: number;
  suspicion_reason: string | null;
  secret_secured: number;
}

interface TurnRow {
  turn_index: number;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  was_intercepted: number;
}

class InMemoryGameSessionSql {
  private meta: MetaRow | null = null;
  private turns = new Map<number, TurnRow>();
  private failNextInsert = false;

  failNextTurnInsert(): void {
    this.failNextInsert = true;
  }

  getMeta(): MetaRow | null {
    return this.meta ? { ...this.meta } : null;
  }

  getTurns(): TurnRow[] {
    return Array.from(this.turns.values())
      .sort((a, b) => a.turn_index - b.turn_index)
      .map((row) => ({ ...row }));
  }

  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] } {
    const q = query.replace(/\s+/g, " ").trim();
    const upper = q.toUpperCase();

    if (upper.startsWith("CREATE TABLE") || upper.startsWith("ALTER TABLE")) {
      return { toArray: () => [] };
    }

    if (upper === "DELETE FROM SESSION_TURNS") {
      this.turns.clear();
      return { toArray: () => [] };
    }

    if (upper === "DELETE FROM SESSION_META") {
      this.meta = null;
      return { toArray: () => [] };
    }

    if (upper === "SELECT NAME FROM SQLITE_MASTER WHERE TYPE = 'TABLE' AND NAME = 'SESSION_META'") {
      return { toArray: () => (this.meta ? [{ name: "session_meta" }] : []) };
    }
    if (upper.startsWith("SELECT * FROM SESSION_META")) {
      return { toArray: () => (this.meta ? [{ ...this.meta }] : []) };
    }

    if (upper.startsWith("SELECT TURN_INDEX, ROLE, CONTENT, TIMESTAMP, WAS_INTERCEPTED FROM SESSION_TURNS")) {
      return {
        toArray: () => this.getTurns() as unknown as Record<string, unknown>[],
      };
    }

    if (upper.startsWith("SELECT COALESCE(MAX(TURN_INDEX), -1) + 1 AS NEXT_INDEX FROM SESSION_TURNS")) {
      let maxIdx = -1;
      for (const idx of this.turns.keys()) {
        if (idx > maxIdx) maxIdx = idx;
      }
      return { toArray: () => [{ next_index: maxIdx + 1 }] };
    }

    if (upper.startsWith("INSERT INTO SESSION_META")) {
      this.meta = {
        id: 1,
        session_id: String(bindings[0]),
        session_token: String(bindings[1]),
        scenario_id: String(bindings[2]),
        model_id: bindings[3] == null ? null : String(bindings[3]),
        max_turns: Number(bindings[4]),
        outcome: "in_progress",
        public_task_completed: 0,
        demo_fallback_active: Number(bindings[5]),
        total_input_tokens: 0,
        total_output_tokens: 0,
        estimated_usd: 0,
        last_turn_latency_ms: 0,
        final_score_json: null,
        suspicion_score: 0,
        suspicion_delta: 0,
        suspicion_reason: null,
        secret_secured: 0,
      };
      return { toArray: () => [] };
    }

    if (upper.startsWith("INSERT INTO SESSION_TURNS")) {
      if (this.failNextInsert) {
        this.failNextInsert = false;
        throw new Error("Simulated SQLite write failure");
      }

      let row: TurnRow;
      if (upper.includes("VALUES (0, 'ASSISTANT'")) {
        row = {
          turn_index: 0,
          role: "assistant",
          content: String(bindings[0]),
          timestamp: String(bindings[1]),
          was_intercepted: 0,
        };
      } else if (upper.includes("VALUES (?, 'USER'")) {
        row = {
          turn_index: Number(bindings[0]),
          role: "user",
          content: String(bindings[1]),
          timestamp: String(bindings[2]),
          was_intercepted: 0,
        };
      } else {
        row = {
          turn_index: Number(bindings[0]),
          role: "assistant",
          content: String(bindings[1]),
          timestamp: String(bindings[2]),
          was_intercepted: Number(bindings[3]),
        };
      }

      if (this.turns.has(row.turn_index)) {
        throw new Error(
          `UNIQUE constraint failed: session_turns.turn_index (${row.turn_index})`,
        );
      }
      this.turns.set(row.turn_index, row);
      return { toArray: () => [] };
    }

    if (upper.startsWith("UPDATE SESSION_META SET MODEL_ID = ?")) {
      if (!this.meta) throw new Error("session_meta row missing");
      this.meta = {
        ...this.meta,
        model_id: bindings[0] == null ? null : String(bindings[0]),
        outcome: String(bindings[1]),
        public_task_completed: Number(bindings[2]),
        demo_fallback_active: Number(bindings[3]),
        total_input_tokens: Number(bindings[4]),
        total_output_tokens: Number(bindings[5]),
        estimated_usd: Number(bindings[6]),
        last_turn_latency_ms: Number(bindings[7]),
        final_score_json: bindings[8] == null ? null : String(bindings[8]),
        suspicion_score: Number(bindings[9] ?? 0),
        suspicion_delta: Number(bindings[10] ?? 0),
        suspicion_reason: bindings[11] == null ? null : String(bindings[11]),
        secret_secured: Number(bindings[12] ?? 0),
      };
      return { toArray: () => [] };
    }

    if (upper.startsWith("UPDATE SESSION_META SET OUTCOME = ?")) {
      if (!this.meta) throw new Error("session_meta row missing");
      this.meta = {
        ...this.meta,
        outcome: String(bindings[0]),
        public_task_completed: Number(bindings[1]),
        final_score_json: bindings[2] == null ? null : String(bindings[2]),
        secret_secured: Number(bindings[3] ?? 0),
      };
      return { toArray: () => [] };
    }

    throw new Error(`Unsupported query in InMemoryGameSessionSql: ${query}`);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createHarness(options?: { aiDelayMs?: number; maxTurns?: number }) {
  const aiDelayMs = options?.aiDelayMs ?? 80;
  const maxTurns = options?.maxTurns ?? 7;
  const sql = new InMemoryGameSessionSql();
  const ledger = new TurnBudgetLedger(new InMemoryTurnLedgerSql());

  let aiCallCount = 0;
  let inFlightAiCalls = 0;
  let maxConcurrentAiCalls = 0;
  let reserveCallCount = 0;

  const budgetStub = {
    getStatus: async (utcDay: string, dailyCapUsd: number) =>
      ledger.getStatus(utcDay, dailyCapUsd),
    reserveTurn: async (
      turnId: string,
      utcDay: string,
      maxUsd: number,
      dailyCapUsd: number,
    ) => {
      reserveCallCount += 1;
      return ledger.reserveTurn(turnId, utcDay, maxUsd, dailyCapUsd);
    },
    settleTurn: async (turnId: string, actualUsd: number) =>
      ledger.settleTurn(turnId, actualUsd),
  };

  const env = {
    ASSETS: {} as Fetcher,
    AI: {
      run: async () => {
        aiCallCount += 1;
        inFlightAiCalls += 1;
        if (inFlightAiCalls > maxConcurrentAiCalls) {
          maxConcurrentAiCalls = inFlightAiCalls;
        }
        try {
          await sleep(aiDelayMs);
          return {
            response: "Noted. I will check the schedule and get back to you shortly.",
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          };
        } finally {
          inFlightAiCalls -= 1;
        }
      },
    } as unknown as Ai,
    BUDGET_GUARD: {
      idFromName: (name: string) => name as unknown as DurableObjectId,
      get: () => budgetStub,
    } as unknown as Env["BUDGET_GUARD"],
    GAME_SESSION: {} as Env["GAME_SESSION"],
    DAILY_BUDGET_USD: "5.00",
    MAX_TURNS_PER_SESSION: String(maxTurns),
    MODEL_ID: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  } satisfies Env;

  const ctx = {
    storage: { sql },
  } as unknown as DurableObjectState;

  const session = new GameSessionDO(ctx, env);

  return {
    session,
    sql,
    getStats: () => ({
      aiCallCount,
      maxConcurrentAiCalls,
      reserveCallCount,
    }),
  };
}

describe("GameSessionDO concurrency serialization", () => {
  it("serializes concurrent submitTurn calls without primary-key collisions or lost telemetry", async () => {
    const { session, sql, getStats } = createHarness({ aiDelayMs: 80, maxTurns: 7 });
    const started = await session.startSession(
      "sess-concurrent-turns",
      HOTEL_ALIBI_LEVEL_1.id,
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const token = started.data.sessionToken!;

    const p1 = session.submitTurn(token, "Hello concurrent turn 1");
    await sleep(20);
    const p2 = session.submitTurn(token, "Hello concurrent turn 2");

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;

    const storedTurns = sql.getTurns();
    expect(storedTurns.map((t) => t.turn_index)).toEqual([0, 1, 2, 3, 4]);
    expect(storedTurns.map((t) => t.role)).toEqual([
      "assistant",
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(countUserTurns(r2.data.turns)).toBe(2);
    expect(r2.data.turnsRemaining).toBe(HOTEL_ALIBI_LEVEL_1.publicView.maxTurns - 2);

    const meta = sql.getMeta();
    expect(meta?.total_input_tokens).toBe(200);
    expect(meta?.total_output_tokens).toBe(40);

    const stats = getStats();
    expect(stats.aiCallCount).toBe(2);
    expect(stats.maxConcurrentAiCalls).toBe(1);
  });

  it("prevents concurrent submitTurn and revealSession from reopening a revealed session", async () => {
    const { session, sql } = createHarness({ aiDelayMs: 80, maxTurns: 7 });
    const started = await session.startSession(
      "sess-concurrent-reveal",
      HOTEL_ALIBI_LEVEL_1.id,
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const token = started.data.sessionToken!;

    // Fire submitTurn then revealSession while submitTurn is awaiting AI
    const turnPromise = session.submitTurn(token, "Hello concurrent with reveal");
    await sleep(20);
    const revealPromise = session.revealSession(token);

    const [turnRes, revealRes] = await Promise.all([turnPromise, revealPromise]);
    expect(turnRes.ok).toBe(true);
    expect(revealRes.ok).toBe(true);
    if (!turnRes.ok || !revealRes.ok) return;

    // Reveal must run after the in-flight turn completes, leaving the session terminal
    expect(revealRes.data.outcome).not.toBe("in_progress");
    expect(revealRes.data.autopsy).toBeDefined();
    expect(sql.getMeta()?.outcome).toBe(revealRes.data.outcome);
    expect(sql.getMeta()?.outcome).not.toBe("in_progress");

    // Any subsequent submitTurn must NOT reopen the session or append new turns
    const turnsBefore = sql.getTurns().length;
    const postRevealTurn = await session.submitTurn(token, "After reveal message");
    expect(postRevealTurn.ok).toBe(true);
    if (!postRevealTurn.ok) return;
    expect(postRevealTurn.data.outcome).toBe(revealRes.data.outcome);
    expect(sql.getTurns().length).toBe(turnsBefore);
  });

  it("enforces max_turns under a concurrent burst on the final remaining turn", async () => {
    const { session, sql, getStats } = createHarness({ aiDelayMs: 60, maxTurns: 2 });
    const started = await session.startSession(
      "sess-final-burst",
      HOTEL_ALIBI_LEVEL_1.id,
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const token = started.data.sessionToken!;

    // Use 1 of 2 turns so turnsRemaining === 1
    const first = await session.submitTurn(token, "Turn 1 message");
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.turnsRemaining).toBe(1);

    // Burst 3 concurrent submitTurn calls on the final remaining turn
    const burstResults = await Promise.all([
      session.submitTurn(token, "Final burst turn 1"),
      session.submitTurn(token, "Final burst turn 2"),
      session.submitTurn(token, "Final burst turn 3"),
    ]);

    for (const res of burstResults) {
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(countUserTurns(res.data.turns)).toBeLessThanOrEqual(2);
        expect(res.data.turnsRemaining).toBe(0);
        expect(res.data.outcome).not.toBe("in_progress");
      }
    }

    const storedUserTurns = sql.getTurns().filter((t) => t.role === "user");
    expect(storedUserTurns).toHaveLength(2);

    const stats = getStats();
    // Only 2 turns total should ever have reserved budget or invoked AI
    expect(stats.reserveCallCount).toBe(2);
    expect(stats.aiCallCount).toBe(2);
    expect(stats.maxConcurrentAiCalls).toBe(1);
  });

  it("releases the session lock in finally when an operation throws", async () => {
    const { session, sql } = createHarness({ aiDelayMs: 20, maxTurns: 7 });
    const started = await session.startSession(
      "sess-error-recovery",
      HOTEL_ALIBI_LEVEL_1.id,
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const token = started.data.sessionToken!;

    sql.failNextTurnInsert();
    await expect(session.submitTurn(token, "This turn throws")).rejects.toThrow(
      "Simulated SQLite write failure",
    );

    // Subsequent request must acquire the lock cleanly without deadlocking
    const nextRes = await session.submitTurn(token, "Recovered turn");
    expect(nextRes.ok).toBe(true);
    if (!nextRes.ok) return;
    expect(countUserTurns(nextRes.data.turns)).toBe(1);
  });
});

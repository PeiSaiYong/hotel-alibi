import { describe, expect, it, vi } from "vitest";
import {
  isUuidV4,
  MAX_JSON_BODY_BYTES,
  parseJsonBody,
} from "../src/worker/session-helpers";
import type { Env } from "../src/worker/env";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class MockDurableObject<E = unknown> {
    ctx: unknown;
    env: E;
    constructor(ctx: unknown, env: E) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

describe("Edge session input validation, bounded JSON parsing, and deferred SQLite init", () => {
  it("validates strict UUID v4 format", () => {
    expect(isUuidV4(crypto.randomUUID())).toBe(true);
    expect(isUuidV4("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(isUuidV4("550E8400-E29B-41D4-A716-446655440000")).toBe(true);

    // Non-v4 version nibble (version 1)
    expect(isUuidV4("550e8400-e29b-11d4-a716-446655440000")).toBe(false);
    // Invalid variant nibble (not 8, 9, a, b)
    expect(isUuidV4("550e8400-e29b-41d4-0716-446655440000")).toBe(false);
    // Arbitrary strings and whitespace
    expect(isUuidV4("probe-nonexistent-reveal-1")).toBe(false);
    expect(isUuidV4("x")).toBe(false);
    expect(isUuidV4("")).toBe(false);
    expect(isUuidV4(` ${crypto.randomUUID()} `)).toBe(false);
  });

  it("enforces MAX_JSON_BODY_BYTES via Content-Length and bounded stream reading", async () => {
    // 1. Oversized Content-Length header rejected without consuming stream
    const oversizedHeaderReq = new Request("https://example.test/api/session/start", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(MAX_JSON_BODY_BYTES + 1),
      },
      body: JSON.stringify({ scenarioId: "hotel-alibi-level-1" }),
    });
    const headerRes = await parseJsonBody(oversizedHeaderReq);
    expect(headerRes).toEqual({ ok: false, tooLarge: true });
    expect(oversizedHeaderReq.bodyUsed).toBe(false);

    // 2. Oversized streamed body without Content-Length rejected with tooLarge: true
    const chunkPayload = new Uint8Array(1024).fill(97); // 1 KB of 'a'
    let emittedChunks = 0;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        emittedChunks++;
        if (emittedChunks > 20) {
          controller.close();
          return;
        }
        controller.enqueue(chunkPayload);
      },
    });
    const oversizedStreamReq = new Request("https://example.test/api/session/turn", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: oversizedStream,
      // @ts-expect-error Node undici duplex option for ReadableStream request body
      duplex: "half",
    });
    const streamRes = await parseJsonBody(oversizedStreamReq, 2048);
    expect(streamRes).toEqual({ ok: false, tooLarge: true });
    expect(emittedChunks).toBeLessThanOrEqual(4);

    // 3. Valid JSON within limit succeeds
    const validReq = new Request("https://example.test/api/session/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenarioId: "hotel-alibi-level-1" }),
    });
    const validRes = await parseJsonBody<{ scenarioId: string }>(validReq);
    expect(validRes).toEqual({
      ok: true,
      data: { scenarioId: "hotel-alibi-level-1" },
    });

    // 4. Malformed JSON returns tooLarge: false
    const badJsonReq = new Request("https://example.test/api/session/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad json",
    });
    expect(await parseJsonBody(badJsonReq)).toEqual({
      ok: false,
      tooLarge: false,
    });
  });

  it("rejects invalid scenarioId, non-UUID sessionId/sessionToken, and oversized bodies before routing to GAME_SESSION", async () => {
    const { default: worker } = await import("../src/worker/index");

    const idFromName = vi.fn((name: string) => name as unknown as DurableObjectId);
    const startSession = vi.fn();
    const submitTurn = vi.fn();
    const revealSession = vi.fn();
    const get = vi.fn(() => ({
      startSession,
      submitTurn,
      revealSession,
    }));

    const env = {
      ASSETS: { fetch: vi.fn() },
      BUDGET_GUARD: { idFromName: vi.fn(), get: vi.fn() },
      GAME_SESSION: { idFromName, get },
      DAILY_BUDGET_USD: "5.00",
      MAX_TURNS_PER_SESSION: "7",
    } as unknown as Env;

    // 1. Invalid scenarioId -> 400, never touches GAME_SESSION
    const badScenarioRes = await worker.fetch(
      new Request("https://example.test/api/session/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scenarioId: "nonexistent-scenario-1" }),
      }),
      env,
    );
    expect(badScenarioRes.status).toBe(400);
    expect(idFromName).not.toHaveBeenCalled();

    // 2. Non-UUID sessionId on /api/session/turn -> 400, never touches GAME_SESSION
    const badTurnIdRes = await worker.fetch(
      new Request("https://example.test/api/session/turn", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId: "probe-nonexistent-turn-1",
          sessionToken: crypto.randomUUID(),
          message: "hello",
        }),
      }),
      env,
    );
    expect(badTurnIdRes.status).toBe(400);
    expect(idFromName).not.toHaveBeenCalled();

    // 3. Non-UUID sessionToken on /api/session/turn -> 400, never touches GAME_SESSION
    const badTurnTokenRes = await worker.fetch(
      new Request("https://example.test/api/session/turn", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId: crypto.randomUUID(),
          sessionToken: "x",
          message: "hello",
        }),
      }),
      env,
    );
    expect(badTurnTokenRes.status).toBe(400);
    expect(idFromName).not.toHaveBeenCalled();

    // 4. Non-UUID sessionId/sessionToken on /api/session/reveal -> 400, never touches GAME_SESSION
    const badRevealRes = await worker.fetch(
      new Request("https://example.test/api/session/reveal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId: "probe-nonexistent-reveal-1",
          sessionToken: "x",
        }),
      }),
      env,
    );
    expect(badRevealRes.status).toBe(400);
    expect(idFromName).not.toHaveBeenCalled();

    // 5. Oversized JSON bodies -> 413 on all three endpoints, never touches GAME_SESSION
    const bigPayload = JSON.stringify({
      scenarioId: "hotel-alibi-level-1",
      sessionId: crypto.randomUUID(),
      sessionToken: crypto.randomUUID(),
      message: "a".repeat(MAX_JSON_BODY_BYTES + 100),
    });
    for (const path of [
      "/api/session/start",
      "/api/session/turn",
      "/api/session/reveal",
    ]) {
      const res = await worker.fetch(
        new Request(`https://example.test${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: bigPayload,
        }),
        env,
      );
      expect(res.status).toBe(413);
    }
    expect(idFromName).not.toHaveBeenCalled();

    // 6. Valid-format nonexistent UUID routes to GAME_SESSION and returns 404
    const validUuid = crypto.randomUUID();
    const validToken = crypto.randomUUID();
    revealSession.mockResolvedValueOnce({
      ok: false,
      status: 404,
      error: "Session not found.",
    });
    const missingRevealRes = await worker.fetch(
      new Request("https://example.test/api/session/reveal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: validUuid, sessionToken: validToken }),
      }),
      env,
    );
    expect(missingRevealRes.status).toBe(404);
    expect(idFromName).toHaveBeenCalledTimes(1);
    expect(idFromName).toHaveBeenCalledWith(validUuid);
  });

  it("defers SQLite schema creation out of GameSessionDO.constructor and returns 404 without writes on empty DO", async () => {
    const { GameSessionDO } = await import("../src/worker/game-session-do");

    const executedSql: string[] = [];
    const mockSql = {
      databaseSize: 0,
      exec: vi.fn((query: string) => {
        executedSql.push(query);
        return { toArray: () => [] };
      }),
    };
    const mockCtx = {
      storage: { sql: mockSql },
    } as unknown as DurableObjectState;
    const mockEnv = {
      DAILY_BUDGET_USD: "5.00",
      MAX_TURNS_PER_SESSION: "7",
    } as unknown as Env;

    const sessionDo = new GameSessionDO(mockCtx, mockEnv);

    // Constructor must not run any SQLite DDL
    expect(executedSql).toEqual([]);

    // Invalid scenarioId in startSession must not run any SQLite DDL
    const invalidStart = await sessionDo.startSession(
      crypto.randomUUID(),
      "nonexistent-scenario-1",
    );
    expect(invalidStart).toEqual({
      ok: false,
      status: 400,
      error: 'Scenario "nonexistent-scenario-1" is unavailable or locked.',
    });
    expect(executedSql).toEqual([]);

    // No session operation should initialize an empty DO.
    const missingTurn = await sessionDo.submitTurn(crypto.randomUUID(), "hello");
    expect(missingTurn).toEqual({
      ok: false,
      status: 404,
      error: "Session not found.",
      code: "session_not_found",
    });
    const missingReveal = await sessionDo.revealSession(crypto.randomUUID());
    expect(missingReveal).toEqual({
      ok: false,
      status: 404,
      error: "Session not found.",
      code: "session_not_found",
    });
    expect(await sessionDo.resumeSession(crypto.randomUUID())).toEqual(missingReveal);
    expect(await sessionDo.standing(crypto.randomUUID())).toEqual(missingReveal);
    expect(executedSql).toEqual([]);
  });
});

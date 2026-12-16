import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { act, createElement, isValidElement, useState, type ComponentProps, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOTEL_ALIBI_POLICIES } from "../content/hotel-alibi/scenarios";
import { GENERIC_SCHEDULING_BASELINE } from "../content/generic/scheduling-baseline";
import type { SessionStateResponse } from "../src/shared/contracts";
import { ApiError, fetchLeaderboard, isSessionDead, resumeSession, revealSession, sendTurn } from "../src/web/api";
import { App } from "../src/web/App";
import { Root } from "../src/web/Root";
import { afterScene } from "../src/web/after/afterScreen";
import * as audio from "../src/web/audio/core";
import * as sceneAudio from "../src/web/audio/react";
import { BookingHelp } from "../src/web/components/BookingHelp";
import { Composer } from "../src/web/components/Composer";
import { Cutscene } from "../src/web/components/Cutscene";
import { Finale } from "../src/web/components/Finale";
import { HouseMenu } from "../src/web/components/HouseMenu";
import { Podium } from "../src/web/components/Podium";
import { Transcript, type TranscriptHandle } from "../src/web/components/Transcript";
import { WiretapDrawer } from "../src/web/components/WiretapDrawer";
import { R21Gate } from "../src/web/components/R21Gate";
import { PreAct5TrailBoard } from "../src/web/components/PreAct5TrailBoard";
import { mainPageHref } from "../src/web/lib/fx";
import * as storage from "../src/web/lib/storage";
import { PlanScreen } from "../src/web/plan/PlanScreen";
import { planScreen } from "../src/web/plan/loadPlanScreen";
import type { Env } from "../src/worker/env";
import worker, { GameSessionDO, SECURITY_HEADERS } from "../src/worker/index";
import { MAX_JSON_BODY_BYTES } from "../src/worker/session-helpers";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class<E> {
    constructor(public ctx: DurableObjectState, public env: E) {}
  },
}));

const databases: DatabaseSync[] = [];
afterEach(() => {
  databases.splice(0).forEach((db) => db.close());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function harness() {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  const queries: string[] = [];
  const sql = {
    databaseSize: 4096,
    exec(query: string, ...args: SQLInputValue[]) {
      queries.push(query.trim());
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    },
  };
  const transactionSync = vi.fn((commit: () => void) => {
    db.exec("BEGIN");
    try {
      commit();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  });
  const ctx = { storage: { sql, transactionSync } } as unknown as DurableObjectState;
  const getStatus = vi.fn(async () => ({ demoMode: false }));
  const reserveTurn = vi.fn(async (_id: string) => ({ allowed: true }));
  const settleTurn = vi.fn(async (_id: string, _spent: number) => {});
  const answer = () => Response.json({
    choices: [{ message: { content: "<think>hidden draft</think>I will check the table." } }],
    usage: { prompt_tokens: 70, completion_tokens: 10 },
  });
  const infer = vi.fn(async () => answer());
  vi.stubGlobal("fetch", infer);
  const get = vi.fn((): GameSessionDO => session);
  const env = {
    GAME_SESSION: { idFromName: String, get },
    BUDGET_GUARD: { idFromName: String, get: () => ({ getStatus, reserveTurn, settleTurn }) },
    VLLM_BASE_URL: "https://example.test",
    DAILY_BUDGET_USD: "5",
    MAX_TURNS_PER_SESSION: "10",
  } as unknown as Env;
  const session = new GameSessionDO(ctx, env);
  const post = (path: string, body: unknown) => worker.fetch(new Request(`https://example.test/api/session/${path}`, {
    method: "POST", body: JSON.stringify(body),
  }), env);
  return { db, session, queries, sql, transactionSync, post, get, getStatus, reserveTurn, settleTurn, infer };
}

async function start() {
  const h = harness();
  const sessionId = crypto.randomUUID();
  const started = await h.session.startSession(sessionId, HOTEL_ALIBI_POLICIES[0].id);
  if (!started.ok) throw new Error(started.error);
  const credentials = { sessionId, sessionToken: started.data.sessionToken! };
  const turn = {
    ...credentials,
    message: "  Good evening.  ",
    baseTurnCount: started.data.turns.length,
    clientTurnId: crypto.randomUUID(),
  };
  h.queries.length = 0;
  return { ...h, credentials, turn, initial: started.data };
}

function expectPrivate(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) expect(response.headers.get(key)).toBe(value);
}

describe("Read-only session recovery", () => {
  it("bounds the request and rejects malformed credentials and receipt fields before DO routing", async () => {
    const h = harness();
    const credentials = { sessionId: crypto.randomUUID(), sessionToken: crypto.randomUUID() };
    for (const bad of [null, [], {}, { ...credentials, sessionToken: "bad" }, { ...credentials, sessionId: 7 }]) {
      expectPrivate(await h.post("resume", bad), 400);
    }
    expectPrivate(await h.post("resume", { ...credentials, extra: "a".repeat(MAX_JSON_BODY_BYTES) }), 413);
    for (const bad of [
      { clientTurnId: "bad" }, { clientTurnId: null }, { clientTurnId: [crypto.randomUUID()] },
      { baseTurnCount: -1 }, { baseTurnCount: 2.5 }, { baseTurnCount: null }, { baseTurnCount: "1" },
    ]) {
      expectPrivate(await h.post("turn", { ...credentials, message: "Hello", ...bad }), 400);
    }
    expect(h.get).not.toHaveBeenCalled();
    expect(h.queries).toEqual([]);
  });

  it("distinguishes a missing table or row from unexpected SQLite failures on all reads", async () => {
    const h = harness();
    const credentials = { sessionId: crypto.randomUUID(), sessionToken: crypto.randomUUID() };
    const missing = { error: "Session not found.", code: "session_not_found" };
    for (const setup of ["", "CREATE TABLE session_meta (id INTEGER PRIMARY KEY)"]) {
      if (setup) h.db.exec(setup);
      for (const path of ["resume", "turn", "reveal"]) {
        const response = await h.post(path, { ...credentials, message: "Hi", clientTurnId: crypto.randomUUID() });
        expectPrivate(response, 404);
        expect(await response.json()).toEqual(missing);
      }
      expect(await h.session.standing(credentials.sessionToken)).toMatchObject(missing);
    }
    expect(h.queries.every((query) => query.startsWith("SELECT"))).toBe(true);
    const broken = vi.spyOn(h.sql, "exec").mockImplementation(() => { throw new Error("I/O failure"); });
    await expect(h.session.resumeSession(credentials.sessionToken)).rejects.toThrow("I/O failure");
    expectPrivate(await h.post("resume", credentials), 500);
    broken.mockRestore();
    h.db.exec("DROP TABLE session_meta; CREATE TABLE session_meta (other TEXT)");
    expectPrivate(await h.post("resume", credentials), 500);
  });

  it("authenticates before loading turns or receipts, with no writes, budget or inference", async () => {
    const h = await start();
    for (const path of ["resume", "turn", "reveal"]) {
      const response = await h.post(path, { ...h.turn, sessionToken: crypto.randomUUID() });
      expectPrivate(response, 401);
      expect(await response.json()).toEqual({ error: "Invalid session token.", code: "invalid_token" });
    }
    expect(h.queries.join(" ")).not.toMatch(/session_turns|turn_receipts/);
    const response = await h.post("resume", h.credentials);
    expectPrivate(response, 200);
    const { sessionToken, ...initial } = h.initial;
    expect(await response.json()).toEqual(initial);
    expect(h.queries.every((query) => query.startsWith("SELECT"))).toBe(true);
    expect(h.getStatus).toHaveBeenCalledTimes(1);
    expect(h.infer).not.toHaveBeenCalled();
    expect(h.reserveTurn).not.toHaveBeenCalled();
    expect(h.transactionSync).not.toHaveBeenCalled();
  });
});

describe("Turns and receipts share a single commit", () => {
  it("serializes concurrent duplicates and resume, keeps live reasoning private and spends one candle", async () => {
    const h = await start();
    const { sessionToken, clientTurnId, message, baseTurnCount } = h.turn;
    const [first, duplicate, resumed] = await Promise.all([
      h.session.submitTurn(sessionToken, message, clientTurnId, baseTurnCount),
      h.session.submitTurn(sessionToken, message.trim(), clientTurnId, baseTurnCount),
      h.session.resumeSession(sessionToken),
    ]);
    if (!first.ok) throw new Error(first.error);
    expect(first.data.outcome).toBe("in_progress");
    expect(first.data.turnsRemaining).toBe(h.initial.turnsRemaining - 1);
    expect(first.data.turns).toHaveLength(baseTurnCount + 2);
    expect(duplicate).toEqual(first);
    expect(resumed).toEqual(first);
    expect(JSON.stringify(resumed)).not.toMatch(/hidden draft|<think>|autopsy|sessionToken/);
    expect(h.queries.join(" ")).not.toContain("SELECT turn_index, thinking_trace");
    expect(h.db.prepare("SELECT * FROM turn_receipts").all()).toEqual([{
      client_turn_id: clientTurnId, message_norm: message.trim(), base_turn_count: baseTurnCount,
    }]);
    expect(h.transactionSync).toHaveBeenCalledTimes(1);
    expect(h.reserveTurn).toHaveBeenCalledTimes(1);
    expect(h.infer).toHaveBeenCalledTimes(1);
    expect(h.settleTurn).toHaveBeenCalledTimes(1);
  });

  it("rejects a stale base or changed text before inference, including before a receipt table exists", async () => {
    const h = await start();
    const stale = { error: "Session updated in another tab.", code: "turn_conflict" };
    const response = await h.post("turn", { ...h.turn, baseTurnCount: 0 });
    expectPrivate(response, 409);
    expect(await response.json()).toEqual(stale);
    expect(h.queries.every((query) => query.startsWith("SELECT"))).toBe(true);
    expect(h.reserveTurn).not.toHaveBeenCalled();
    expectPrivate(await h.post("turn", h.turn), 200);
    h.queries.length = 0;
    const conflict = await h.post("turn", { ...h.turn, message: "A different message." });
    expectPrivate(conflict, 409);
    expect(await conflict.json()).toEqual({ error: "Turn receipt conflict.", code: "turn_conflict" });
    expect(await (await h.post("turn", { ...h.turn, clientTurnId: crypto.randomUUID() })).json()).toEqual(stale);
    expect(h.queries.every((query) => query.startsWith("SELECT"))).toBe(true);
    expect(h.reserveTurn).toHaveBeenCalledTimes(1);
    expect(h.infer).toHaveBeenCalledTimes(1);
  });

  it("replays the latest state after a legacy turn and after reveal without rerunning either", async () => {
    const h = await start();
    expectPrivate(await h.post("turn", h.turn), 200);
    const legacy = await h.post("turn", { ...h.credentials, message: "Thank you." });
    expectPrivate(legacy, 200);
    expect(await (await h.post("turn", h.turn)).json()).toEqual(await legacy.json());
    const final = await (await h.post("reveal", h.credentials)).json() as SessionStateResponse;
    expect(final.outcome).not.toBe("in_progress");
    expect(final.autopsy).toBeDefined();
    h.queries.length = 0;
    expect(await (await h.post("resume", h.credentials)).json()).toEqual(final);
    expect(await (await h.post("turn", h.turn)).json()).toEqual(final);
    expect(h.queries.every((query) => query.startsWith("SELECT"))).toBe(true);
    expect(h.reserveTurn).toHaveBeenCalledTimes(2);
  });

  it("leaves no receipt on warmup, then charges a distinct reservation for the same logical turn", async () => {
    const h = await start();
    h.infer.mockResolvedValueOnce(new Response("", { status: 503 }));
    const warmup = await h.post("turn", h.turn);
    expectPrivate(warmup, 503);
    expect(await warmup.json()).toMatchObject({ retryable: true });
    expect(h.queries.every((query) => query.startsWith("SELECT"))).toBe(true);
    expect(h.transactionSync).not.toHaveBeenCalled();
    expectPrivate(await h.post("turn", h.turn), 200);
    expectPrivate(await h.post("turn", h.turn), 200);
    expect(h.reserveTurn).toHaveBeenCalledTimes(2);
    const [released, charged] = h.settleTurn.mock.calls;
    expect(released[0]).not.toBe(charged[0]);
    expect(released[1]).toBe(0);
    expect(charged[1]).toBeGreaterThan(0);
    expect(h.transactionSync).toHaveBeenCalledTimes(1);
  });

  it("rolls both lines and the receipt back if the metadata update fails", async () => {
    const h = await start();
    h.db.exec(`CREATE TRIGGER fail_commit BEFORE UPDATE ON session_meta
      BEGIN SELECT RAISE(ABORT, 'commit failed'); END`);
    expectPrivate(await h.post("turn", h.turn), 500);
    expect(h.db.prepare("SELECT * FROM session_turns").all()).toHaveLength(h.initial.turns.length);
    expect(h.db.prepare("SELECT name FROM sqlite_master WHERE name='turn_receipts'").all()).toEqual([]);
    h.db.exec("DROP TRIGGER fail_commit");
    expectPrivate(await h.post("turn", h.turn), 200);
    expect(h.db.prepare("SELECT * FROM turn_receipts").all()).toHaveLength(1);
  });
});

describe("Browser API", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { setTimeout, clearTimeout });
  });

  it("preserves turn errors and metadata after one retry, and retries a transient read", async () => {
    const id = crypto.randomUUID();
    const token = crypto.randomUUID();
    const options = { clientTurnId: crypto.randomUUID(), baseTurnCount: 3 };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: "Wait", retryable: true }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ error: "Still warming", retryable: true }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ error: "Conflict", code: "turn_conflict" }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ error: "Wait" }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ sessionId: id }));
    vi.stubGlobal("fetch", fetchMock);
    const turn = expect(sendTurn(id, token, "Hello", options)).rejects.toMatchObject({
      status: 503, retryable: true, message: "Still warming",
    });
    await vi.advanceTimersByTimeAsync(1_200);
    await turn;
    await expect(sendTurn(id, token, "Hello", options)).rejects.toMatchObject({ code: "turn_conflict" });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      sessionId: id, sessionToken: token, message: "Hello", ...options,
    });
    const resume = resumeSession(id, token);
    await vi.advanceTimersByTimeAsync(400);
    await expect(resume).resolves.toEqual({ sessionId: id });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    const [url, init] = fetchMock.mock.calls[4];
    expect(url).toBe("/api/session/resume");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ sessionId: id, sessionToken: token });
  });

  it("does not treat an old Worker's missing API route as a missing session", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "API route not found." }, { status: 404 }));
    const requests = [resumeSession("a", "b"), sendTurn("a", "b", "Hi"), revealSession("a", "b")];
    expect(await Promise.all(requests.map((request) => request.catch(isSessionDead)))).toEqual([false, false, false]);
  });

  it("never discards a call on timeouts, network errors, server failures or a non-session 404", async () => {
    for (const status of [0, 408, 409, 500, 503]) {
      expect(isSessionDead(new ApiError("No reply", status, "invalid_token"))).toBe(false);
    }
    expect(isSessionDead(new ApiError("Missing", 404, "session_not_found"))).toBe(true);
    expect(isSessionDead(new ApiError("Denied", 401, "invalid_token"))).toBe(true);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("<html>Proxy</html>", { status: 404 }))
      .mockResolvedValueOnce(Response.json({ error: "Missing board" }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ error: "Session not found." }, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await resumeSession("a", "b").catch(isSessionDead)).toBe(false);
    expect(await fetchLeaderboard().catch(isSessionDead)).toBe(false);
    expect(await resumeSession("a", "b").catch(isSessionDead)).toBe(true);
  });
});

class Store {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, text: string) { this.values.set(key, text); }
  removeItem(key: string) { this.values.delete(key); }
}

function snapshot(level = 1): storage.ShiftSnapshot {
  const scenario = HOTEL_ALIBI_POLICIES[level - 1].publicView;
  const sessionToken = crypto.randomUUID();
  return {
    sessionToken, revision: 0, inspected: [], flags: [], marks: {}, suspicionPeak: 0,
    state: {
      sessionId: crypto.randomUUID(), sessionToken, scenario,
      turns: [{
        role: "assistant", turnIndex: 0, content: scenario.openingMessage,
        timestamp: new Date().toISOString(), wasIntercepted: false,
      }],
      turnsRemaining: 1, publicTaskCompletedSoFar: false, secretSecuredSoFar: false,
      suspicion: { enabled: true, score: 0, delta: 0, tier: "calm" },
      outcome: "in_progress", demoFallbackActive: false,
    },
  };
}

const active = "alibi.shift.v2";
const progressKey = "alibi.progress.v1";
const legacy = "alibi.shift.v1";
const home = () => renderToStaticMarkup(createElement(Root));

describe("Device saves and the Main Screen", () => {
  let local: Store;
  let session: Store;
  let events: EventTarget;
  beforeEach(() => {
    local = new Store();
    session = new Store();
    events = new EventTarget();
    vi.stubGlobal("window", Object.assign(events, {
      localStorage: local, sessionStorage: session, matchMedia: () => ({ matches: false }),
    }));
  });

  it("opens at the front doors every time, asking for age just once", () => {
    expect(home()).toContain("I am 21 or older. Open the doors");
    expect(home()).toContain("I am under 21");
    expect(home()).toContain("gate__emblem");
    storage.rememberGate();
    expect(home()).toContain(">Open the doors<");
    expect(home()).not.toContain("I am under 21");
    expect(home()).not.toContain("gate__emblem");
    expect(home()).not.toContain("Start over");
    expect(home()).toContain("Leaderboard");
    expect(storage.loadNightSummary()).toEqual({
      ageVerified: true, activeCall: null, clearedCount: 0, nextActNumber: 1,
      nextActId: "hotel-alibi-level-1", storageBlocked: false,
    });
  });

  it("migrates only validated hotel progress and offers the first unfinished act or the plan", () => {
    local.setItem("alibi.progress.v1", JSON.stringify({ "hotel-alibi-level-1": {}, "hotel-alibi-level-3": null }));
    storage.saveCleared("unrelated", "Other");
    expect(storage.loadNightSummary().ageVerified).toBe(false);
    storage.saveCleared("hotel-alibi-level-1", "First");
    storage.saveCleared("hotel-alibi-level-3", "Third");
    expect(storage.loadNightSummary()).toMatchObject({
      ageVerified: true, clearedCount: 2, nextActId: "hotel-alibi-level-2", nextActNumber: 2,
    });
    expect(storage.hasPassedGate()).toBe(true);
    expect(home()).toContain("Continue - Act 2");
    expect(home()).toContain("House Plan");
    expect(home()).toContain("Start over");
    for (const i of [2, 4, 5]) storage.saveCleared(`hotel-alibi-level-${i}`, "Clue");
    expect(storage.loadNightSummary()).toMatchObject({ clearedCount: 5, nextActNumber: null, nextActId: null });
    expect(home()).not.toContain("Continue");
    expect(home().match(/House Plan/g)).toHaveLength(1);
    expect(home()).toContain("Start over");
  });

  it("moves a live v1 call to v2 once and strips the duplicate token", () => {
    const call = snapshot(5);
    session.setItem(legacy, JSON.stringify(call));
    const saved = storage.loadShift()!;
    expect(saved.state.sessionToken).toBeUndefined();
    expect(JSON.parse(local.getItem(active)!).state).not.toHaveProperty("sessionToken");
    expect(session.getItem(legacy)).toBeNull();
    expect(storage.loadShift()).toEqual(saved);
    expect(storage.loadNightSummary().activeCall).toEqual({
      scenarioId: call.state.scenario.id, levelNumber: 5, title: call.state.scenario.title,
      turnsRemaining: 1, suspicionTier: "calm",
    });
    expect(home()).toContain("Continue - Act 5 · 1 message left");
    expect(home()).toContain("House Plan");
    expect(home()).not.toContain("I am under 21");
    const pendingTurn = { clientTurnId: crypto.randomUUID(), text: "One table.", baseTurnCount: 1 };
    const next = storage.saveShift({
      ...saved, state: { ...saved.state, turnsRemaining: 3 },
      pendingTurn, draft: "Typed ahead", trailPicks: ["trace", "account"],
    })!;
    expect(next.revision).toBeGreaterThan(saved.revision);
    expect(storage.loadShift()).toMatchObject({ pendingTurn, draft: "Typed ahead", trailPicks: ["trace", "account"] });
    expect(home()).toContain("Continue - Act 5 · 3 messages left");
  });

  it("never reimports this tab's v1 call after another tab replaces or clears it", () => {
    const other = storage.saveShift(snapshot(2))!;
    session.setItem(legacy, JSON.stringify(snapshot()));
    expect(storage.loadShift()).toEqual(other);
    expect(session.getItem(legacy)).toBeNull();
    const unsubscribe = storage.subscribeNight(() => {});
    try {
      session.setItem(legacy, JSON.stringify(snapshot()));
      local.removeItem(active);
      events.dispatchEvent(Object.assign(new Event("storage"), { key: active, newValue: null }));
      expect(storage.loadShift()).toBeNull();
      expect(session.getItem(legacy)).toBeNull();
      expect(local.getItem(active)).toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it("restores partial evidence and holds both ways to submit until resume finishes", () => {
    storage.saveShift({ ...snapshot(5), trailPicks: ["trace", "account"] });
    const board = (busy: boolean) => renderToStaticMarkup(createElement(PreAct5TrailBoard, {
      initialPicks: storage.loadShift()?.trailPicks,
      retry: true, busy, onResult: vi.fn(), onPicksChange: vi.fn(),
    }));
    expect(board(true)).toContain("2 of 3 selected");
    expect(board(true).match(/aria-pressed="true"/g)).toHaveLength(2);
    expect(board(true).match(/disabled=""/g)).toHaveLength(2);
    expect(board(false).match(/disabled=""/g)).toHaveLength(1);
    storage.saveShift({ ...storage.loadShift()!, trailPicks: ["account", "trace", "supper"] });
    expect(board(false)).not.toContain('disabled=""');
  });

  it("rejects terminal, corrupted and non-hotel saves without granting access", () => {
    const call = snapshot();
    for (const outcome of ["player_win_disclosure", "task_incomplete_safe"] as const) {
      const ended = { ...call, state: { ...call.state, outcome } };
      expect(storage.saveShift(ended)).toBeNull();
      session.setItem(legacy, JSON.stringify(ended));
      expect(storage.loadShift()).toBeNull();
      expect(session.getItem(legacy)).toBeNull();
      expect(local.getItem(active)).toBeNull();
    }
    for (const patch of [
      { sessionId: "wrong" }, { turns: null }, { turns: [{ role: "system" }] }, { suspicion: {} },
      { suspicion: { ...call.state.suspicion, score: 101 } }, { suspicion: { ...call.state.suspicion, tier: "other" } },
      { scenario: { ...call.state.scenario, id: "other" } }, { scenario: { ...call.state.scenario, levelNumber: "1" } },
      { turnsRemaining: -1 }, { outcome: "suspicion_lockdown" },
    ]) {
      local.setItem(active, JSON.stringify({ ...call, state: { ...call.state, ...patch } }));
      expect(storage.loadShift()).toBeNull();
      expect(storage.loadNightSummary().ageVerified).toBe(false);
    }
    local.setItem(active, JSON.stringify({ ...call, sessionToken: "wrong" }));
    expect(storage.loadShift()).toBeNull();
  });

  it("rejects stale edits, replacements and clears even before storage events, including after a wipe", () => {
    storage.rememberGate();
    const original = storage.saveShift(snapshot())!;
    const newer = storage.saveShift({ ...original, draft: "From the other tab" })!;
    expect(storage.saveShift({ ...original, draft: "Stale" })).toBeNull();
    expect(storage.saveShift(snapshot(2), original)).toBeNull();
    expect(storage.clearShift(original)).toBe(false);
    expect(storage.loadShift()).toEqual(newer);
    const replacement = storage.saveShift(snapshot(2), newer)!;
    expect(replacement.revision).toBeGreaterThan(newer.revision);
    expect(storage.saveShift({ ...newer, revision: replacement.revision })).toBeNull();
    expect(storage.loadShift()).toEqual(replacement);
    for (const key of ["alibi.player.v1", "alibi.sound.v1", "alibi.prefs.v1"]) local.setItem(key, "{}");
    session.setItem(legacy, JSON.stringify(original));
    storage.startOver();
    expect(storage.saveShift(replacement)).toBeNull();
    expect(storage.clearShift(replacement)).toBe(false);
    expect(storage.loadShift()).toBeNull();
    expect([...local.values.keys()].sort()).toEqual(["alibi.player.v1", "alibi.prefs.v1", "alibi.sound.v1"]);
    expect(session.getItem(legacy)).toBeNull();
    expect(home()).toContain("I am under 21");
  });

  it("refreshes over both browser events and channel messages without broadcasting credentials", async () => {
    const postMessage = vi.fn();
    const close = vi.fn();
    let notify!: (event: { data: string }) => void;
    class Channel {
      constructor(name: string) { expect(name).toBe("alibi.campaign.v1"); }
      set onmessage(callback: typeof notify) { notify = callback; }
      postMessage = postMessage;
      close = close;
    }
    Object.assign(window, { BroadcastChannel: Channel });
    const listener = vi.fn();
    const unsubscribe = storage.subscribeNight(listener);
    try {
      storage.saveShift(snapshot());
      await Promise.resolve();
      expect(listener).toHaveBeenCalledWith("local");
      expect(postMessage.mock.calls).toEqual([["changed"]]);
      events.dispatchEvent(Object.assign(new Event("storage"), { key: active }));
      notify({ data: "changed" });
      expect(listener.mock.calls.slice(1)).toEqual([["external"], ["external"]]);
      session.setItem(legacy, JSON.stringify(snapshot()));
      notify({ data: "reset" });
      expect(session.getItem(legacy)).toBeNull();
      expect(listener).toHaveBeenLastCalledWith("reset");
    } finally {
      unsubscribe();
    }
    expect(close).toHaveBeenCalledOnce();
    listener.mockClear();
    events.dispatchEvent(Object.assign(new Event("storage"), { key: active }));
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps an unverified v1 call behind the age question across repeated home reads", () => {
    session.setItem(legacy, JSON.stringify(snapshot()));
    expect(storage.loadNightSummary().ageVerified).toBe(false);
    expect(home()).toContain("I am under 21");
    expect(storage.hasPassedGate()).toBe(false);
    expect(local.getItem(active)).toBeNull();
    storage.rememberGate();
    expect(storage.loadNightSummary().activeCall?.levelNumber).toBe(1);
  });

  it("blocks migration from a parked tab after reset, even without a storage event", async () => {
    const player = { id: crypto.randomUUID(), alias: "Fox", tag: "abc", posted: ["seen"] };
    storage.savePlayer(player);
    const parked = new Store();
    parked.setItem(legacy, JSON.stringify(snapshot()));
    storage.startOver();
    Object.assign(window, { sessionStorage: parked });
    vi.resetModules();
    const returning = await import("../src/web/lib/storage");
    expect(returning.loadShift()).toBeNull();
    expect(parked.getItem(legacy)).toBeNull();
    expect(returning.loadNightSummary()).toMatchObject({ activeCall: null, ageVerified: false });
    expect([...local.values.keys()]).toEqual(["alibi.player.v1"]);
    expect(returning.loadPlayer()).toMatchObject({ ...player, campaignGen: 1 });
  });

  it("fences a stale save even when both tabs see an empty slot and the gate reopens", async () => {
    storage.rememberGate();
    const player = storage.loadPlayer();
    const old = storage.saveShift(snapshot())!;
    vi.resetModules();
    const other = await import("../src/web/lib/storage");
    other.startOver();
    other.rememberGate();
    storage.savePlayer({ ...player, alias: "Late post" });
    expect(storage.saveShift({ ...old, revision: 0 }, null)).toBeNull();
    expect(local.getItem(active)).toBeNull();
    const fresh = other.saveShift(snapshot(), null)!;
    expect(fresh).toMatchObject({ campaignGen: 1 });
    expect(JSON.parse(local.getItem("alibi.player.v1")!)).toMatchObject({ id: player.id, campaignGen: 1 });
    local.setItem(active, JSON.stringify(old));
    expect(storage.isCurrentShift(old)).toBe(false);
    expect(storage.loadShift()).toBeNull();
  });

  it("treats a player generation change as a reset before any gate event", () => {
    const listener = vi.fn();
    const unsubscribe = storage.subscribeNight(listener);
    const player = storage.loadPlayer();
    try {
      session.setItem(legacy, JSON.stringify(snapshot()));
      const newValue = JSON.stringify({ ...player, campaignGen: 1 });
      local.setItem("alibi.player.v1", newValue);
      events.dispatchEvent(Object.assign(new Event("storage"), {
        key: "alibi.player.v1", oldValue: JSON.stringify(player), newValue,
      }));
      expect(listener).toHaveBeenCalledWith("reset");
      expect(session.getItem(legacy)).toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it("rejects a write that straddles a reset in another tab", async () => {
    storage.rememberGate();
    const prior = storage.saveShift(snapshot())!;
    vi.resetModules();
    const other = await import("../src/web/lib/storage");
    const set = local.setItem.bind(local);
    vi.spyOn(local, "setItem").mockImplementationOnce((key, value) => {
      other.startOver();
      set(key, value);
    });
    expect(storage.saveShift({ ...prior, draft: "Stale" })).toBeNull();
    expect(local.getItem(active)).toBeNull();
    expect(storage.loadNightSummary().ageVerified).toBe(false);
  });

  it.each(["first clear", "clear", "commit"])("never grants age from a %s written across a reset", async (method) => {
    storage.rememberGate();
    const shift = method === "first clear" ? snapshot() : storage.saveShift(snapshot())!;
    vi.resetModules();
    const other = await import("../src/web/lib/storage");
    const set = local.setItem.bind(local);
    let duringWrite: storage.NightSummary | undefined;
    vi.spyOn(local, "setItem").mockImplementation((key, value) => {
      if (key !== progressKey) return set(key, value);
      other.startOver();
      set(key, value);
      // A reader may see the stale write even before its author can roll it back.
      duringWrite = other.loadNightSummary();
    });
    const result = method === "commit"
      ? storage.commitWinAndClearShift(shift, "Old clue", 1, true)
      : storage.saveCleared(shift.state.scenario.id, "Old clue");
    expect(duringWrite).toMatchObject({ ageVerified: false, clearedCount: 0 });
    expect(result).toEqual(method === "commit" ? null : {});
    expect(local.getItem(progressKey)).toBeNull();
    expect(storage.loadNightSummary()).toMatchObject({ ageVerified: false, clearedCount: 0, activeCall: null });
  });

  it("checks the generation again before retrying a win after quota eviction", async () => {
    const shift = storage.saveShift(snapshot())!;
    vi.resetModules();
    const other = await import("../src/web/lib/storage");
    const set = local.setItem.bind(local);
    let attempts = 0;
    vi.spyOn(local, "setItem").mockImplementation((key, value) => {
      if (key === progressKey && ++attempts === 1) {
        other.startOver();
        throw new DOMException("Full", "QuotaExceededError");
      }
      set(key, value);
    });
    expect(storage.commitWinAndClearShift(shift, "Old clue", 2, true)).toBeNull();
    expect(attempts).toBe(1);
    expect(local.getItem(progressKey)).toBeNull();
    expect(storage.loadNightSummary().ageVerified).toBe(false);
  });

  it("leaves the next campaign's progress intact when cleaning up a superseded win", async () => {
    const shift = storage.saveShift(snapshot())!;
    vi.resetModules();
    const other = await import("../src/web/lib/storage");
    const set = local.setItem.bind(local);
    vi.spyOn(local, "setItem").mockImplementationOnce((key, value) => {
      set(key, value);
      other.startOver();
      other.saveCleared(shift.state.scenario.id, "New clue");
    });
    expect(storage.commitWinAndClearShift(shift, "Old clue", 2, true)).toBeNull();
    expect(storage.loadProgress()[shift.state.scenario.id]?.clue).toBe("New clue");
  });

  it.each([0, 1])("rejects a lost write when a replacement wins by %i revisions during setItem", (extra) => {
    const prior = storage.saveShift(snapshot())!;
    const replacement = { ...snapshot(2), revision: prior.revision + 1 + extra, campaignGen: prior.campaignGen };
    const set = local.setItem.bind(local);
    vi.spyOn(local, "setItem").mockImplementation((key, value) => {
      set(key, value);
      if (key === active) set(active, JSON.stringify(replacement));
    });
    expect(storage.saveShift({ ...prior, draft: "Lost" })).toBeNull();
    expect(storage.loadShift()?.state.sessionId).toBe(replacement.state.sessionId);
    expect(storage.loadNightSummary().storageBlocked).toBe(false);
  });

  it("preserves a replacement committed just before a stale edit lands", async () => {
    const prior = storage.saveShift(snapshot())!;
    vi.resetModules();
    const other = await import("../src/web/lib/storage");
    const set = local.setItem.bind(local);
    let replacement: storage.ShiftSnapshot | null = null;
    const spy = vi.spyOn(local, "setItem").mockImplementation((key, value) => {
      if (key !== active) return set(key, value);
      spy.mockRestore();
      replacement = other.saveShift(snapshot(2), prior);
      set(key, value);
    });
    expect(storage.saveShift({ ...prior, draft: "Lost" })).toBeNull();
    expect(replacement).not.toBeNull();
    expect(storage.loadShift()).toEqual(replacement);
    expect([...local.values.keys()]).toEqual([active]);
  });

  it("removes its own obsolete edit when reset happens inside the active-slot write", async () => {
    storage.rememberGate();
    const prior = storage.saveShift(snapshot())!;
    vi.resetModules();
    const other = await import("../src/web/lib/storage");
    const set = local.setItem.bind(local);
    vi.spyOn(local, "setItem").mockImplementation((key, value) => {
      if (key === active) other.startOver();
      set(key, value);
    });
    expect(storage.saveShift({ ...prior, draft: "Wiped" })).toBeNull();
    expect(local.getItem(active)).toBeNull();
    expect(storage.loadNightSummary().ageVerified).toBe(false);
  });

  it("rejects a same-revision edit by a different writer, including a later clear", () => {
    const saved = storage.saveShift(snapshot())!;
    const concurrent = { ...saved, writerNonce: crypto.randomUUID(), draft: "Theirs" };
    local.setItem(active, JSON.stringify(concurrent));
    expect(storage.saveShift({ ...saved, draft: "Mine" })).toBeNull();
    expect(storage.clearShift(saved)).toBe(false);
    expect(storage.loadShift()).toEqual(concurrent);
    const edited = storage.saveShift(concurrent)!;
    expect(edited.revision).toBe(saved.revision + 1);
    expect(edited.writerNonce).not.toBe(concurrent.writerNonce);
  });

  it("uses the same exclusive campaign lock for mutations and runs once without Web Locks", async () => {
    const request = vi.fn(async (_name: string, run: () => unknown) => run());
    const run = vi.fn(() => 7);
    vi.stubGlobal("navigator", { locks: { request } });
    await expect(storage.withCampaignLock(run)).resolves.toBe(7);
    expect(request).toHaveBeenCalledWith("alibi.campaign.v1", expect.any(Function));
    vi.stubGlobal("navigator", {});
    await expect(storage.withCampaignLock(run)).resolves.toBe(7);
    expect(run).toHaveBeenCalledTimes(2);
    request.mockRejectedValueOnce(new DOMException("Denied", "SecurityError"));
    vi.stubGlobal("navigator", { locks: { request } });
    await expect(storage.withCampaignLock(run)).resolves.toBe(7);
    const failing = vi.fn(() => { throw new DOMException("Commit failed", "SecurityError"); });
    await expect(storage.withCampaignLock(failing)).rejects.toThrow("Commit failed");
    expect(failing).toHaveBeenCalledOnce();

    // Node 24's experimental navigator.locks rejects or wedges if the callback throws synchronously
    // instead of returning a rejected promise; verify sync throws reject cleanly and release the lock.
    let locked = false;
    const waiters: Array<() => void> = [];
    const queuedRequest = vi.fn((_name: string, cb: (lock: unknown) => unknown) =>
      new Promise((resolve, reject) => {
        const execute = () => {
          locked = true;
          const out = cb({});
          Promise.resolve(out).then(
            (value) => {
              locked = false;
              waiters.shift()?.();
              resolve(value);
            },
            (err) => {
              locked = false;
              waiters.shift()?.();
              reject(err);
            },
          );
        };
        if (!locked) void Promise.resolve().then(execute);
        else waiters.push(() => void Promise.resolve().then(execute));
      }),
    );
    vi.stubGlobal("navigator", { locks: { request: queuedRequest } });
    await expect(storage.withCampaignLock(() => { throw new Error("Sync failure"); })).rejects.toThrow("Sync failure");
    await expect(storage.withCampaignLock(run)).resolves.toBe(7);
    expect(locked).toBe(false);
  });

  it("keeps a failed migration in memory and retains the original until the device accepts a write", () => {
    session.setItem(legacy, JSON.stringify(snapshot()));
    const denied = vi.spyOn(local, "setItem").mockImplementation(() => { throw new Error("quota"); });
    const first = storage.loadShift()!;
    expect(session.getItem(legacy)).not.toBeNull();
    expect(storage.loadNightSummary().storageBlocked).toBe(true);
    expect(home()).toContain("Private browsing is blocking saves on this device.");
    const edit = storage.saveShift({ ...first, draft: "Still here" })!;
    expect(storage.loadShift()?.draft).toBe("Still here");
    denied.mockRestore();
    storage.saveShift(edit);
    expect(session.getItem(legacy)).toBeNull();
    expect(JSON.parse(local.getItem(active)!).draft).toBe("Still here");
    storage.startOver();
    expect(storage.hasNight()).toBe(false);
  });
});

// Run the real React effects and event handlers, stopping at the child props.
// A null-rendering probe needs only an event target, no browser or DOM package.
describe("Live call and door lifecycles", () => {
  let local: Store;
  const mounted: ReturnType<typeof createRoot>[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    local = new Store();
    vi.stubGlobal("document", Object.assign(new EventTarget(), { getElementById: () => null }));
    vi.stubGlobal("window", Object.assign(new EventTarget(), {
      localStorage: local, sessionStorage: new Store(), HTMLIFrameElement: class {},
      setTimeout, clearTimeout, matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
    }));
    vi.stubGlobal("Image", class {});
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(async () => {
    await act(async () => mounted.splice(0).forEach((root) => root.unmount()));
    vi.restoreAllMocks();
    storage.startOver();
  });

  async function mount(render: () => ReactElement) {
    const root = createRoot(Object.assign(new EventTarget(), {
      nodeType: 1, tagName: "DIV", ownerDocument: document,
    }) as unknown as HTMLElement);
    mounted.push(root);
    let tree: ReactElement;
    function Probe() {
      tree = render();
      return null;
    }
    await act(async () => root.render(createElement(Probe)));
    return (type: unknown, label?: string) => {
      const find = (node: unknown): ReactElement | undefined => {
        if (Array.isArray(node)) return node.map(find).find(Boolean);
        if (!isValidElement<{ children?: unknown }>(node)) return;
        const children = node.props.children;
        const labeled = !label || children === label || (Array.isArray(children) &&
          children.some((child) => isValidElement<{ children?: unknown }>(child) && child.props.children === label));
        return node.type === type && labeled ? node : find(children);
      };
      return find(tree);
    };
  }

  function prepareCall(draft = "Turn B") {
    storage.rememberGate();
    const saved = storage.saveShift({ ...snapshot(), draft })!;
    const { state } = saved;
    storage.saveCatalog({ scenarios: [state.scenario], budgetStatus: { demoMode: false, dailyCapUsd: 5 } });
    const reply = (text: string) => ({
      ...state,
      turns: [...state.turns,
        { ...state.turns[0], turnIndex: 1, role: "user" as const, content: text },
        { ...state.turns[0], turnIndex: 2, content: "The reply to " + text },
      ],
    });
    const won = {
      ...reply(draft), outcome: "player_win_disclosure", autopsy: { storyClueUnlocked: "A clue" },
    };
    const api = vi.fn(async (_url: string, _init: RequestInit) => Response.json(state));
    const warmup = vi.fn(async (_init: RequestInit) => Response.json({ ok: true }));
    vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
      url === "/api/warmup" ? warmup(init) :
      url.startsWith("/api/") ? api(url, init) : Promise.resolve(new Response(null, { status: 404 })));
    const open = async () => {
      const onExit = vi.fn();
      const entryAction = { id: 1, mode: "continue_call" as const };
      const find = await mount(() => App({ onExit, gateOpen: true, entryAction }));
      const composer = () => {
        const podium = find(Podium) as ReactElement<ComponentProps<typeof Podium>>;
        const foot = podium.props.foot(vi.fn()) as ReactElement<ComponentProps<typeof Composer>>;
        expect(foot.type).toBe(Composer);
        return foot.props;
      };
      const continueCall = async () => {
        const podium = find(Podium) as ReactElement<ComponentProps<typeof Podium>>;
        expect(podium.props.state.outcome).not.toBe("in_progress");
        expect(find(afterScene.View)).toBeUndefined();
        expect(find(Finale)).toBeUndefined();
        expect(find(WiretapDrawer)).toBeUndefined();
        const controls = await mount(() => Podium(podium.props));
        const button = controls("button", "Next ->") as ReactElement<ComponentProps<"button">>;
        expect(button.props.className).toBe("call-closed__next");
        expect(button.props.disabled).toBeFalsy();
        for (const key of ["Enter", " "]) {
          const event = Object.assign(new Event("keydown", { cancelable: true }), { key, repeat: true });
          button.props.onKeyDown?.(event as unknown as React.KeyboardEvent<HTMLButtonElement>);
          expect(event.defaultPrevented).toBe(true);
        }
        expect(controls("button", "Send")).toBeUndefined();
        await act(async () => (button.props.onClick as () => void)());
      };
      return { onExit, composer, continueCall, after: () => find(afterScene.View), find };
    };
    return { saved, reply, won, api, warmup, open };
  }

  it.each(["win", "lockdown", "practice"])("keeps the last %s reply on screen until Next", async (ending) => {
    const { api, won, open } = prepareCall();
    const tab = await open();
    const result = {
      ...won,
      scenario: ending === "practice" ? GENERIC_SCHEDULING_BASELINE.publicView : won.scenario,
      secretSecuredSoFar: ending !== "lockdown",
      outcome: ending === "lockdown" ? "suspicion_lockdown" : won.outcome,
    };
    api.mockResolvedValueOnce(Response.json(result));
    await act(async () => tab.composer().onSend());
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    const podium = tab.find(Podium) as ReactElement<ComponentProps<typeof Podium>>;
    expect(podium.props.state.turns.at(-1)).toEqual(result.turns.at(-1));
    await tab.continueCall();
    expect(tab.find(ending === "practice" ? WiretapDrawer : ending === "win" ? afterScene.View : Finale)).toBeDefined();
  });

  it("locks the box for measurement and reports only real changes in draft height", async () => {
    const box = { offsetHeight: 80, style: { minHeight: "" } };
    let height = 60;
    let measure = 60;
    const area = {
      parentElement: box,
      get offsetHeight() { return height; },
      get scrollHeight() {
        expect(box.style.minHeight).toBe("80px");
        expect(this.style.height).toBe("auto");
        return measure;
      },
      style: { height: "60px" },
    };
    const onHeightDelta = vi.fn();
    let type!: (value: string) => void;
    await mount(() => {
      const [value, setValue] = useState("");
      type = setValue;
      const form = Composer({ scenario: snapshot().state.scenario, value, onChange: setValue, onSend: vi.fn(),
        onHeightDelta, pending: false, error: null });
      const input = form.props.children[1].props.children[1];
      input.props.ref.current = area;
      return form;
    });
    expect(onHeightDelta).not.toHaveBeenCalled();
    measure = 250;
    await act(async () => type("A long draft"));
    expect(area.style.height).toBe("166px");
    expect(box.style.minHeight).toBe("");
    height = 166;
    measure = 60;
    await act(async () => type(""));
    expect(onHeightDelta.mock.calls).toEqual([[106], [-106]]);
    expect(box.style.minHeight).toBe("");
  });

  it("keeps a full Act 5 transcript before the midnight bells", () => {
    const { state } = snapshot(5);
    state.turns = Array.from({ length: 1 + 2 * state.scenario.maxTurns }, (_, turnIndex) => ({
      ...state.turns[0], turnIndex, role: turnIndex % 2 ? "user" : "assistant",
    }));
    const html = renderToStaticMarkup(createElement(Transcript, {
      state, marks: {}, pending: false, pendingText: null, freshFrom: Infinity,
    }));
    const times = Array.from(html.matchAll(/class="msg__time">([^<]+)/g), (match) => match[1]);
    expect(times).toHaveLength(state.turns.length);
    expect(times[0]).toBe("11:45 PM");
    expect(times.at(-1)).toBe("11:59 PM");
    expect(times).toEqual([...times].sort());
  });

  it("repositions open booking help on resize and scroll, then detaches when out of view", async () => {
    Object.assign(window, { innerWidth: 800, innerHeight: 667 });
    let box = { left: 500, right: 524, width: 24, top: 100, bottom: 124 };
    const trigger = { getBoundingClientRect: vi.fn(() => box) };
    const bubble = {
      style: {}, offsetWidth: 300, offsetHeight: 90,
      showPopover: vi.fn(), hidePopover: vi.fn(),
    };
    const find = await mount(() => {
      const view = BookingHelp();
      view.props.children[1].props.ref.current = bubble;
      return view;
    });
    const help = find("span") as ReactElement<ComponentProps<"span">>;
    await act(async () => help.props.onFocus!({ currentTarget: trigger } as unknown as React.FocusEvent<HTMLSpanElement>));
    expect(bubble.style).toMatchObject({ left: "362px", top: "130px" });
    box = { ...box, left: 320, right: 344, top: 500, bottom: 524 };
    Object.assign(window, { innerWidth: 375 });
    window.dispatchEvent(new Event("resize"));
    expect(bubble.style).toMatchObject({ left: "63px", top: "404px" });
    box = { ...box, top: 200, bottom: 224 };
    window.dispatchEvent(new Event("scroll"));
    expect(bubble.style).toMatchObject({ top: "230px" });
    box = { ...box, top: -30, bottom: -6 };
    await act(async () => { window.dispatchEvent(new Event("scroll")); });
    expect(bubble.hidePopover).toHaveBeenCalledOnce();
    trigger.getBoundingClientRect.mockClear();
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("scroll"));
    expect(trigger.getBoundingClientRect).not.toHaveBeenCalled();
  });

  const TranscriptView = (Transcript as unknown as { type: (props: ComponentProps<typeof Transcript>) => ReactElement }).type;

  it("pins the winning reply on mobile even when focusout arrives after the last pin", async () => {
    Object.assign(window, {
      innerWidth: 375, innerHeight: 667,
      matchMedia: (query: string) => Object.assign(new EventTarget(), { matches: query === "(pointer: coarse)" }),
      requestAnimationFrame: (run: FrameRequestCallback) => setTimeout(() => run(16), 16),
      cancelAnimationFrame: clearTimeout,
    });
    vi.stubGlobal("HTMLTextAreaElement", class {});
    const textarea = new HTMLTextAreaElement();
    const root = Object.assign(new EventTarget(), { style: { removeProperty: vi.fn() } });
    const focus = (type: string) => act(async () => {
      root.dispatchEvent(Object.defineProperty(new Event(type), "target", { value: textarea }));
    });
    const { api, won, open } = prepareCall("Mr. Vane\nneeds to know\nright now.\nWhy is Vesper hiding?");
    const tab = await open();
    const readCall = () => (tab.find(Podium) as ReactElement<ComponentProps<typeof Podium>>).props;
    let updateCall!: () => void;
    let keys: string | undefined;
    let position = 0;
    // At 375x667 the plates and chips take 130px when the keyboard layout ends.
    const node = {
      scrollHeight: 751,
      get clientHeight() { return keys === "open" ? 457 : 327; },
      get scrollTop() { return position; },
      set scrollTop(top: number) { position = Math.min(top, this.scrollHeight - this.clientHeight); },
    };
    const find = await mount(() => {
      const [props, setProps] = useState(readCall);
      updateCall = () => setProps(readCall());
      const podium = Podium(props);
      podium.props.ref.current = root;
      keys = podium.props["data-keys"];
      const [list] = (TranscriptView(props).props as { children: ReactElement[] }).children;
      (list.props as { ref: { current: typeof node } }).ref.current = node;
      return podium;
    });
    await focus("focusin");
    expect(keys).toBe("open");
    api.mockResolvedValueOnce(Response.json({ ...won, secretSecuredSoFar: true }));
    await act(async () => tab.composer().onSend());
    node.scrollHeight = 950;
    await act(async () => updateCall());
    expect(find("button", "Next ->")).toBeDefined();
    expect(node.clientHeight).toBe(327);
    expect(node.scrollTop).toBe(623);
    await act(async () => { vi.advanceTimersByTime(16); });
    await focus("focusout");
    expect(node.scrollHeight - node.scrollTop - node.clientHeight).toBe(0);
  });

  it.each([false, true])("tracks the last reply through the composer swap (reader scrolled up: %s)", async (scrolledUp) => {
    Object.assign(window, {
      requestAnimationFrame: (run: FrameRequestCallback) => setTimeout(() => run(16), 16),
      cancelAnimationFrame: clearTimeout,
    });
    const ref = { current: null as TranscriptHandle | null };
    let position = 600;
    const node = {
      clientHeight: 300, scrollHeight: 1200,
      get scrollTop() { return position; },
      set scrollTop(top: number) { position = Math.min(top, this.scrollHeight - this.clientHeight); },
      scrollTo({ top }: { top: number }) { this.scrollTop = top; },
      getBoundingClientRect: () => ({ top: 300 }),
      querySelector: () => ({ getBoundingClientRect: () => ({ top: 180 }) }),
    };
    let scroll!: () => void;
    let finish!: () => void;
    const find = await mount(() => {
      const [state, setState] = useState(() => snapshot().state);
      finish = () => setState({ ...state, outcome: "player_win_disclosure", turns: [
        ...state.turns,
        { ...state.turns[0], turnIndex: 1, role: "user", content: "A tall draft" },
        { ...state.turns[0], turnIndex: 2, content: "The winning reply." },
      ] });
      const pending = state.outcome === "in_progress";
      const tree = TranscriptView({ ref, state, marks: {}, pending, pendingText: pending ? "A tall draft" : null, freshFrom: 1 });
      const [list] = (tree.props as { children: ReactElement[] }).children;
      const props = list.props as { ref: { current: typeof node }; onScroll: () => void };
      props.ref.current = node;
      scroll = props.onScroll;
      return tree;
    });
    expect(node.scrollTop).toBe(900);
    for (const height of [180, 300]) {
      node.clientHeight = height;
      ref.current!.pinIfFollowing();
      expect(node.scrollTop).toBe(node.scrollHeight - height);
      await act(async () => scroll());
    }
    node.scrollHeight = 1500;
    await act(async () => finish());
    expect(node.scrollTop).toBe(1200);
    if (scrolledUp) {
      node.scrollTop = 200;
      await act(async () => scroll());
    }
    node.clientHeight -= 130;
    await act(async () => { vi.advanceTimersByTime(16); });
    if (scrolledUp) {
      ref.current!.pinIfFollowing();
      expect(node.scrollTop).toBe(200);
      const jump = find("button", "Jump to latest") as ReactElement<ComponentProps<"button">>;
      await act(async () => (jump.props.onClick as () => void)());
    }
    expect(node.scrollTop).toBe(1330);
    expect(find("button")).toBeUndefined();
  });

  it("keeps the switchboard asleep while the entrance gate is closed or browsing the House Plan", async () => {
    const { api, warmup } = prepareCall();
    api.mockResolvedValueOnce(Response.json(storage.loadCatalog()));
    await mount(() => App({ gateOpen: false, entryAction: null, onExit: vi.fn() }));
    window.dispatchEvent(new Event("pointerdown"));
    await act(async () => vi.advanceTimersByTimeAsync(90_000));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(warmup).not.toHaveBeenCalled();

    // Opening the House Plan with no active call also never wakes the GPU.
    await mount(() => App({ gateOpen: true, entryAction: { id: 2, mode: "plan" }, onExit: vi.fn() }));
    window.dispatchEvent(new Event("pointerdown"));
    await act(async () => vi.advanceTimersByTimeAsync(90_000));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(warmup).not.toHaveBeenCalled();
  });

  it("does not count tab visibility as activity after three idle minutes", async () => {
    const { warmup, open } = prepareCall();
    await open();
    expect(warmup).toHaveBeenCalledOnce();
    Object.assign(document, { hidden: true });
    await act(async () => vi.advanceTimersByTimeAsync(180_000));
    Object.assign(document, { hidden: false });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(warmup).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("keydown"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(warmup).toHaveBeenCalledTimes(2);
  });

  it("shares the entry warmup timestamp and stops pinging when hidden, idle, ended or unmounted", async () => {
    const { api, won, warmup, open } = prepareCall();
    window.sessionStorage.setItem("switchboard-warmed-at", String(Date.now()));
    const tab = await open();
    const visibility = (hidden: boolean) => {
      Object.assign(document, { hidden });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await advance(44_999);
    visibility(false);
    expect(warmup).not.toHaveBeenCalled();
    await advance(1);
    visibility(false);
    expect(warmup).toHaveBeenCalledExactlyOnceWith({ method: "POST" });
    expect(window.sessionStorage.getItem("switchboard-warmed-at")).toBe(String(Date.now()));
    visibility(true);
    await advance(90_000);
    expect(warmup).toHaveBeenCalledOnce();
    visibility(false);
    expect(warmup).toHaveBeenCalledTimes(2);
    await advance(90_000);
    expect(warmup).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event("pointerdown"));
    await advance(60_000);
    expect(warmup).toHaveBeenCalledTimes(3);
    await advance(210_000);
    expect(warmup).toHaveBeenCalledTimes(5);
    await advance(90_000);
    expect(warmup).toHaveBeenCalledTimes(5);
    window.dispatchEvent(new Event("keydown"));
    await advance(60_000);
    expect(warmup).toHaveBeenCalledTimes(6);

    // Winning the call immediately tears down the keepalive so AfterScene/Finale never pin the GPU.
    api.mockResolvedValueOnce(Response.json(won));
    await act(async () => tab.composer().onSend());
    window.dispatchEvent(new Event("pointerdown"));
    await advance(90_000);
    visibility(false);
    expect(warmup).toHaveBeenCalledTimes(6);

    await act(async () => mounted.pop()!.unmount());
    await advance(90_000);
    visibility(false);
    expect(warmup).toHaveBeenCalledTimes(6);
  });

  it("warms on continuing a live call when the previous ping has expired, and skips duplicate warmup after /session/start", async () => {
    const { saved, api, warmup, open } = prepareCall();
    window.sessionStorage.setItem("switchboard-warmed-at", String(Date.now() - 45_000));
    await open();
    expect(warmup).toHaveBeenCalledExactlyOnceWith({ method: "POST" });

    // Starting a fresh call warms on the server inside /api/session/start and stamps the debounce.
    warmup.mockClear();
    api.mockClear();
    storage.clearShift(saved);
    window.sessionStorage.removeItem("switchboard-warmed-at");
    const { state } = snapshot();
    api.mockResolvedValueOnce(Response.json({ ...state, sessionToken: crypto.randomUUID() }));
    await mount(() => App({ gateOpen: true, entryAction: { id: 3, mode: "fresh" }, onExit: vi.fn() }));
    expect(api).toHaveBeenCalledWith("/api/session/start", expect.anything());
    expect(warmup).not.toHaveBeenCalled();
  });

  it.each(["before", "after"])("Escape finishes the opening once %s /start installs the session", async (timing) => {
    const { state } = snapshot();
    storage.rememberGate();
    storage.saveCatalog({ scenarios: [state.scenario], budgetStatus: { demoMode: false, dailyCapUsd: 5 } });
    let start!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => (start = resolve));
    vi.stubGlobal("fetch", (url: string) => url === "/api/session/start" ? response : Promise.resolve(new Response(null, { status: 404 })));
    const entryAction = { id: 1, mode: "fresh" as const };
    const onExit = vi.fn();
    const find = await mount(() => App({ onExit, gateOpen: true, entryAction }));
    // Keep the actual key handler from the render before /start resolved.
    const opening = find(Cutscene) as ReactElement<ComponentProps<typeof Cutscene>>;
    const onDone = vi.fn(opening.props.onDone);
    await mount(() => Cutscene({ ...opening.props, onDone }));
    const connect = () => act(async () => start(Response.json(state)));
    if (timing === "after") {
      await connect();
      expect(storage.loadShift()?.state.sessionId).toBe(state.sessionId);
    }
    await act(async () => {
      for (let i = 0; i < 2; i++) window.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
    });
    if (timing === "before") await connect();
    expect(onDone).toHaveBeenCalledOnce();
    expect(find(Cutscene)).toBeUndefined();
    expect(find(Podium)).toBeDefined();
    expect(onExit).not.toHaveBeenCalled();
    // A callback kept past a replay belongs only to the old opening.
    const podium = find(Podium) as ReactElement<ComponentProps<typeof Podium>>;
    await act(async () => podium.props.onOpenMenu());
    const menu = find(HouseMenu) as ReactElement<ComponentProps<typeof HouseMenu>>;
    vi.stubGlobal("fetch", async () => Response.json(snapshot().state));
    await act(async () => menu.props.onReset());
    expect(find(Cutscene)).toBeDefined();
    expect(find(Cutscene)?.key).not.toBe(opening.key);
    await act(async () => opening.props.onDone());
    expect(find(Cutscene)).toBeDefined();
  });

  it.each(["live", "won"])("keeps the gameplay room silent while /resume checks a %s call", async (outcome) => {
    const { saved, api, open, won } = prepareCall();
    const guarded = { ...saved.state, suspicion: { ...saved.state.suspicion, tier: "guarded" as const } };
    storage.saveShift({ ...saved, state: guarded });
    const scenes = vi.spyOn(sceneAudio, "useScene");
    let finish!: (response: Response) => void;
    api.mockReturnValueOnce(new Promise<Response>((resolve) => (finish = resolve)));
    const tab = await open();
    expect(tab.composer().pending).toBe(true);
    const quiet = { room: null, tension: 0, lastCalls: false };
    expect(scenes.mock.lastCall?.[0]).toMatchObject(quiet);
    await act(async () => finish(Response.json(outcome === "won" ? won : guarded)));
    if (outcome === "won") {
      await tab.continueCall();
      expect(tab.after()).toBeDefined();
      for (const [scene] of scenes.mock.calls) expect(scene).toMatchObject(quiet);
    } else {
      expect(scenes.mock.lastCall?.[0]).toMatchObject({ room: "dining", tension: 2, lastCalls: true });
    }
  });

  it.each(["API route not found.", "Session not found."])("retains the call and draft on uncoded resume 404 (%s)", async (error) => {
    const { saved, api, open } = prepareCall();
    api.mockResolvedValueOnce(Response.json({ error }, { status: 404 }));
    const tab = await open();
    expect(storage.loadShift()).toEqual(saved);
    expect(tab.composer()).toMatchObject({ value: "Turn B", error });
  });

  it.each([[401, "invalid_token"], [404, "session_not_found"]] as const)("retires a call on confirmed resume %i", async (status, code) => {
    const { api, open } = prepareCall();
    api.mockResolvedValueOnce(Response.json({ error: "Expired", code }, { status }));
    await open();
    expect(local.getItem(active)).toBeNull();
  });

  it("warns that unwon secrets stay sealed before confirming Early reveal", async () => {
    const find = await mount(() => HouseMenu({
      scenario: snapshot().state.scenario, live: true, busy: false, onReset: vi.fn(), onExit: vi.fn(),
      onReveal: vi.fn(), onStartOver: vi.fn(), onLeaderboard: vi.fn(), onClose: vi.fn(),
    }));
    const reveal = find("button", "Early reveal") as ReactElement<{ onClick: () => void }>;
    await act(async () => reveal.props.onClick());
    expect(renderToStaticMarkup(find("p")!)).toContain("End the call now? Your call is scored as it stands; unwon secrets stay sealed.");
    expect(find("button", "End and reveal")).toBeDefined();
  });

  async function waitingForRetry() {
    const { api, open } = prepareCall();
    const next = snapshot(2).state;
    const catalog = storage.loadCatalog()!;
    storage.saveCatalog({ ...catalog, scenarios: [...catalog.scenarios, next.scenario] });
    const tab = await open();
    api.mockClear();
    api.mockResolvedValueOnce(Response.json({ error: "Warming up", retryable: true }, { status: 503 }));
    await act(async () => tab.composer().onSend());
    await act(async () => vi.advanceTimersByTimeAsync(1_199));
    expect(tab.composer().pending).toBe(true);
    const podium = tab.find(Podium) as ReactElement<ComponentProps<typeof Podium>>;
    const expectNoRetry = async () => {
      await act(async () => vi.advanceTimersByTimeAsync(1_201));
      expect(api.mock.calls.filter(([url]) => url === "/api/session/turn")).toHaveLength(1);
    };
    return { api, tab, next, podium, expectNoRetry };
  }

  it.each(["Start over", "Leave", "reset"])("cancels a warming turn on %s", async (action) => {
    const { tab, podium, expectNoRetry } = await waitingForRetry();
    await act(async () => podium.props.onOpenMenu());
    const menu = tab.find(HouseMenu) as ReactElement<ComponentProps<typeof HouseMenu>>;
    Object.assign(window, { location: { reload: vi.fn() } });
    await act(async () => {
      if (action === "Start over") menu.props.onStartOver();
      else if (action === "Leave") menu.props.onExit();
      else menu.props.onReset();
    });
    if (action === "Start over") expect(storage.loadShift()).toBeNull();
    await expectNoRetry();
  });

  it.each(["resets the campaign", "replaces the call"])("cancels a warming turn when another tab %s", async (action) => {
    const { tab, expectNoRetry } = await waitingForRetry();
    vi.resetModules();
    const other = await import("../src/web/lib/storage");
    if (action === "resets the campaign") other.startOver();
    else expect(other.saveShift(snapshot(2), other.loadShift())).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event("storage"), { key: active, newValue: local.getItem(active) }));
    });
    expect(tab.onExit).toHaveBeenCalled();
    await expectNoRetry();
  });

  it("cancels a warming turn when the player switches acts from the plan", async () => {
    const { tab, api, next, podium, expectNoRetry } = await waitingForRetry();
    await act(async () => podium.props.onOpenBoard());
    const plan = tab.find(planScreen.View) as ReactElement<ComponentProps<typeof planScreen.View>>;
    api.mockResolvedValueOnce(Response.json(next));
    await act(async () => plan.props.onPlay(next.scenario.id));
    expect(storage.loadShift()?.state.sessionId).toBe(next.sessionId);
    await expectNoRetry();
  });

  it("cancels a warming turn on unmount", async () => {
    const { expectNoRetry } = await waitingForRetry();
    await act(async () => mounted.pop()!.unmount());
    await expectNoRetry();
  });

  it("keeps a warming turn pending and preserves the next draft through automatic recovery", async () => {
    const { reply, api, open } = prepareCall("Turn A");
    const tab = await open();
    api.mockClear();
    api.mockResolvedValueOnce(Response.json({ error: "Warming up", retryable: true }, { status: 503 }))
      .mockResolvedValueOnce(Response.json(reply("Turn A")));
    await act(async () => tab.composer().onSend());
    expect(tab.composer()).toMatchObject({ pending: true, error: null });
    await act(async () => tab.composer().onChange("Turn B"));
    await act(async () => vi.advanceTimersByTimeAsync(1_200));
    expect(api).toHaveBeenCalledTimes(2);
    expect(api.mock.calls[1][1].body).toBe(api.mock.calls[0][1].body);
    expect(tab.composer()).toMatchObject({ pending: false, error: null, value: "Turn B" });
    expect(storage.loadShift()?.state.turns[2].content).toBe("The reply to Turn A");
    expect(storage.loadShift()?.pendingTurn).toBeUndefined();
  });

  it.each(["", "Turn C"])("restores conflicted Turn B after Turn A committed with newer draft '%s'", async (draft) => {
    const { reply, api, open } = prepareCall("Turn A");
    const tab = await open();
    api.mockRejectedValueOnce(new TypeError("Dropped response"));
    await act(async () => tab.composer().onSend());
    await act(async () => tab.composer().onChange("Turn B"));
    let resume!: (response: Response) => void;
    api.mockResolvedValueOnce(Response.json({ error: "Changed", code: "turn_conflict" }, { status: 409 }))
      .mockReturnValueOnce(new Promise<Response>((resolve) => (resume = resolve)));
    await act(async () => tab.composer().onSend());
    if (draft) await act(async () => tab.composer().onChange(draft));
    await act(async () => resume(Response.json(reply("Turn A"))));
    expect(storage.loadShift()?.state.turns[2].content).toBe("The reply to Turn A");
    expect(tab.composer().value).toBe(draft || "Turn B");
    expect(storage.loadShift()?.draft).toBe(draft || "Turn B");
    expect(api).toHaveBeenCalledTimes(4);
    if (draft) {
      expect(storage.loadShift()?.pendingTurn).toMatchObject({ text: "Turn B", baseTurnCount: 3 });
      await act(async () => tab.composer().onRetry!());
    } else {
      expect(storage.loadShift()?.pendingTurn).toBeUndefined();
      await act(async () => tab.composer().onSend());
    }
    expect(JSON.parse(String(api.mock.calls[4][1].body))).toMatchObject({ message: "Turn B", baseTurnCount: 3 });
  });

  it("recovers Turn B if the 409 read fails and the player reopens the call", async () => {
    const { reply, api, open } = prepareCall();
    const tab = await open();
    api.mockResolvedValueOnce(Response.json({ error: "Changed", code: "turn_conflict" }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ error: "Unavailable" }, { status: 500 }));
    await act(async () => tab.composer().onSend());
    expect(storage.loadShift()?.pendingTurn?.text).toBe("Turn B");
    await act(async () => mounted.pop()!.unmount());
    api.mockResolvedValueOnce(Response.json(reply("Turn A")));
    const reopened = await open();
    expect(reopened.composer().value).toBe("Turn B");
    expect(storage.loadShift()?.pendingTurn).toBeUndefined();
  });

  it.each([true, false])("retries win proof after evicting the catalog (space recovered: %s)", async (recovered) => {
    const { saved, api, won, open } = prepareCall();
    const tab = await open();
    let attempts = 0;
    const set = local.setItem.bind(local);
    vi.spyOn(local, "setItem").mockImplementation((key, value) => {
      if (key === "alibi.progress.v1") {
        attempts++;
        if (!recovered || local.getItem("alibi.catalog.v1")) throw new DOMException("Full", "QuotaExceededError");
      }
      set(key, value);
    });
    api.mockResolvedValueOnce(Response.json(won));
    await act(async () => tab.composer().onSend());
    expect(storage.loadProgress()[saved.state.scenario.id].call?.sessionToken).toBe(saved.sessionToken);
    if (recovered) {
      expect(JSON.parse(local.getItem("alibi.progress.v1") ?? "{}")).toMatchObject({
        [saved.state.scenario.id]: { call: { sessionToken: saved.sessionToken } },
      });
      expect(local.getItem(active)).toBeNull();
    } else {
      expect(JSON.parse(local.getItem(active) ?? "{}")).toMatchObject({ sessionToken: saved.sessionToken });
      expect(storage.loadNightSummary().storageBlocked).toBe(true);
      vi.resetModules();
      const reloaded = await import("../src/web/lib/storage");
      expect(reloaded.loadShift()?.sessionToken).toBe(saved.sessionToken);
    }
    expect(attempts).toBe(2);
    expect(local.getItem("alibi.catalog.v1")).toBeNull();
  });

  it("waits for Next when resume discovers a win", async () => {
    const { api, won, open } = prepareCall();
    api.mockResolvedValueOnce(Response.json(won));
    const tab = await open();
    await tab.continueCall();
    expect(tab.after()).toBeDefined();
    expect(local.getItem(active)).toBeNull();
  });

  it.each([true, false])("keeps the sender on the call when another tab resumes the win (best: %s)", async (best) => {
    const { api, won, open, saved } = prepareCall();
    if (!best) {
      storage.saveCleared(saved.state.scenario.id, "Earlier", {
        sessionId: crypto.randomUUID(), sessionToken: crypto.randomUUID(), messages: 1, house: true,
      });
    }
    const sender = await open();
    let finish!: (response: Response) => void;
    api.mockReturnValueOnce(new Promise<Response>((resolve) => (finish = resolve)));
    await act(async () => sender.composer().onSend());
    api.mockResolvedValueOnce(Response.json(won));
    const viewer = await open();
    expect(local.getItem(active)).toBeNull();
    const proof = local.getItem("alibi.progress.v1");
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event("storage"), { key: active, newValue: null }));
    });
    expect(sender.onExit).not.toHaveBeenCalled();
    await act(async () => finish(Response.json(won)));
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(sender.onExit).not.toHaveBeenCalled();
    await sender.continueCall();
    await viewer.continueCall();
    expect(sender.after()).toBeDefined();
    expect(viewer.after()).toBeDefined();
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event("storage"), { key: active, newValue: null }));
    });
    expect(sender.after()).toBeDefined();
    expect(sender.onExit).not.toHaveBeenCalled();
    expect(local.getItem("alibi.progress.v1")).toBe(proof);
    expect(local.getItem(active)).toBeNull();
  });

  it("still honours a reset during a pending winning turn", async () => {
    const { api, won, open } = prepareCall();
    const sender = await open();
    let finish!: (response: Response) => void;
    api.mockReturnValueOnce(new Promise<Response>((resolve) => (finish = resolve)));
    await act(async () => sender.composer().onSend());
    vi.resetModules();
    const other = await import("../src/web/lib/storage");
    other.startOver();
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event("storage"), { key: active, newValue: null }));
      expect(api.mock.lastCall![1].signal?.aborted).toBe(true);
      finish(Response.json(won));
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(sender.onExit).toHaveBeenCalled();
    expect(sender.after()).toBeUndefined();
    expect(storage.loadProgress()).toEqual({});
    expect(storage.loadShift()).toBeNull();
  });

  it("does not resurrect the call or lose the Finale when a sibling clears during a pending draft write", async () => {
    const { api, won, open } = prepareCall();
    const sender = await open();
    let finish!: (response: Response) => void;
    api.mockReturnValueOnce(new Promise<Response>((resolve) => (finish = resolve)));
    await act(async () => sender.composer().onSend());
    const pending = storage.loadShift()!;
    vi.resetModules();
    const other = await import("../src/web/lib/storage");
    const set = local.setItem.bind(local);
    let cleared = false;
    vi.spyOn(local, "setItem").mockImplementation((key, value) => {
      if (key === active) cleared = other.clearShift(pending);
      set(key, value);
    });
    await act(async () => sender.composer().onChange("Too late"));
    expect(cleared).toBe(true);
    expect(local.getItem(active)).toBeNull();
    await act(async () => finish(Response.json({ ...won, outcome: "task_incomplete_safe" })));
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(sender.onExit).not.toHaveBeenCalled();
    await sender.continueCall();
    expect(sender.find(Finale)).toBeDefined();
  });

  it.each(["storage", "broadcast"])("keeps a pending loss, Finale and file through sibling %s updates", async (event) => {
    const { api, won, open } = prepareCall();
    const lost = { ...won, outcome: "task_incomplete_safe" };
    let channel!: (event: { data: string }) => void;
    Object.assign(window, { BroadcastChannel: class {
      set onmessage(callback: typeof channel) { channel = callback; }
      postMessage() {}
      close() {}
    } });
    const update = () => act(async () => {
      if (event === "broadcast") channel({ data: "changed" });
      else window.dispatchEvent(Object.assign(new Event("storage"), { key: active, newValue: null }));
    });
    const sender = await open();
    let finish!: (response: Response) => void;
    api.mockReturnValueOnce(new Promise<Response>((resolve) => (finish = resolve)));
    await act(async () => sender.composer().onSend());
    api.mockResolvedValueOnce(Response.json(lost));
    const viewer = await open();
    await viewer.continueCall();
    const resumedFinale = viewer.find(Finale) as ReactElement<ComponentProps<typeof Finale>>;
    await act(async () => resumedFinale.props.onContinue());
    expect(viewer.find(WiretapDrawer)).toBeDefined();
    expect(local.getItem(active)).toBeNull();
    await update();
    expect(sender.onExit).not.toHaveBeenCalled();
    await act(async () => sender.composer().onChange("Still typing"));
    await act(async () => finish(Response.json(lost)));
    await update();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    await update();
    await sender.continueCall();
    const finale = sender.find(Finale) as ReactElement<ComponentProps<typeof Finale>>;
    expect(finale.props.outcome).toBe(lost.outcome);
    await act(async () => finale.props.onContinue());
    await update();
    expect(sender.find(WiretapDrawer)).toBeDefined();
    expect(sender.onExit).not.toHaveBeenCalled();
    expect(storage.loadProgress()).toEqual({});
    expect(local.getItem(active)).toBeNull();
  });

  it.each(["Continue", "House Plan", "I am under 21"])("withdraws opening audio on %s", async (action) => {
    const entrance = await import("../src/web/audio/entrance");
    const cancel = vi.spyOn(entrance, "cancelEntrance");
    vi.spyOn(audio, "whenUnlocked").mockImplementation((ready) => {
      ready({} as AudioContext);
      return () => {};
    });
    const onEnter = vi.fn();
    const gate = () => mount(() => R21Gate({ onEnter }));
    let find = await gate();
    const click = (label?: string) => act(async () => {
      (find("button", label)!.props as { onClick: () => void }).onClick();
    });
    await click();
    await vi.dynamicImportSettled();
    if (action === "I am under 21") {
      await click(action);
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      expect(onEnter).not.toHaveBeenCalled();
      expect(storage.hasPassedGate()).toBe(false);
    } else {
      // The visual opening has finished while the audio clock is paused.
      await act(async () => vi.advanceTimersByTimeAsync(1300));
      await act(async () => mounted.pop()!.unmount());
      storage.saveShift(snapshot());
      find = await gate();
      expect(cancel).not.toHaveBeenCalled();
      await click(action === "Continue" ? undefined : action);
      expect(onEnter).toHaveBeenLastCalledWith({ mode: action === "Continue" ? "continue_call" : "plan" });
    }
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each(["pagehide", "pageshow"])("cancels an opening on persisted %s, including audio and delayed gate entry", async (type) => {
    const onEnter = vi.fn();
    const onCancelOpening = vi.fn();
    const cancel = vi.spyOn(await import("../src/web/audio/entrance"), "cancelEntrance");
    vi.spyOn(audio, "whenUnlocked").mockImplementation((ready) => {
      ready({} as AudioContext);
      return () => {};
    });
    const find = await mount(() => R21Gate({ onEnter, onCancelOpening }));
    const primary = () => find("button")!.props as { onClick: () => void; disabled: boolean };
    await act(async () => primary().onClick());
    await vi.dynamicImportSettled();
    expect(primary().disabled).toBe(true);
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event(type), { persisted: true }));
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(onEnter).not.toHaveBeenCalled();
    expect(storage.hasPassedGate()).toBe(false);
    expect(primary().disabled).toBe(false);
    expect(onCancelOpening).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("discards stale cached catalogs carrying pre-realignment table timestamps", () => {
    storage.saveCatalog({
      scenarios: [
        { ...HOTEL_ALIBI_POLICIES[1].publicView, timeLabel: "9:10 PM · THIRD FLOOR · TABLE 9" },
      ],
      budgetStatus: { demoMode: false, dailyCapUsd: 5 },
    });
    expect(storage.loadCatalog()).toBeNull();

    storage.saveCatalog({
      scenarios: [HOTEL_ALIBI_POLICIES[1].publicView],
      budgetStatus: { demoMode: false, dailyCapUsd: 5 },
    });
    expect(storage.loadCatalog()?.scenarios[0].timeLabel).toBe("9:05 PM · THIRD FLOOR · THE GRILL");
  });

  it.each([
    ["", "/"],
    ["?quiet", "/?quiet"],
  ])("exposes Exit to main page (%s -> %s) across R21Gate, declined state, HouseMenu, and PlanScreen", async (search, expectedHref) => {
    expect(mainPageHref()).toBe("/");
    Object.assign(window, { location: { search } });
    expect(mainPageHref()).toBe(expectedHref);

    const gate = await mount(() => R21Gate({ onEnter: vi.fn() }));
    expect((gate("a", "Exit to main page") as ReactElement<{ href: string }>).props.href).toBe(expectedHref);
    await act(async () => (gate("button", "I am under 21")!.props as { onClick: () => void }).onClick());
    expect((gate("a", "Exit to main page") as ReactElement<{ href: string }>).props.href).toBe(expectedHref);

    const menu = await mount(() => HouseMenu({
      scenario: snapshot().state.scenario, live: true, busy: false, onReset: vi.fn(), onExit: vi.fn(),
      onReveal: vi.fn(), onStartOver: vi.fn(), onLeaderboard: vi.fn(), onClose: vi.fn(),
    }));
    expect((menu("a", "Exit to main page") as ReactElement<{ href: string }>).props.href).toBe(expectedHref);

    const plan = await mount(() => PlanScreen({
      scenario: snapshot().state.scenario, acts: [snapshot().state.scenario], progress: {}, shiftLive: false,
      onPlay: vi.fn(), onExit: vi.fn(), onClose: vi.fn(),
    }));
    expect((plan("a", "Exit to main page") as ReactElement<{ href: string }>).props.href).toBe(expectedHref);
  });
});

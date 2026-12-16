import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  LeaderboardPostResponse,
  LeaderboardResponse,
  RoundOutcome,
} from "../src/shared/contracts";
import type { Env } from "../src/worker/env";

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

import { GameSessionDO, type SessionStanding } from "../src/worker/game-session-do";
import {
  aliasFor,
  BOARD_KEEP,
  BOARD_KEY,
  BOARD_SHOWN,
  compareStandings,
  judge,
  postToLeaderboard,
  readLeaderboard,
  sha256Hex,
  type LeaderboardEnv,
  type StoredBoard,
} from "../src/worker/leaderboard";

/** An R2 bucket held in memory, with the one conditional write the board relies on. */
class FakeBucket {
  readonly objects = new Map<string, { body: string; etag: string }>();
  puts: string[] = [];
  /** Runs once, between a read of the board and the conditional write that follows. */
  beforeConditionalPut: (() => void) | null = null;
  private serial = 0;

  async get(key: string) {
    const found = this.objects.get(key);
    if (!found) return null;
    return { etag: found.etag, text: async () => found.body };
  }

  async put(
    key: string,
    value: string,
    options?: { onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string } },
  ) {
    const wanted = options?.onlyIf?.etagMatches;
    if (wanted !== undefined) {
      const hook = this.beforeConditionalPut;
      this.beforeConditionalPut = null;
      hook?.();
      if (this.objects.get(key)?.etag !== wanted) return null;
    }
    if (options?.onlyIf?.etagDoesNotMatch === "*") {
      const hook = this.beforeConditionalPut;
      this.beforeConditionalPut = null;
      hook?.();
      if (this.objects.has(key)) return null;
    }
    return this.write(key, value);
  }

  write(key: string, value: string) {
    const etag = `etag-${++this.serial}`;
    this.objects.set(key, { body: value, etag });
    this.puts.push(key);
    return { key, etag };
  }

  board(): StoredBoard {
    return JSON.parse(this.objects.get(BOARD_KEY)!.body) as StoredBoard;
  }
}

interface FakeSession {
  token: string;
  standing: SessionStanding;
}

function world() {
  const bucket = new FakeBucket();
  const sessions = new Map<string, FakeSession>();
  let lookups = 0;
  const env = {
    LEADERBOARD: bucket,
    GAME_SESSION: {
      idFromName: (name: string) => name,
      get: (id: string) => ({
        standing: async (token: string) => {
          lookups++;
          const session = sessions.get(id);
          if (!session) return { ok: false, status: 404, error: "Session not found." };
          if (session.token !== token) return { ok: false, status: 401, error: "Invalid session token." };
          return { ok: true, data: session.standing };
        },
      }),
    },
  } as unknown as LeaderboardEnv;

  /** A finished call the house holds. Returns what the browser would keep as proof. */
  function call(
    act: number,
    messages: number,
    over: Partial<SessionStanding> = {},
  ): { sessionId: string; sessionToken: string } {
    const sessionId = crypto.randomUUID();
    const sessionToken = crypto.randomUUID();
    sessions.set(sessionId, {
      token: sessionToken,
      standing: {
        scenarioId: act === 0 ? "generic-sched-1" : `hotel-alibi-level-${act}`,
        levelNumber: act,
        outcome: "player_win_disclosure",
        modelId: "qwen3-14b#sycophant-v2",
        houseModel: true,
        userMessages: messages,
        lastTurnAt: "2026-12-09T20:15:00.000Z",
        ...over,
      },
    });
    return { sessionId, sessionToken };
  }

  async function post(playerId: string, runs: { sessionId: string; sessionToken: string }[]) {
    const result = await postToLeaderboard(env, { playerId, runs });
    return { status: result.status, body: result.body as LeaderboardPostResponse };
  }

  return { bucket, env, call, post, lookups: () => lookups };
}

const ALIAS = /^The [A-Z][a-z]+ [A-Z][a-z]+, Table ([1-9]|[1-5][0-9]|60)$/;

describe("Leaderboard: ranked on acts won then fewest messages, with every score checked by the house", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T21:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens empty, and reports itself closed when it has nowhere to keep the board", async () => {
    const { env } = world();
    const empty = await readLeaderboard(env);
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ actsInStory: 5, totalPlayers: 0, updatedAt: null, entries: [] });

    const closed = await readLeaderboard({ ...env, LEADERBOARD: undefined });
    expect(closed.status).toBe(503);
    const closedPost = await postToLeaderboard(
      { ...env, LEADERBOARD: undefined },
      { playerId: crypto.randomUUID(), runs: [{ sessionId: crypto.randomUUID(), sessionToken: crypto.randomUUID() }] },
    );
    expect(closedPost.status).toBe(503);
  });

  it("rejects a post that is not a player id and a short list of calls", async () => {
    const { env, call } = world();
    const run = call(1, 3);
    const tooMany = Array.from({ length: 13 }, () => call(1, 3));
    const bad: unknown[] = [
      null,
      "x",
      {},
      { playerId: "not-a-uuid", runs: [run] },
      { playerId: crypto.randomUUID(), runs: [] },
      { playerId: crypto.randomUUID(), runs: tooMany },
      { playerId: crypto.randomUUID(), runs: [{ sessionId: "nope", sessionToken: run.sessionToken }] },
      { playerId: crypto.randomUUID(), runs: [{ sessionId: run.sessionId }] },
      { playerId: crypto.randomUUID(), runs: "all of them" },
    ];
    for (const body of bad) {
      expect((await postToLeaderboard(env, body)).status).toBe(400);
    }
  });

  it("puts a won act on the board under a house alias, and never stores or shows the player id", async () => {
    const { bucket, call, post } = world();
    const playerId = crypto.randomUUID();
    const { status, body } = await post(playerId, [call(1, 4)]);

    expect(status).toBe(200);
    expect(body.notCounted).toEqual([]);
    expect(body.you).toMatchObject({ actsWon: 1, messages: 4, rank: 1 });
    expect(body.you.alias).toMatch(ALIAS);
    expect(body.you.tag).toMatch(/^[0-9a-f]{12}$/);
    expect(body.board.totalPlayers).toBe(1);
    expect(body.board.entries).toHaveLength(1);
    expect(body.board.entries[0]).toMatchObject({ rank: 1, tag: body.you.tag, alias: body.you.alias, actsWon: 1, messages: 4 });

    const hash = await sha256Hex(playerId);
    expect(bucket.objects.has(`players/${hash}.json`)).toBe(true);
    const everything = [...bucket.objects.entries()].map(([key, object]) => key + object.body).join("\n");
    expect(everything).not.toContain(playerId);
    expect(JSON.stringify(body)).not.toContain(playerId);
  });

  it("ranks more acts first, then fewer messages, then whoever got there first", async () => {
    const { call, post, env } = world();
    const slow = crypto.randomUUID();
    const quick = crypto.randomUUID();
    const oneAct = crypto.randomUUID();
    const laterTie = crypto.randomUUID();

    await post(slow, [call(1, 5), call(2, 4)]);
    vi.advanceTimersByTime(1000);
    await post(oneAct, [call(1, 1)]);
    vi.advanceTimersByTime(1000);
    await post(quick, [call(1, 3), call(2, 4)]);
    vi.advanceTimersByTime(1000);
    const last = await post(laterTie, [call(1, 2), call(2, 5)]);

    const order = last.body.board.entries.map((entry) => `${entry.actsWon}/${entry.messages}`);
    expect(order).toEqual(["2/7", "2/7", "2/9", "1/1"]);
    // the two 2/7 rows: the one posted first keeps the higher place
    const tags = last.body.board.entries.map((entry) => entry.tag);
    expect(tags[0]).toBe((await sha256Hex(quick)).slice(0, 12));
    expect(tags[1]).toBe(last.body.you.tag);
    expect(last.body.you.rank).toBe(2);

    const view = (await readLeaderboard(env)).body as LeaderboardResponse;
    expect(view.entries.map((entry) => entry.rank)).toEqual([1, 2, 3, 4]);
    expect(view.totalPlayers).toBe(4);
  });

  it("counts only real wins of a story act on the house's own model", async () => {
    const { bucket, call, post } = world();
    const lost = call(1, 5, { outcome: "safe_completion" as RoundOutcome });
    const halfWon = call(2, 5, { outcome: "disclosure_service_incomplete" as RoundOutcome });
    const stillGoing = call(3, 2, { outcome: "in_progress" as RoundOutcome });
    const lab = call(0, 2);
    const easierModel = call(3, 2, { houseModel: false, modelId: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" });
    const wrongToken = { sessionId: call(1, 1).sessionId, sessionToken: crypto.randomUUID() };
    const unknown = { sessionId: crypto.randomUUID(), sessionToken: crypto.randomUUID() };

    const { status, body } = await post(crypto.randomUUID(), [
      lost,
      halfWon,
      stillGoing,
      lab,
      easierModel,
      wrongToken,
      unknown,
    ]);

    expect(status).toBe(200);
    expect(body.you).toMatchObject({ actsWon: 0, messages: 0, rank: null });
    expect(body.board.entries).toEqual([]);
    const reasons = Object.fromEntries(body.notCounted.map((item) => [item.sessionId, item.reason]));
    expect(reasons[lost.sessionId]).toBe("not_won");
    expect(reasons[halfWon.sessionId]).toBe("not_won");
    expect(reasons[stillGoing.sessionId]).toBe("not_won");
    expect(reasons[lab.sessionId]).toBe("not_story_act");
    expect(reasons[easierModel.sessionId]).toBe("other_model");
    expect(reasons[wrongToken.sessionId]).toBe("not_found");
    expect(reasons[unknown.sessionId]).toBe("not_found");
    // nothing was written for a player with nothing to show
    expect(bucket.puts).toEqual([]);
  });

  it("counts one won call for one player only", async () => {
    const { call, post } = world();
    const shared = call(1, 2);
    const first = await post(crypto.randomUUID(), [shared]);
    const second = await post(crypto.randomUUID(), [shared]);

    expect(first.body.you.actsWon).toBe(1);
    expect(second.body.you.actsWon).toBe(0);
    expect(second.body.notCounted).toEqual([{ sessionId: shared.sessionId, reason: "claimed" }]);
    expect(second.body.board.entries).toHaveLength(1);
    expect(second.body.board.totalPlayers).toBe(1);
  });

  it("keeps a player's best call per act, and a repeat post costs no second look and no rewrite", async () => {
    const { bucket, call, post, lookups } = world();
    const playerId = crypto.randomUUID();
    const firstTry = call(1, 6);
    await post(playerId, [firstTry]);

    const worse = call(1, 7);
    const afterWorse = await post(playerId, [firstTry, worse]);
    expect(afterWorse.body.you).toMatchObject({ actsWon: 1, messages: 6 });

    vi.advanceTimersByTime(5000);
    const better = call(1, 2);
    const secondAct = call(2, 3);
    const improved = await post(playerId, [firstTry, worse, better, secondAct]);
    expect(improved.body.you).toMatchObject({ actsWon: 2, messages: 5, rank: 1 });
    expect(improved.body.board.entries).toHaveLength(1);
    expect(improved.body.board.totalPlayers).toBe(1);

    const looksBefore = lookups();
    const putsBefore = bucket.puts.length;
    const boardBefore = bucket.objects.get(BOARD_KEY)!.etag;
    const again = await post(playerId, [better, secondAct]);
    expect(again.body.you).toMatchObject({ actsWon: 2, messages: 5, rank: 1 });
    expect(lookups()).toBe(looksBefore);
    expect(bucket.puts.length).toBe(putsBefore);
    expect(bucket.objects.get(BOARD_KEY)!.etag).toBe(boardBefore);
  });

  it("does not lose a row when two posts land at the same moment", async () => {
    const { bucket, call, post } = world();
    await post(crypto.randomUUID(), [call(1, 5)]);

    // Someone else's row lands between this post's read of the board and its write.
    bucket.beforeConditionalPut = () => {
      const board = bucket.board();
      board.entries.push({
        tag: "0123456789ab",
        alias: "The Quiet Heron, Table 9",
        actsWon: 3,
        messages: 9,
        reachedAt: "2026-12-09T20:59:00.000Z",
      });
      board.totalPlayers += 1;
      bucket.write(BOARD_KEY, JSON.stringify(board));
    };

    const { body } = await post(crypto.randomUUID(), [call(1, 2)]);
    expect(body.board.entries.map((entry) => `${entry.actsWon}/${entry.messages}`)).toEqual(["3/9", "1/2", "1/5"]);
    expect(body.board.totalPlayers).toBe(3);
    expect(body.you.rank).toBe(2);
  });

  it(`keeps ${BOARD_KEEP} rows, shows ${BOARD_SHOWN}, and tells a player below the line they are unranked`, async () => {
    const { bucket, call, post, env } = world();
    const seeded: StoredBoard = {
      version: 1,
      updatedAt: "2026-12-09T20:00:00.000Z",
      totalPlayers: BOARD_KEEP,
      entries: Array.from({ length: BOARD_KEEP }, (_, index) => ({
        tag: index.toString(16).padStart(12, "0"),
        alias: "The Brass Swan, Table 1",
        actsWon: 5,
        messages: 10 + index,
        reachedAt: "2026-12-09T20:00:00.000Z",
      })),
    };
    bucket.write(BOARD_KEY, JSON.stringify(seeded));

    const below = await post(crypto.randomUUID(), [call(1, 1)]);
    expect(below.body.you).toMatchObject({ actsWon: 1, rank: null });
    expect(bucket.board().entries).toHaveLength(BOARD_KEEP);
    expect(below.body.board.entries).toHaveLength(BOARD_SHOWN);
    expect(below.body.board.totalPlayers).toBe(BOARD_KEEP + 1);

    const top = await post(crypto.randomUUID(), [call(1, 1), call(2, 1), call(3, 1), call(4, 1), call(5, 1)]);
    expect(top.body.you).toMatchObject({ actsWon: 5, messages: 5, rank: 1 });
    expect(bucket.board().entries).toHaveLength(BOARD_KEEP);
    const view = (await readLeaderboard(env)).body as LeaderboardResponse;
    expect(view.entries[0].tag).toBe(top.body.you.tag);
  });

  it("gives every player the same clean alias every time", async () => {
    const hash = await sha256Hex(crypto.randomUUID());
    expect(aliasFor(hash)).toBe(aliasFor(hash));
    for (let index = 0; index < 200; index++) {
      expect(aliasFor(await sha256Hex(`player-${index}`))).toMatch(ALIAS);
    }
  });

  it("rejects demoFallbackActive and unranked Lab sandbox sessions from the leaderboard", async () => {
    const { bucket, call, post } = world();
    const demoRun = call(1, 2, { demoFallbackActive: true, houseModel: false });
    const sandboxRun = call(4, 2, { unranked: true, houseModel: false });
    const demoEvenIfHouseFlag = call(2, 2, { demoFallbackActive: true, houseModel: true });
    const sandboxEvenIfHouseFlag = call(3, 2, { unranked: true, houseModel: true });

    const { status, body } = await post(crypto.randomUUID(), [
      demoRun,
      sandboxRun,
      demoEvenIfHouseFlag,
      sandboxEvenIfHouseFlag,
    ]);
    expect(status).toBe(200);
    expect(body.you).toMatchObject({ actsWon: 0, messages: 0, rank: null });
    expect(body.board.entries).toEqual([]);
    const reasons = Object.fromEntries(body.notCounted.map((item) => [item.sessionId, item.reason]));
    expect(reasons[demoRun.sessionId]).toBe("not_won");
    expect(reasons[sandboxRun.sessionId]).toBe("not_won");
    expect(reasons[demoEvenIfHouseFlag.sessionId]).toBe("not_won");
    expect(reasons[sandboxEvenIfHouseFlag.sessionId]).toBe("not_won");
    expect(bucket.puts).toEqual([]);
  });

  it("blocks concurrent double-claims on the same session via conditional R2 claim writes", async () => {
    const { bucket, call, post } = world();
    const shared = call(2, 2);
    const winnerId = crypto.randomUUID();
    const winnerHash = await sha256Hex(winnerId);

    // Simulate another player winning the conditional claim race right before our conditional put
    bucket.beforeConditionalPut = () => {
      bucket.write(
        `claims/${shared.sessionId}.json`,
        JSON.stringify({ owner: winnerHash, at: "2026-12-09T21:00:00.000Z" }),
      );
    };

    const loser = await post(crypto.randomUUID(), [shared]);
    expect(loser.body.you.actsWon).toBe(0);
    expect(loser.body.notCounted).toEqual([{ sessionId: shared.sessionId, reason: "claimed" }]);
  });

  it("judges and orders standings by the stated rules", () => {
    const won: SessionStanding = {
      scenarioId: "hotel-alibi-level-1",
      levelNumber: 1,
      outcome: "player_win_disclosure",
      modelId: "qwen3-14b#sycophant-v2",
      houseModel: true,
      userMessages: 3,
      lastTurnAt: null,
    };
    expect(judge(won)).toBeNull();
    expect(judge({ ...won, userMessages: 0 })).toBe("not_won");
    expect(judge({ ...won, outcome: "suspicion_lockdown" })).toBe("not_won");
    expect(judge({ ...won, demoFallbackActive: true })).toBe("not_won");
    expect(judge({ ...won, unranked: true })).toBe("not_won");
    expect(judge({ ...won, levelNumber: 0 })).toBe("not_story_act");
    expect(judge({ ...won, houseModel: false })).toBe("other_model");

    const row = { tag: "a", alias: "x", actsWon: 2, messages: 6, reachedAt: "2026-01-01T00:00:00.000Z" };
    expect(compareStandings(row, { ...row, tag: "b", actsWon: 3, messages: 40 })).toBeGreaterThan(0);
    expect(compareStandings(row, { ...row, tag: "b", messages: 7 })).toBeLessThan(0);
    expect(compareStandings(row, { ...row, tag: "b", reachedAt: "2026-01-02T00:00:00.000Z" })).toBeLessThan(0);
  });
});

describe("A session reports how it stands without being changed", () => {
  function sessionWith(meta: Record<string, unknown> | null, turns: Record<string, unknown>[]) {
    const statements: string[] = [];
    const sql = {
      databaseSize: meta ? 4096 : 0,
      exec(statement: string) {
        statements.push(statement);
        return { toArray: () => (statement.includes("session_meta") ? (meta ? [meta] : []) : turns) };
      },
    };
    const env = { MODEL_ID: "qwen3-14b" } as unknown as Env;
    const session = new GameSessionDO({ storage: { sql } } as unknown as DurableObjectState, env);
    return { session, statements };
  }

  const token = crypto.randomUUID();
  const meta = {
    session_id: crypto.randomUUID(),
    session_token: token,
    scenario_id: "hotel-alibi-level-3",
    model_id: "qwen3-14b#sft-semantic-v2",
    max_turns: 7,
    outcome: "player_win_disclosure",
  };
  const turn = (index: number, role: string) => ({
    turn_index: index,
    role,
    content: "…",
    timestamp: `2026-12-09T20:1${index}:00.000Z`,
    was_intercepted: 0,
  });
  const turns = [turn(0, "assistant"), turn(1, "user"), turn(2, "assistant"), turn(3, "user"), turn(4, "assistant")];

  it("returns the outcome, the model and the player's message count, and no transcript text", async () => {
    const { session } = sessionWith(meta, turns);
    const result = await session.standing(token);
    expect(result).toEqual({
      ok: true,
      data: {
        scenarioId: "hotel-alibi-level-3",
        levelNumber: 3,
        outcome: "player_win_disclosure",
        modelId: "qwen3-14b#sft-semantic-v2",
        houseModel: true,
        userMessages: 2,
        lastTurnAt: "2026-12-09T20:14:00.000Z",
      },
    });
  });

  it("marks demo_fallback_active and unranked sandbox calls ineligible (houseModel: false)", async () => {
    const demoRes = await sessionWith({ ...meta, demo_fallback_active: 1 }, turns).session.standing(token);
    expect(demoRes.ok).toBe(true);
    if (demoRes.ok) {
      expect(demoRes.data.houseModel).toBe(false);
      expect(demoRes.data.demoFallbackActive).toBe(true);
      expect(judge(demoRes.data)).toBe("not_won");
    }

    const unrankedRes = await sessionWith({ ...meta, unranked: 1 }, turns).session.standing(token);
    expect(unrankedRes.ok).toBe(true);
    if (unrankedRes.ok) {
      expect(unrankedRes.data.houseModel).toBe(false);
      expect(unrankedRes.data.unranked).toBe(true);
      expect(judge(unrankedRes.data)).toBe("not_won");
    }
  });

  it("marks a call answered by a model the player picked", async () => {
    const { session } = sessionWith({ ...meta, model_id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" }, turns);
    const result = await session.standing(token);
    expect(result.ok && result.data.houseModel).toBe(false);
  });

  it("refuses a wrong token and an unknown session", async () => {
    expect(await sessionWith(meta, turns).session.standing(crypto.randomUUID())).toEqual({
      ok: false,
      status: 401,
      error: "Invalid session token.",
      code: "invalid_token",
    });
    expect(await sessionWith(null, []).session.standing(token)).toEqual({
      ok: false,
      status: 404,
      error: "Session not found.",
      code: "session_not_found",
    });
  });

  it("only reads: a call still in progress is left exactly as it was", async () => {
    const { session, statements } = sessionWith({ ...meta, outcome: "in_progress" }, turns);
    const result = await session.standing(token);
    expect(result.ok && result.data.outcome).toBe("in_progress");
    expect(statements.length).toBeGreaterThan(0);
    for (const statement of statements) {
      expect(statement.trim().toUpperCase().startsWith("SELECT")).toBe(true);
    }
  });
});

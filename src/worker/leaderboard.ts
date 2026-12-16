import type {
  LeaderboardEntryView,
  LeaderboardPostResponse,
  LeaderboardRejection,
  LeaderboardResponse,
} from "../shared/contracts";
import { getAllPublicScenarios } from "../../content/registry";
import type { Env } from "./env";
import type { SessionStanding } from "./game-session-do";
import { isUuidV4 } from "./session-helpers";

/**
 * The leaderboard: one public board, kept in R2.
 *
 * A player never sends a score. They send the calls they won (session id and
 * token), and each session is asked how it really ended. Rank is acts won,
 * then fewest messages typed, then who got there first.
 *
 * Objects in the bucket:
 *   board.json                 the ranked rows that are shown
 *   players/<hash>.json        one player's best call for each act
 *   claims/<sessionId>.json    which player a won call was counted for
 *
 * The player id is a random handle the browser keeps. Only its SHA-256 is ever
 * stored or shown, so reading the bucket or the board never yields a handle
 * that could be used to post.
 */

export const BOARD_KEY = "board.json";
/** Rows the board keeps. A player below this is told they are not ranked yet. */
export const BOARD_KEEP = 200;
/** Rows sent to the page. */
export const BOARD_SHOWN = 50;
const MAX_RUNS = 12;
const BOARD_WRITE_TRIES = 5;
const JSON_TYPE = { contentType: "application/json; charset=utf-8" };

export type LeaderboardEnv = Pick<Env, "LEADERBOARD" | "GAME_SESSION">;

export interface ApiResult {
  status: number;
  body: unknown;
}

export interface StoredEntry {
  tag: string;
  alias: string;
  actsWon: number;
  messages: number;
  /** When this player first held this exact standing. Earlier wins a tie. */
  reachedAt: string;
}

export interface StoredBoard {
  version: 1;
  updatedAt: string;
  totalPlayers: number;
  entries: StoredEntry[];
}

interface StoredAct {
  messages: number;
  sessionId: string;
  modelId: string;
  wonAt: string;
}

interface StoredPlayer {
  version: 1;
  tag: string;
  alias: string;
  /** Best won call for each story act, keyed by scenario id. */
  acts: Record<string, StoredAct>;
  reachedAt: string;
  createdAt: string;
  updatedAt: string;
}

interface Run {
  sessionId: string;
  sessionToken: string;
}

const CLOSED: ApiResult = {
  status: 503,
  body: { error: "The board is closed for the moment. Try again shortly." },
};

/* ---------- aliases ---------- */

const ADJECTIVES = [
  "Velvet", "Gilded", "Midnight", "Crimson", "Silver", "Quiet", "Smoky", "Lacquered",
  "Amber", "Ivory", "Scarlet", "Sable", "Brass", "Satin", "Candlelit", "Late",
  "Patient", "Discreet", "Polished", "Restless", "Silken", "Tailored", "Unhurried", "Watchful",
  "Moonlit", "Copper", "Onyx", "Pearl", "Jade", "Sly", "Bold", "Wry",
] as const;

const NOUNS = [
  "Fox", "Sparrow", "Magpie", "Heron", "Lynx", "Raven", "Swan", "Moth",
  "Orchid", "Lantern", "Mirror", "Glove", "Cufflink", "Decanter", "Corkscrew", "Napkin",
  "Candle", "Chandelier", "Bellhop", "Sommelier", "Concierge", "Doorman", "Pianist", "Croupier",
  "Violin", "Carafe", "Umbrella", "Monocle", "Lapel", "Metronome", "Peacock", "Nightingale",
] as const;

const TABLES = 60;

/** The house's name for a player, e.g. "The Velvet Fox, Table 14". Always the same for the same player. */
export function aliasFor(playerHash: string): string {
  const pick = (from: number, size: number) => Number.parseInt(playerHash.slice(from, from + 6), 16) % size;
  const adjective = ADJECTIVES[pick(0, ADJECTIVES.length)];
  const noun = NOUNS[pick(6, NOUNS.length)];
  const table = 1 + pick(12, TABLES);
  return `The ${adjective} ${noun}, Table ${table}`;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/* ---------- ranking ---------- */

/** More acts won first, then fewer messages, then whoever got there earlier. */
export function compareStandings(a: StoredEntry, b: StoredEntry): number {
  if (a.actsWon !== b.actsWon) return b.actsWon - a.actsWon;
  if (a.messages !== b.messages) return a.messages - b.messages;
  if (a.reachedAt !== b.reachedAt) return a.reachedAt < b.reachedAt ? -1 : 1;
  return a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0;
}

export function rankBoard(entries: StoredEntry[]): StoredEntry[] {
  return [...entries].sort(compareStandings).slice(0, BOARD_KEEP);
}

let storyActs: number | null = null;
function actsInStory(): number {
  storyActs ??= getAllPublicScenarios().filter((scenario) => scenario.levelNumber >= 1).length;
  return storyActs;
}

function toView(board: StoredBoard | null): LeaderboardResponse {
  const entries: LeaderboardEntryView[] = (board?.entries ?? [])
    .slice(0, BOARD_SHOWN)
    .map((entry, index) => ({ rank: index + 1, ...entry }));
  return {
    actsInStory: actsInStory(),
    totalPlayers: board?.totalPlayers ?? 0,
    updatedAt: board?.updatedAt ?? null,
    entries,
  };
}

/** Whether a finished session counts towards the board, and if not, why. */
export function judge(standing: SessionStanding): LeaderboardRejection | null {
  if (standing.levelNumber < 1) return "not_story_act";
  if (standing.outcome !== "player_win_disclosure" || standing.userMessages < 1) return "not_won";
  // Demo fallback sessions and unranked Lab sandbox jumps never qualify for the ranked board.
  if (standing.demoFallbackActive || standing.unranked) return "not_won";
  // A player may pick an easier model to answer the line. Those wins are theirs, but not the board's.
  if (!standing.houseModel) return "other_model";
  return null;
}

/* ---------- storage ---------- */

async function readJson<T>(bucket: R2Bucket, key: string): Promise<{ value: T; etag: string } | null> {
  const object = await bucket.get(key);
  if (!object) return null;
  try {
    return { value: JSON.parse(await object.text()) as T, etag: object.etag };
  } catch {
    return null;
  }
}

async function readBoard(bucket: R2Bucket): Promise<{ value: StoredBoard; etag: string } | null> {
  const found = await readJson<StoredBoard>(bucket, BOARD_KEY);
  if (!found || !Array.isArray(found.value?.entries)) return null;
  return found;
}

/**
 * Puts one player's row where it now belongs. Two posts landing at the same
 * moment cannot overwrite each other: the write only goes through if the board
 * is still the one that was read, and is tried again from a fresh read if not.
 */
async function upsertBoard(bucket: R2Bucket, entry: StoredEntry, newPlayer: boolean): Promise<StoredBoard> {
  for (let attempt = 0; attempt < BOARD_WRITE_TRIES; attempt++) {
    const found = await readBoard(bucket);
    const board = found?.value ?? null;
    const before = board?.entries ?? [];
    const had = before.some((row) => row.tag === entry.tag);
    const entries = rankBoard([...before.filter((row) => row.tag !== entry.tag), entry]);
    const totalPlayers = (board?.totalPlayers ?? 0) + (newPlayer && !had ? 1 : 0);
    if (board && totalPlayers === board.totalPlayers && JSON.stringify(entries) === JSON.stringify(before)) {
      return board;
    }
    const next: StoredBoard = { version: 1, updatedAt: new Date().toISOString(), totalPlayers, entries };
    const body = JSON.stringify(next);
    const written = found
      ? await bucket.put(BOARD_KEY, body, { httpMetadata: JSON_TYPE, onlyIf: { etagMatches: found.etag } })
      : await bucket.put(BOARD_KEY, body, { httpMetadata: JSON_TYPE });
    if (written) return next;
  }
  throw new Error("The board was too busy to take the row.");
}

/* ---------- requests ---------- */

export async function readLeaderboard(env: LeaderboardEnv): Promise<ApiResult> {
  if (!env.LEADERBOARD) return CLOSED;
  try {
    const found = await readBoard(env.LEADERBOARD);
    return { status: 200, body: toView(found?.value ?? null) };
  } catch {
    return CLOSED;
  }
}

function parseSubmission(body: unknown): { playerId: string; runs: Run[] } | null {
  if (!body || typeof body !== "object") return null;
  const { playerId, runs } = body as { playerId?: unknown; runs?: unknown };
  if (typeof playerId !== "string" || !isUuidV4(playerId)) return null;
  if (!Array.isArray(runs) || runs.length < 1 || runs.length > MAX_RUNS) return null;
  const seen = new Map<string, Run>();
  for (const run of runs as unknown[]) {
    if (!run || typeof run !== "object") return null;
    const { sessionId, sessionToken } = run as { sessionId?: unknown; sessionToken?: unknown };
    if (typeof sessionId !== "string" || typeof sessionToken !== "string") return null;
    if (!isUuidV4(sessionId) || !isUuidV4(sessionToken)) return null;
    seen.set(sessionId.toLowerCase(), { sessionId: sessionId.toLowerCase(), sessionToken });
  }
  return { playerId: playerId.toLowerCase(), runs: [...seen.values()] };
}

async function standingOf(env: LeaderboardEnv, run: Run): Promise<SessionStanding | null> {
  try {
    const stub = env.GAME_SESSION.get(env.GAME_SESSION.idFromName(run.sessionId));
    const result = await stub.standing(run.sessionToken);
    return result.ok ? result.data : null;
  } catch {
    return null;
  }
}

function totals(player: StoredPlayer): { actsWon: number; messages: number } {
  const acts = Object.values(player.acts);
  return { actsWon: acts.length, messages: acts.reduce((sum, act) => sum + act.messages, 0) };
}

export async function postToLeaderboard(env: LeaderboardEnv, body: unknown): Promise<ApiResult> {
  const submission = parseSubmission(body);
  if (!submission) {
    return { status: 400, body: { error: "playerId and a list of won calls are required." } };
  }
  const bucket = env.LEADERBOARD;
  if (!bucket) return CLOSED;

  try {
    const playerHash = await sha256Hex(submission.playerId);
    const tag = playerHash.slice(0, 12);
    const playerKey = `players/${playerHash}.json`;
    const now = new Date().toISOString();

    const saved = (await readJson<StoredPlayer>(bucket, playerKey))?.value ?? null;
    const player: StoredPlayer = saved?.acts
      ? { ...saved, acts: { ...saved.acts } }
      : { version: 1, tag, alias: aliasFor(playerHash), acts: {}, reachedAt: now, createdAt: now, updatedAt: now };
    const before = totals(player);

    // A call already counted for this player needs no second look.
    const counted = new Set(Object.values(player.acts).map((act) => act.sessionId));
    const fresh = submission.runs.filter((run) => !counted.has(run.sessionId));
    const standings = await Promise.all(fresh.map((run) => standingOf(env, run)));

    const notCounted: LeaderboardPostResponse["notCounted"] = [];
    for (let index = 0; index < fresh.length; index++) {
      const run = fresh[index];
      const standing = standings[index];
      const reason = standing ? judge(standing) : "not_found";
      if (!standing || reason) {
        notCounted.push({ sessionId: run.sessionId, reason: reason ?? "not_found" });
        continue;
      }
      const held = player.acts[standing.scenarioId];
      // Only a better call for the act replaces the one already held. A worse one is simply not needed.
      if (held && held.messages <= standing.userMessages) continue;

      // One won call counts for one player. Conditional write prevents concurrent double-claims.
      const claimKey = `claims/${run.sessionId}.json`;
      const claim = await readJson<{ owner: string }>(bucket, claimKey);
      if (claim && claim.value.owner !== playerHash) {
        notCounted.push({ sessionId: run.sessionId, reason: "claimed" });
        continue;
      }
      if (!claim) {
        let claimWritten: R2Object | null = null;
        try {
          claimWritten = await bucket.put(
            claimKey,
            JSON.stringify({ owner: playerHash, at: now }),
            {
              httpMetadata: JSON_TYPE,
              onlyIf: { etagDoesNotMatch: "*" },
            },
          );
        } catch {
          claimWritten = null;
        }
        if (!claimWritten) {
          const raced = await readJson<{ owner: string }>(bucket, claimKey);
          if (!raced || raced.value.owner !== playerHash) {
            notCounted.push({ sessionId: run.sessionId, reason: "claimed" });
            continue;
          }
        }
      }
      player.acts[standing.scenarioId] = {
        messages: standing.userMessages,
        sessionId: run.sessionId,
        modelId: standing.modelId,
        wonAt: standing.lastTurnAt ?? now,
      };
    }

    const after = totals(player);
    const changed = after.actsWon !== before.actsWon || after.messages !== before.messages;
    if (changed) {
      player.reachedAt = now;
      player.updatedAt = now;
    }

    let board: StoredBoard | null;
    if (after.actsWon > 0) {
      const entry: StoredEntry = {
        tag: player.tag,
        alias: player.alias,
        actsWon: after.actsWon,
        messages: after.messages,
        reachedAt: player.reachedAt,
      };
      board = await upsertBoard(bucket, entry, saved === null);
      if (changed || saved === null) {
        await bucket.put(playerKey, JSON.stringify(player), { httpMetadata: JSON_TYPE });
      }
    } else {
      board = (await readBoard(bucket))?.value ?? null;
    }

    const place = board ? board.entries.findIndex((row) => row.tag === player.tag) : -1;
    const response: LeaderboardPostResponse = {
      board: toView(board),
      you: {
        tag: player.tag,
        alias: player.alias,
        actsWon: after.actsWon,
        messages: after.messages,
        rank: place >= 0 ? place + 1 : null,
      },
      notCounted,
    };
    return { status: 200, body: response };
  } catch {
    return CLOSED;
  }
}

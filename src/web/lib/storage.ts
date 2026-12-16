import type { ScenariosListResponse, SessionStateResponse, SuspicionTier } from "../../shared/contracts";
import type { Marks } from "./copy";

const GATE_KEY = "alibi.gate.v1";
const TRAIL_KEY = "alibi.trail.v1";
const PROGRESS_KEY = "alibi.progress.v1";
const SHIFT_KEY = "alibi.shift.v1";
const ACTIVE_SHIFT_KEY = "alibi.shift.v2";
const SHIFT_WRITER_KEY = "alibi.shift.writing";
const CATALOG_KEY = "alibi.catalog.v1";
const PLAYER_KEY = "alibi.player.v1";
const CAMPAIGN = "alibi.campaign.v1";
/** Controls that have already introduced themselves to this player. lib/taught.ts reads and writes it. */
export const SEEN_KEY = "alibi.seen.v1";
/** Teaching notes this player has already been shown. lib/taught.ts reads and writes it. */
export const TAUGHT_KEY = "alibi.taught.v1";
/** The player's settings (how replies are shown). lib/prefs.ts reads and writes it. "Start over" keeps it. */
export const PREFS_KEY = "alibi.prefs.v1";

// A denied write still lasts for this visit. If another tab changes the underlying
// value, its newer save takes precedence over our in-memory copy.
let storageBlocked = false;
const fallback = new Map<string, { base: string | null; value: string | null }>();

function durable(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    storageBlocked = true;
    return null;
  }
}

function raw(key: string): string | null {
  const stored = durable(key);
  const memory = fallback.get(key);
  if (memory?.base === stored) return memory.value;
  fallback.delete(key);
  return stored;
}

function parse<T>(text: string | null): T | null {
  try {
    return text ? JSON.parse(text) as T : null;
  } catch {
    return null;
  }
}

function read<T>(key: string): T | null {
  return parse<T>(raw(key));
}

/** Lock only the commit, never a network request. Synchronous edits still check the device. */
export async function withCampaignLock<T>(commit: () => T | Promise<T>): Promise<T> {
  let entered = false;
  try {
    const locks = globalThis.navigator?.locks;
    if (locks) {
      return await locks.request(CAMPAIGN, async () => {
        entered = true;
        return await commit();
      });
    }
  } catch (error) {
    // Storage-restricted frames can expose Web Locks but deny access to them.
    if (entered || (error as Error)?.name !== "SecurityError") throw error;
  }
  return await commit();
}

function write(key: string, value: unknown, guard?: () => boolean, canEvict = true): boolean {
  const text = value === null ? null : JSON.stringify(value);
  const base = durable(key);
  if (guard && !guard()) return false;
  // A previous win may still need the saved token on reload. Keep subsequent
  // calls in memory until their predecessor's proof has made it to disk.
  if (key === ACTIVE_SHIFT_KEY && base !== null && fallback.has(PROGRESS_KEY)) {
    fallback.set(key, { base, value: text });
    return false;
  }
  try {
    if (text === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, text);
    const stored = durable(key);
    if (stored === text) {
      fallback.delete(key);
      return true;
    }
    // Another tab won the race. Never shadow its save with a private copy.
    if (stored !== base) {
      fallback.delete(key);
      return false;
    }
  } catch (error) {
    if (canEvict && text !== null && key === PROGRESS_KEY && (error as Error)?.name === "QuotaExceededError") {
      if (guard && !guard()) return false;
      write(CATALOG_KEY, null);
      return write(key, value, guard, false);
    }
    // Private browsing or quota. Do not mistake a failed migration for a durable save.
  }
  if (!storageBlocked && listeners.size) queueMicrotask(() => dispatch("local"));
  storageBlocked = true;
  fallback.set(key, { base, value: text });
  return false;
}

function session(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

/* ---------- 21+ gate ---------- */

export function hasPassedGate(): boolean {
  return read<boolean>(GATE_KEY) === true;
}

export function rememberGate(): void {
  if (hasPassedGate()) return;
  write(GATE_KEY, true);
  notifyNight();
}

/** Explicitly withdraw confirmation. Leaving a call does not do this. */
export function forgetGate(): void {
  write(GATE_KEY, null);
  notifyNight();
}

/* ---------- The catalogue of acts (shown at once on a return visit, then refreshed) ---------- */

const STALE_TIME_LABELS = new Set([
  "8:15 PM · GROUND · TABLE 4",
  "9:10 PM · THIRD FLOOR · TABLE 9",
  "10:05 PM · SIXTH FLOOR · BOOTH 1",
]);

export function loadCatalog(): ScenariosListResponse | null {
  const value = read<ScenariosListResponse>(CATALOG_KEY);
  if (!value || !Array.isArray(value.scenarios) || value.scenarios.length === 0) return null;
  if (value.scenarios.some((scenario) => STALE_TIME_LABELS.has(scenario?.timeLabel))) return null;
  return value;
}

export function saveCatalog(catalog: ScenariosListResponse): void {
  write(CATALOG_KEY, catalog);
}

/* ---------- Case Board progress (survives the night) ---------- */

/** A won call, kept so it can be shown to the house when the player posts to the leaderboard. */
export interface WonCall {
  sessionId: string;
  sessionToken: string;
  /** Messages the player typed in it. */
  messages: number;
  /** Answered by the model the act is tuned for. Only these count on the leaderboard. */
  house: boolean;
}

export interface ClearedAct {
  clue: string;
  clearedAt: string;
  /** The player's best won call for this act. Acts cleared before the leaderboard existed have none. */
  call?: WonCall;
  /** The most recent win, when a different call still holds the best score. */
  lastWonSessionId?: string;
}

export type Progress = Record<string, ClearedAct>;

/** The optional deduction belongs to this night, including a retry after a reload. */
export type TrailState = "ready" | "retry" | "solved" | "missed" | "skipped";

export function loadTrail(): TrailState {
  const value = read<TrailState>(TRAIL_KEY);
  return value === "retry" || value === "solved" || value === "missed" || value === "skipped" ? value : "ready";
}

export function saveTrail(value: TrailState): void {
  write(TRAIL_KEY, value);
  notifyNight();
}

export function loadProgress(): Progress {
  const value = read<Progress & { campaignGen?: number }>(PROGRESS_KEY);
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  // Legacy saves have no stamp. A racing write from a wiped night must never
  // serve as proof of age, even before the writer has a chance to remove it.
  const { campaignGen, ...acts } = value;
  if (campaignGen !== undefined && campaignGen !== campaignGeneration()) return {};
  return Object.fromEntries(Object.entries(acts).filter(([, act]) =>
    act && typeof act.clue === "string" && typeof act.clearedAt === "string" && Number.isFinite(Date.parse(act.clearedAt))
  ));
}

/** The call worth keeping: one the leaderboard will count over one it will not, then the fewer messages. */
function betterCall(held: WonCall | undefined, fresh: WonCall | undefined): WonCall | undefined {
  if (!fresh) return held;
  if (!held) return fresh;
  if (held.house !== fresh.house) return held.house ? held : fresh;
  return fresh.messages < held.messages ? fresh : held;
}

function recordClear(expectedGen: number, scenarioId: string, clue: string, call?: WonCall, current: Progress = {}) {
  // Keep the earlier clues during this visit even when the browser refuses storage.
  const before = { ...current, ...loadProgress() };
  const best = betterCall(before[scenarioId]?.call, call);
  const next: Progress = {
    ...before,
    [scenarioId]: {
      clue, clearedAt: new Date().toISOString(), ...(best ? { call: best } : {}),
      ...(call && best?.sessionId !== call.sessionId ? { lastWonSessionId: call.sessionId } : {}),
    },
  };
  const stamped = { ...next, campaignGen: expectedGen };
  const persisted = write(PROGRESS_KEY, stamped, () => campaignGeneration() === expectedGen);
  if (campaignGeneration() !== expectedGen) {
    removeOwnWrite(PROGRESS_KEY, stamped);
    return null;
  }
  if (!persisted && raw(PROGRESS_KEY) !== JSON.stringify(stamped)) return null;
  notifyNight();
  return { progress: next, persisted };
}

export function saveCleared(scenarioId: string, clue: string, call?: WonCall, current: Progress = {}): Progress {
  const expectedGen = campaignGeneration();
  // A first standalone clear has no shift to tell Start over a campaign exists.
  if (!raw(PROGRESS_KEY) && !raw(ACTIVE_SHIFT_KEY)) loadPlayer();
  return recordClear(expectedGen, scenarioId, clue, call, current)?.progress ?? loadProgress();
}

/** Only retire the recovery token once the device can reload the win. */
export function commitWinAndClearShift(shift: ShiftSnapshot, clue: string, messages: number, house: boolean): Progress | null {
  if (!isCurrentShift(shift)) return null;
  const result = recordClear(shift.campaignGen ?? 0, shift.state.scenario.id, clue, {
    sessionId: shift.state.sessionId, sessionToken: shift.sessionToken, messages, house,
  });
  if (!result || !isCurrentShift(shift)) return null;
  const { progress, persisted } = result;
  if (persisted) return clearShift(shift) ? progress : null;
  // The call ended here. On reload the durable snapshot can still resume and retry the win.
  fallback.set(ACTIVE_SHIFT_KEY, { base: durable(ACTIVE_SHIFT_KEY), value: null });
  return progress;
}

/** A sibling tab has already retired this exact call, including on a slower replay. */
export function hasSharedWin(shift: ShiftSnapshot): boolean {
  if (!hasPassedGate() || !isCurrentShift(null) || shift.campaignGen !== campaignGeneration()) return false;
  const act = loadProgress()[shift.state.scenario.id];
  return (act?.lastWonSessionId ?? act?.call?.sessionId) === shift.state.sessionId;
}

/* ---------- Starting over ---------- */

/** There is a night to come back to: an act cleared, or a call still on the line on this device. */
export function hasNight(): boolean {
  return Object.keys(loadProgress()).length > 0 || loadShift() !== null;
}

/**
 * Forgets the night on this device: cleared acts, the call on the line, the
 * saved catalogue, the open doors, and what the game has already taught this
 * player. The next visit is a first visit.
 * Sound settings stay, and so do the player's other settings (lib/prefs.ts)
 * and the player's row on the leaderboard.
 */
export function startOver(): void {
  const hadLegacy = discardLegacy();
  // Fence writers before freeing the slot. A gate-only visit needs no handle.
  const held = read<Player>(PLAYER_KEY);
  const hadCampaign = hadLegacy || raw(ACTIVE_SHIFT_KEY) !== null || raw(PROGRESS_KEY) !== null ||
    durable(SHIFT_WRITER_KEY) !== null;
  const reset = held || hadCampaign
    ? { ...held, id: held?.id || newId(), campaignGen: generationOf(held) + 1 }
    : null;
  const fenced = !reset || write(PLAYER_KEY, reset);
  for (const key of [PROGRESS_KEY, TRAIL_KEY, CATALOG_KEY, SEEN_KEY, TAUGHT_KEY, ACTIVE_SHIFT_KEY, SHIFT_WRITER_KEY, GATE_KEY]) {
    write(key, null);
  }
  // A full store may only have room for the generation after the wipe.
  if (!fenced) write(PLAYER_KEY, reset);
  notifyNight("reset");
}

/* ---------- The player's place on the leaderboard ---------- */

export interface Player {
  /** A random handle made on this device. It is the only thing that can post for this player. */
  id: string;
  /** Given by the house the first time the player posts. */
  alias?: string;
  /** The public mark of the player's row on the board. */
  tag?: string;
  /** Calls already shown to the house, so the page knows when there is something new to post. */
  posted?: string[];
  campaignGen?: number;
}

export function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function generationOf(player: Player | null): number {
  const gen = player?.campaignGen ?? 0;
  return Number.isSafeInteger(gen) && gen >= 0 ? gen : 0;
}

/** Read through to the device, even before a reset notification arrives. */
export function campaignGeneration(): number {
  return generationOf(read<Player>(PLAYER_KEY));
}

function removeOwnWrite(key: string, value: unknown): void {
  const text = JSON.stringify(value);
  if (fallback.get(key)?.value === text) fallback.delete(key);
  if (durable(key) === text) write(key, null, () => durable(key) === text);
}

export function loadPlayer(): Player {
  const saved = read<Player>(PLAYER_KEY);
  if (saved && typeof saved.id === "string" && saved.id.length > 0) return saved;
  const player = { id: newId() };
  write(PLAYER_KEY, player);
  return player;
}

export function savePlayer(next: Player): void {
  // A leaderboard post started before Start over cannot roll the generation back.
  write(PLAYER_KEY, { ...next, campaignGen: campaignGeneration() });
}

/* ---------- The live shift (survives a reload) ---------- */

export interface PendingTurn {
  clientTurnId: string;
  text: string;
  baseTurnCount: number;
}

export interface ShiftSnapshot {
  revision: number;
  writerNonce?: string;
  campaignGen?: number;
  draft?: string;
  pendingTurn?: PendingTurn;
  trailPicks?: string[];
  state: SessionStateResponse;
  sessionToken: string;
  suspicionPeak: number;
  /** Ids of the desk papers read in this call. */
  inspected: string[];
  /** What each reply changed, keyed by its index in `state.turns`. */
  marks: Marks;
  /** Older saves may include marked sentences. Ignore them on restore. */
  flags?: unknown[];
  /** False when the player picked the model that answers. Such a win is not counted on the leaderboard. */
  house?: boolean;
}

const uuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const hotelIds = Array.from({ length: 5 }, (_, i) => `hotel-alibi-level-${i + 1}`);
const strings = (items: unknown): string[] => Array.isArray(items) ? items.filter((item) => typeof item === "string") : [];

type ShiftInput = Omit<ShiftSnapshot, "revision"> & { revision?: number };

function validateShift(snap: ShiftInput | null): ShiftSnapshot | null {
  if (!snap || !uuid(snap.state?.sessionId) || !uuid(snap.sessionToken)) return null;
  const { sessionToken: _duplicate, ...state } = snap.state;
  if (state.outcome !== undefined && state.outcome !== "in_progress") return null;
  if (!Array.isArray(state.turns) || !state.turns.every((turn, index) =>
    turn && turn.turnIndex === index && (turn.role === "assistant" || turn.role === "user") &&
    typeof turn.content === "string" && typeof turn.timestamp === "string" && typeof turn.wasIntercepted === "boolean"
  )) return null;
  const { scenario, suspicion } = state;
  // Minimal pre-release snapshots lacked the outcome and scenario. Never offer those as playable calls.
  if (state.outcome !== undefined || scenario || suspicion) {
    if (!scenario || !Number.isSafeInteger(scenario.levelNumber) ||
        !hotelIds.includes(scenario.id) || scenario.id !== hotelIds[scenario.levelNumber - 1] ||
        typeof scenario.title !== "string" || !Number.isSafeInteger(state.turnsRemaining) || state.turnsRemaining < 0 ||
        !suspicion || typeof suspicion.enabled !== "boolean" || !Number.isFinite(suspicion.delta) ||
        !Number.isFinite(suspicion.score) || suspicion.score < 0 || suspicion.score > 100 ||
        !["calm", "wary", "guarded", "lockdown"].includes(suspicion.tier)) return null;
    state.outcome = "in_progress";
  }
  const revision = snap.revision ?? 0;
  if (!Number.isSafeInteger(revision) || revision < 0) return null;
  const campaignGen = snap.campaignGen ?? 0;
  if (!Number.isSafeInteger(campaignGen) || campaignGen < 0) return null;
  const pending = snap.pendingTurn;
  return {
    state,
    revision,
    ...(uuid(snap.writerNonce) ? { writerNonce: snap.writerNonce } : {}),
    campaignGen,
    sessionToken: snap.sessionToken,
    suspicionPeak: Number.isFinite(snap.suspicionPeak) ? snap.suspicionPeak : 0,
    inspected: strings(snap.inspected),
    marks: snap.marks && typeof snap.marks === "object" ? snap.marks : {},
    house: snap.house !== false,
    ...(typeof snap.draft === "string" ? { draft: snap.draft } : {}),
    ...(pending && uuid(pending.clientTurnId) && typeof pending.text === "string" && pending.text.trim() &&
        pending.text.length <= 480 && pending.baseTurnCount === state.turns.length ? { pendingTurn: pending } : {}),
    ...(Array.isArray(snap.trailPicks) ? { trailPicks: strings(snap.trailPicks).slice(0, 3) } : {}),
  };
}

function discardLegacy(): boolean {
  try {
    const store = session();
    if (store?.getItem(SHIFT_KEY) == null) return false;
    store.removeItem(SHIFT_KEY);
    return true;
  } catch {
    // Session storage may be unavailable independently of device storage.
    return false;
  }
}

export function loadShift(allowLegacy = true): ShiftSnapshot | null {
  const text = raw(ACTIVE_SHIFT_KEY);
  if (text !== null) {
    const saved = validateShift(parse(text));
    // A v2 save made in another tab also supersedes this tab's v1 copy.
    // Never re-import that copy after the shared call ends or gets wiped.
    if (!fallback.has(ACTIVE_SHIFT_KEY)) discardLegacy();
    if (saved && saved.campaignGen === campaignGeneration()) return saved;
    if (raw(ACTIVE_SHIFT_KEY) === text) write(ACTIVE_SHIFT_KEY, null);
    return null;
  }

  // A v1 call predates every reset generation. This also covers tabs that
  // missed both the storage event and the broadcast while on another page.
  if (campaignGeneration() !== 0) {
    discardLegacy();
    return null;
  }
  if (!allowLegacy) return null;
  let legacy: string | null;
  try {
    legacy = session()?.getItem(SHIFT_KEY) ?? null;
  } catch {
    return null;
  }
  if (!legacy) return null;
  const saved = validateShift(parse(legacy));
  if (!saved) {
    discardLegacy();
    return null;
  }
  return saveShift(saved, null);
}

/** Compare with the device on every write, even before a storage event has reached this tab. */
export function isCurrentShift(expected: ShiftSnapshot | null): boolean {
  const current = validateShift(read(ACTIVE_SHIFT_KEY));
  if (!expected || !current) return expected === current;
  return current.state.sessionId === expected.state.sessionId && current.sessionToken === expected.sessionToken &&
    current.writerNonce === expected.writerNonce &&
    current.revision === expected.revision && current.campaignGen === (expected.campaignGen ?? 0) &&
    current.campaignGen === campaignGeneration();
}

// A synchronous draft cannot wait for Web Locks. Mark the narrow gap between
// compare and set. If a second tab commits entirely inside that gap, it leaves
// its winning value for the interrupted writer to put back. Normally only a
// nonce is stored, and only for the duration of the synchronous write.
interface ShiftWriter {
  nonce: string;
  winner?: ShiftSnapshot;
}

function shiftWriter(): ShiftWriter | null {
  const marker = parse<ShiftWriter>(durable(SHIFT_WRITER_KEY));
  return marker && uuid(marker.nonce) ? marker : null;
}

function markWriter(marker: ShiftWriter | null): boolean {
  try {
    if (marker === null) window.localStorage.removeItem(SHIFT_WRITER_KEY);
    else window.localStorage.setItem(SHIFT_WRITER_KEY, JSON.stringify(marker));
    return true;
  } catch {
    // Quota or private browsing: the main write still has its own checks.
    return false;
  }
}

/** A new session can replace another only when the caller supplies the exact prior snapshot. */
export function saveShift(snapshot: ShiftInput, expected?: ShiftSnapshot | null): ShiftSnapshot | null {
  const next = validateShift(snapshot);
  if (!next) return null;
  const prior = expected === undefined ? (next.revision ? next : null) : expected;
  if (snapshot.campaignGen === undefined && !next.revision) next.campaignGen = campaignGeneration();
  const revision = Math.max(prior?.revision ?? 0, next.revision) + 1;
  const canWrite = () => next.campaignGen === campaignGeneration() && isCurrentShift(prior);
  if (!Number.isSafeInteger(revision) || !canWrite()) return null;
  const saved = { ...next, revision, writerNonce: newId() };
  const interrupted = shiftWriter();
  const marked = !interrupted && markWriter({ nonce: saved.writerNonce });
  try {
    const persisted = write(ACTIVE_SHIFT_KEY, saved, canWrite);
    if (saved.campaignGen !== campaignGeneration()) {
      removeOwnWrite(ACTIVE_SHIFT_KEY, saved);
      return null;
    }
    if (!isCurrentShift(saved)) return null;
    if (persisted) {
      const marker = shiftWriter();
      // clearShift also removes the marker. A draft typed as the other tab
      // retired the call must not put that call back on the Main Screen.
      if (marked && !marker) {
        removeOwnWrite(ACTIVE_SHIFT_KEY, saved);
        return null;
      }
      if (interrupted && marker?.nonce === interrupted.nonce) {
        markWriter({ nonce: interrupted.nonce, winner: saved });
      } else if (marker?.nonce === saved.writerNonce && marker.winner) {
        const winner = validateShift(marker.winner);
        if (winner && winner.campaignGen === saved.campaignGen && winner.revision >= revision &&
            winner.writerNonce !== saved.writerNonce) {
          write(ACTIVE_SHIFT_KEY, winner, () => isCurrentShift(saved));
          return null;
        }
      }
      discardLegacy();
    }
    notifyNight();
    return saved;
  } finally {
    if (marked && shiftWriter()?.nonce === saved.writerNonce) markWriter(null);
  }
}

export function clearShift(expected?: ShiftSnapshot): boolean {
  if (expected && !isCurrentShift(expected)) return false;
  discardLegacy();
  write(ACTIVE_SHIFT_KEY, null, expected ? () => isCurrentShift(expected) : undefined);
  if (raw(ACTIVE_SHIFT_KEY) !== null) return false;
  markWriter(null);
  notifyNight();
  return true;
}

export interface NightSummary {
  ageVerified: boolean;
  activeCall: {
    scenarioId: string;
    levelNumber: number;
    title: string;
    turnsRemaining: number;
    suspicionTier: SuspicionTier;
  } | null;
  clearedCount: number;
  nextActId: string | null;
  nextActNumber: number | null;
  storageBlocked: boolean;
}

export function loadNightSummary(): NightSummary {
  const generation = campaignGeneration();
  const progress = loadProgress();
  const clearedCount = hotelIds.filter((id) => Object.hasOwn(progress, id)).length;
  const verifiedProgress = clearedCount > 0 && !fallback.has(PROGRESS_KEY);
  // Reading the doors must not promote a tab-only legacy call into proof of age.
  const state = loadShift(hasPassedGate() || verifiedProgress)?.state;
  const scenario = state?.scenario;
  const activeCall = state && scenario ? {
    scenarioId: scenario.id,
    levelNumber: scenario.levelNumber,
    title: scenario.title,
    turnsRemaining: state.turnsRemaining,
    suspicionTier: state.suspicion.tier,
  } : null;
  // The first missing act is always unlocked: all its predecessors are cleared.
  const next = hotelIds.findIndex((id) => !Object.hasOwn(progress, id));
  if (!hasPassedGate() && (verifiedProgress || (activeCall && !fallback.has(ACTIVE_SHIFT_KEY))) &&
      generation === campaignGeneration()) rememberGate();
  return {
    ageVerified: hasPassedGate(),
    activeCall,
    clearedCount,
    nextActId: hotelIds[next] ?? null,
    nextActNumber: next < 0 ? null : next + 1,
    storageBlocked,
  };
}

type NightChange = "local" | "external" | "reset";
const listeners = new Set<(change: NightChange) => void>();
let channel: BroadcastChannel | undefined;

function dispatch(change: NightChange): void {
  for (const listener of listeners) listener(change);
}

// Only signal a change. Credentials, drafts and the transcript never go on the channel.
function notifyNight(change: "local" | "reset" = "local"): void {
  if (listeners.size) queueMicrotask(() => dispatch(change));
  try {
    channel?.postMessage(change === "reset" ? "reset" : "changed");
  } catch {
    // The storage event remains available.
  }
}

function externalChange(reset: boolean): void {
  if (reset) {
    discardLegacy();
    fallback.clear();
  }
  dispatch(reset ? "reset" : "external");
}

function storageChanged(event: StorageEvent): void {
  if (event.key === PLAYER_KEY) {
    if (generationOf(parse(event.oldValue)) !== generationOf(parse(event.newValue))) externalChange(true);
    return;
  }
  if (event.key === ACTIVE_SHIFT_KEY && event.newValue === null) discardLegacy();
  if (event.key === null || (event.key === GATE_KEY && event.newValue === null)) externalChange(true);
  else if ([ACTIVE_SHIFT_KEY, PROGRESS_KEY, TRAIL_KEY, GATE_KEY].includes(event.key)) externalChange(false);
}

export function subscribeNight(listener: (change: NightChange) => void): () => void {
  if (!listeners.size && typeof window !== "undefined") {
    window.addEventListener?.("storage", storageChanged);
    try {
      channel = new window.BroadcastChannel(CAMPAIGN);
      channel.onmessage = (event) => externalChange(event.data === "reset");
    } catch {
      // BroadcastChannel is optional.
    }
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && typeof window !== "undefined") {
      window.removeEventListener?.("storage", storageChanged);
      channel?.close();
      channel = undefined;
    }
  };
}

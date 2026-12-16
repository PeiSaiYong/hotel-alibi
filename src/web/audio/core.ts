/**
 * The small part of the sound system that the home page carries: what the
 * player chose, and the one AudioContext everything else plays through.
 *
 * The gate tries autoplay first. If the browser requires a gesture, the
 * first touch resumes the same context. The mixer, effects and music live
 * in the game's own files and wait for the context with whenUnlocked.
 */

export interface SoundSettings {
  on: boolean;
  /** Each level runs from 0 to 1. */
  music: number;
  effects: number;
  voice: number;
}

const KEY = "alibi.sound.v1";
const DEFAULTS: SoundSettings = { on: true, music: 0.7, effects: 0.8, voice: 1 };

function level(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
}

function load(): SoundSettings {
  let saved: Partial<SoundSettings> = {};
  try {
    saved = JSON.parse(window.localStorage.getItem(KEY) ?? "{}") as Partial<SoundSettings>;
  } catch {
    /* private mode, or nothing saved: the defaults stand */
  }
  let on = typeof saved.on === "boolean" ? saved.on : DEFAULTS.on;
  try {
    // A link ending in ?quiet opens the game silent, without changing the saved choice.
    if (new URLSearchParams(window.location.search).has("quiet")) on = false;
  } catch {
    /* no address to read */
  }
  return {
    on,
    music: level(saved.music, DEFAULTS.music),
    effects: level(saved.effects, DEFAULTS.effects),
    voice: level(saved.voice, DEFAULTS.voice),
  };
}

let settings: SoundSettings = typeof window === "undefined" ? DEFAULTS : load();
const listeners = new Set<() => void>();

export function soundSettings(): SoundSettings {
  return settings;
}

export function subscribeSound(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Changes and saves the player's sound choices. Call it from the click that asked for it. */
export function setSound(patch: Partial<SoundSettings>): void {
  settings = { ...settings, ...patch };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* the choice lasts for this visit only */
  }
  if (settings.on) unlockAudio();
  for (const listener of listeners) listener();
}

/* ---------- the context ---------- */

type ContextMaker = typeof AudioContext;

let context: AudioContext | null = null;
let stateWired = false;
let unlocked = false;
const waiting = new Set<(ctx: AudioContext) => void>();
const gestures = ["pointerdown", "pointerup", "touchend", "click", "keydown"] as const;
let armed = false;

function onGesture(event: Event): void {
  if (typeof Element !== "undefined" && event.target instanceof Element &&
      event.target.closest("[data-sfx='none'][aria-pressed='true']")) return;
  unlockAudio();
}

function armGestures(): void {
  if (armed || !settings.on || document.hidden) return;
  armed = true;
  for (const type of gestures) window.addEventListener(type, onGesture, { capture: true, passive: true });
}

/** A resume request can resolve before sound is actually available, especially on WebKit. */
function verify(): void {
  if (context?.state !== "running") {
    unlocked = false;
    armGestures();
    return;
  }
  if (unlocked || document.hidden || !settings.on) return;
  unlocked = true;
  for (const type of gestures) window.removeEventListener(type, onGesture, true);
  armed = false;
  const ready = context;
  const pending = [...waiting];
  waiting.clear();
  for (const use of pending) use(ready);
}

export function audioContext(): AudioContext | null {
  return unlocked && context?.state === "running" ? context : null;
}

/** Runs once, on verified unlock. A cancelled preload can withdraw its callback. */
export function whenUnlocked(use: (ctx: AudioContext) => void): () => void {
  const ctx = audioContext();
  if (ctx) use(ctx);
  else waiting.add(use);
  return () => waiting.delete(use);
}

function ensureContext(): AudioContext | null {
  if (!context) {
    const Maker: ContextMaker | undefined =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: ContextMaker }).webkitAudioContext;
    if (!Maker) return null;
    context = new Maker({ latencyHint: "interactive" });
    stateWired = false;
  }
  if (!stateWired) {
    context.addEventListener("statechange", verify);
    stateWired = true;
  }
  return context;
}

/** Try autoplay without the silent frame. A blocked resume can stay pending until a gesture. */
export function probeAudio(): void {
  if (!settings.on || typeof window === "undefined" || document.hidden || audioContext()) return;
  try {
    const ctx = ensureContext();
    if (!ctx) return;
    if (ctx.state !== "running") void ctx.resume().then(verify, verify);
    verify();
  } catch {
    verify();
  }
}

/** Both the silent frame and resume must be requested inside the gesture. */
export function unlockAudio(): void {
  if (!settings.on || typeof window === "undefined" || document.hidden || audioContext()) return;
  try {
    const ctx = ensureContext();
    if (!ctx) return;
    const frame = ctx.createBufferSource();
    frame.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    frame.connect(ctx.destination);
    frame.onended = () => frame.disconnect();
    frame.start();
    void ctx.resume().then(verify, verify);
    verify();
  } catch {
    // A later gesture may work even when the first was refused.
    verify();
  }
}

if (typeof window !== "undefined") {
  armGestures();
  document.addEventListener("visibilitychange", verify);
  window.addEventListener("pageshow", verify);
}

/**
 * One-shot effects by name. Each has a recipe made in code, and some also have
 * a recorded file, which is used once it has been fetched. No two plays are
 * quite alike: pitch and level drift a little each time.
 */
import { bufferNow, live, loadBuffer, playBuffer, strip, track, type Voice } from "./engine";
import { sound } from "./files";
import { RECIPE_TAIL, RECIPES, type SfxName } from "./synth";

export type { SfxName };

interface Entry {
  /** Recorded takes of this effect, by slot name. One is picked at random. */
  files?: string[];
  gain: number;
  /** How far the pitch may drift, as a fraction. */
  drift?: number;
  /** The same effect is not started twice within this many milliseconds. */
  gap?: number;
}

// Levels were set by playing each effect alone and measuring it against the music bed: small
// touches sit under the music, a stamp or a lockdown sits well over it.
const TABLE: Record<SfxName, Entry> = {
  tap: { gain: 0.5, drift: 0.08, gap: 45 },
  tab: { gain: 0.6, drift: 0.08, gap: 45 },
  open: { gain: 1.4, gap: 120 },
  close: { gain: 0.7, gap: 120 },
  send: { gain: 0.8, drift: 0.04 },
  receive: { gain: 0.9, drift: 0.02 },
  bell: { files: ["fx-bell"], gain: 0.55, drift: 0.02, gap: 120 },
  candle: { gain: 1.1, drift: 0.06 },
  match: { gain: 1.0, drift: 0.05 },
  paper: { gain: 1.1, drift: 0.07, gap: 80 },
  paperDown: { gain: 1.0, drift: 0.06, gap: 80 },
  glint: { gain: 1.25, drift: 0.04, gap: 80 },
  pencil: { gain: 2.0, drift: 0.08, gap: 60 },
  rub: { gain: 1.8, drift: 0.06, gap: 60 },
  tick: { gain: 1.4, drift: 0.05 },
  seal: { files: ["fx-seal"], gain: 0.75, drift: 0.04 },
  stamp: { gain: 0.6, drift: 0.04, gap: 150 },
  heat: { gain: 0.8 },
  lockdown: { gain: 0.7 },
  dead: { gain: 0.9 },
  pickup: { gain: 0.7, drift: 0.04 },
  hangup: { gain: 0.8, drift: 0.04 },
  clock: { gain: 1.75 },
  heartbeat: { gain: 0.45 },
  curtain: { gain: 0.8 },
  door: { files: ["fx-door"], gain: 0.55, drift: 0.03 },
  win: { files: ["sting-win"], gain: 0.5 },
  lose: { files: ["sting-lose"], gain: 0.37 },
  shutter: { gain: 0.7, drift: 0.04 },
  error: { gain: 0.7 },
  beat: { gain: 1.25, drift: 0.05 },
  slate: { gain: 0.45 },
};

const lastPlayed: Partial<Record<SfxName, number>> = {};

export interface SfxOptions {
  /** Where on screen it happened: the effect is placed between the speakers to match. */
  at?: Element | null;
  /** A multiplier on the effect's own level. */
  gain?: number;
  /** Seconds from now. */
  delay?: number;
  /** Fixes the variation instead of leaving it to chance, from -1 to 1. */
  vary?: number;
}

function panOf(element: Element | null | undefined): number {
  if (!element) return 0;
  const box = element.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) return 0;
  const across = (box.left + box.width / 2) / Math.max(1, window.innerWidth);
  return Math.max(-1, Math.min(1, across * 2 - 1)) * 0.5;
}

/** Plays an effect. Does nothing while sound is off, locked, or the tab is hidden. */
export function sfx(name: SfxName, options: SfxOptions = {}): Voice | null {
  const m = live();
  if (!m) return null;
  const entry = TABLE[name];
  const now = performance.now();
  if (entry.gap && now - (lastPlayed[name] ?? -Infinity) < entry.gap) return null;
  lastPlayed[name] = now;

  const vary = options.vary ?? Math.random() * 2 - 1;
  const gain = entry.gain * (options.gain ?? 1) * (1 + (Math.random() * 2 - 1) * 0.07);
  const pan = panOf(options.at);
  const delay = options.delay ?? 0;

  const takes = (entry.files ?? []).map(sound).filter((url): url is string => Boolean(url));
  const take = takes[Math.floor(Math.random() * takes.length)];
  const buffer = take ? bufferNow(take) : undefined;
  if (buffer) return playBuffer(buffer, { gain, pan, delay, rate: 1 + vary * (entry.drift ?? 0) });

  const { ctx } = m;
  const input = strip(m, "effects", gain, pan);
  RECIPES[name](ctx, input, ctx.currentTime + delay + 0.005, vary);
  let done: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => (done = resolve));
  const timer = window.setTimeout(
    () => {
      input.disconnect();
      done();
    },
    (delay + RECIPE_TAIL) * 1000
  );
  return track({
    ended,
    stop(seconds = 0.05) {
      input.gain.setTargetAtTime(0, ctx.currentTime, Math.max(0.005, seconds / 4));
      window.clearTimeout(timer);
      window.setTimeout(
        () => {
          input.disconnect();
          done();
        },
        seconds * 1000 + 60
      );
    },
  });
}

/** Fetches the recorded effects ahead of their first use. */
export function warmSfx(): void {
  for (const entry of Object.values(TABLE)) {
    for (const slot of entry.files ?? []) {
      const url = sound(slot);
      if (url) void loadBuffer(url);
    }
  }
}

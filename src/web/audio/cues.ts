/**
 * Sound hooks for everything outside the film: the chime before an assistant
 * speaks, the slip, the plan, and the glass. The parts that make
 * these moments call the hook; what is heard is made here, in code, through
 * the Web Audio graph.
 *
 * Every hook may be called at any time. With sound off, locked or out of view
 * it makes no sound, and none of them ever throws.
 */
import { holdBreath, live, setLeaning, strip, type Mixer } from "./engine";
import { actOf, closeGuestPlace, openGuestPlace } from "./places";
import { roomNow } from "./score";
import { hiss, lineChimeAt, tone } from "./synth";

/** Who tells a film shot: the storyteller (the house), or my own inner voice. */
export type NarratorVoice = "storyteller" | "inner";

/** A shot that names no voice is told in the inner voice. */
export function voiceOf(shot: { voice?: NarratorVoice }): NarratorVoice {
  return shot.voice ?? "inner";
}

export interface NarrateOptions {
  /** Who is speaking, so the music can step back by the right amount. "inner" when left out. */
  voice?: NarratorVoice;
  /** Seconds from now until the first word. 0 when left out. */
  lead?: number;
}

/** Runs a hook so that nothing the sound system does can reach the part that called it. */
function quietly<T>(fallback: T, run: () => T): T {
  try {
    return run();
  } catch {
    return fallback;
  }
}

/** A strip on the effects group, cleared away once its sound has died. */
function oneShot(m: Mixer, gain: number, seconds: number): GainNode {
  const input = strip(m, "effects", gain);
  window.setTimeout(() => input.disconnect(), seconds * 1000 + 200);
  return input;
}

/* ---------- the line chime ---------- */

/** How loud a chime sits: soft, but over the room, since it says who is on the line. */
const CHIME_LEVEL = 1.15;

export interface Chime {
  /** Seconds from the moment it was asked for until a voice may follow it. */
  seconds: number;
  /** Silences it, if it has not finished. */
  stop: (seconds?: number) => void;
}

/**
 * Schedules the line chime of the act `scenarioId` belongs to at `at`, on the
 * context's clock. The voice that follows it (voice.ts) is timed from this.
 */
export function chimeAt(m: Mixer, scenarioId: string, at: number): Chime {
  const { ctx } = m;
  const input = strip(m, "effects", CHIME_LEVEL);
  const length = lineChimeAt(ctx, input, at, actOf(scenarioId) ?? 0);
  const timer = window.setTimeout(() => input.disconnect(), (at - ctx.currentTime + length + 2) * 1000);
  return {
    seconds: at - ctx.currentTime + length,
    stop(seconds = 0.08) {
      input.gain.setTargetAtTime(0, ctx.currentTime, Math.max(0.005, seconds / 4));
      window.clearTimeout(timer);
      window.setTimeout(() => input.disconnect(), seconds * 1000 + 80);
    },
  };
}

/**
 * The short chime an assistant's line makes before it speaks: two soft notes,
 * different for each act's assistant. Returns how long it lasts, in seconds,
 * so a voice can start after it; 0 when nothing is played.
 */
export function lineChime(scenarioId: string): number {
  return quietly(0, () => {
    const m = live();
    return m ? chimeAt(m, scenarioId, m.ctx.currentTime + 0.02).seconds : 0;
  });
}

/* ---------- the slip, the plan ---------- */

/** How long the house is held still when the assistant lets the secret out. */
const SLIP_HOLD = 1;

/**
 * The moment the assistant lets the secret out. Everything around the call
 * drops away for one held second, and comes back. The seal that cracks with
 * it is the caller's own sound (`sfx("seal")`), so it is not played twice.
 */
export function slip(): void {
  quietly(undefined, () => {
    holdBreath(SLIP_HOLD);
    const m = live();
    if (!m) return;
    const { ctx } = m;
    const at = ctx.currentTime + 0.01;
    const input = oneShot(m, 1, 2.4);
    // the floor of the room giving under one held breath: felt more than heard
    tone(ctx, input, { from: 58, to: 36, at, attack: 0.02, decay: 0.9, gain: 0.3 });
    tone(ctx, input, { from: 116, to: 72, at, attack: 0.02, decay: 0.5, gain: 0.08 });
    // and the light in the drawn face flaring
    hiss(ctx, input, { at, attack: 0.1, decay: 0.45, gain: 0.035, filter: "highpass", from: 3400 });
  });
}

/** The plan of the hotel is unrolled. */
export function planOpen(): void {
  quietly(undefined, () => {
    const m = live();
    if (!m) return;
    const { ctx } = m;
    const at = ctx.currentTime + 0.01;
    const input = oneShot(m, 1.3, 2);
    // a long sheet running out across the desk, catching as it goes
    hiss(ctx, input, { at, attack: 0.08, decay: 0.6, gain: 0.13, filter: "bandpass", from: 900, to: 3200, q: 0.7 });
    for (let i = 0; i < 6; i += 1) {
      hiss(ctx, input, {
        at: at + 0.06 + i * 0.085 + Math.random() * 0.03,
        decay: 0.018,
        gain: 0.05 + Math.random() * 0.03,
        filter: "bandpass",
        from: 2600 + Math.random() * 1800,
        q: 2,
      });
    }
    // and laid down flat
    tone(ctx, input, { from: 150, to: 90, at: at + 0.62, decay: 0.08, gain: 0.12 });
    hiss(ctx, input, { at: at + 0.62, decay: 0.07, gain: 0.08, filter: "lowpass", from: 900 });
  });
}

/* ---------- the glass ---------- */

let leaning = false;
let lastBreath = -Infinity;

/** One fingertip on the pane as I arrive: a soft knock, with the ring of glass in it. */
function glassTap(m: Mixer): void {
  const { ctx } = m;
  const at = ctx.currentTime + 0.01;
  const input = oneShot(m, 1, 1);
  tone(ctx, input, { from: 2480, at, decay: 0.11, gain: 0.045 });
  tone(ctx, input, { from: 3720, at: at + 0.004, decay: 0.07, gain: 0.02 });
  tone(ctx, input, { from: 190, to: 140, at, decay: 0.035, gain: 0.06 });
  hiss(ctx, input, { at, decay: 0.006, gain: 0.05, filter: "highpass", from: 4500 });
}

/**
 * True as I arrive at the glass: my own room closes off behind me (the music
 * and my room tone go dull and drop by half over 0.4 seconds) and the guest's
 * place opens up. False as I step back: all of it returns in 0.3 seconds.
 */
export function leanIn(on: boolean): void {
  quietly(undefined, () => {
    if (on === leaning) return;
    leaning = on;
    setLeaning(on);
    if (!on) {
      closeGuestPlace();
      return;
    }
    const m = live();
    if (m) glassTap(m);
    openGuestPlace(roomNow());
  });
}

/** One breath on the glass, when the first fog blooms. */
export function breath(): void {
  quietly(undefined, () => {
    const m = live();
    const now = performance.now();
    if (!m || now - lastBreath < 1500) return;
    lastBreath = now;
    const { ctx } = m;
    const at = ctx.currentTime + 0.01;
    const input = oneShot(m, 1, 1.6);
    // one slow breath out, close to the pane
    hiss(ctx, input, { at, attack: 0.28, decay: 0.75, gain: 0.16, filter: "bandpass", from: 820, to: 420, q: 0.55 });
    hiss(ctx, input, { at: at + 0.05, attack: 0.25, decay: 0.55, gain: 0.025, filter: "highpass", from: 3800 });
  });
}

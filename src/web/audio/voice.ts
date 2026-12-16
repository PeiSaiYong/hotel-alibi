/**
 * The assistant's voice. Each call opens with a fixed message, and that
 * message was recorded ahead of time, so the player hears it down the line as
 * it is typed out. Everything the assistant says after that is written live by
 * a language model and is not voiced.
 *
 * The opening is heard in this order: the line rings (nothing to hear: the
 * lamp blinks), the handset is lifted, the assistant's own two-note chime,
 * then its voice. The line "rings" until the chime and is "speaking" from the
 * chime to the last word, which is when the state word turns to ANSWERING.
 */
import type { PublicScenarioView } from "../../shared/contracts";
import { soundSettings } from "./core";
import { chimeAt } from "./cues";
import { live, loadBuffer, onPower, playBuffer, setPhoneDuck, type Voice } from "./engine";
import { openingVoice } from "./files";
import { noteAct } from "./places";
import { sfx } from "./sfx";

/** A call just begun rings this long before it is answered: the lamp blinks, and nothing is asked of the player. */
const RING = 0.5;
/** "Hear it" pressed again: the handset is already in hand. */
const RING_AGAIN = 0.05;
/** From the handset lifting to the assistant's chime. */
const PICKUP_TO_CHIME = 0.3;

interface Line {
  /** The scenario whose opening line this is. */
  id: string;
  /** False while the line rings; true from the chime to the last word. */
  answered: boolean;
  /** The recording, once it is scheduled, and when it begins on the context's clock. */
  voice: Voice | null;
  ctx: AudioContext | null;
  start: number;
  seconds: number;
}

let line: Line | null = null;
let ticket = 0;
let ducked = false;
let timers: number[] = [];
/** The pickup and chime: whatever must fall silent with the voice. */
let parts: Array<{ stop: (seconds?: number) => void }> = [];
/** Calls whose opening has been answered since they began, so "Hear it" again does not ring first. */
const answered = new Set<string>();
const listeners = new Set<() => void>();

function announce(): void {
  for (const listener of listeners) listener();
}

/** The id of the scenario whose opening line is being spoken right now (from its chime to its last word), or null. */
export function speakingNow(): string | null {
  return line?.answered ? line.id : null;
}

/** The id of the scenario whose line is ringing: the call has connected and its chime has not yet sounded. Null with sound off. */
export function ringingNow(): string | null {
  return line && !line.answered ? line.id : null;
}

/**
 * Where the opening line's recording has got to: seconds since it began to
 * play (below zero while the line still rings and chimes, so the first word is
 * that far off), and its length. Null when no opening line is playing.
 */
export function openingClockNow(): { at: number; seconds: number } | null {
  if (!line?.voice || !line.ctx || !live()) return null;
  return { at: line.ctx.currentTime - line.start, seconds: line.seconds };
}

export function subscribeVoice(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True when this call's opening message has a recording that matches its words. */
export function hasOpeningVoice(scenario: PublicScenarioView): boolean {
  return openingVoice(scenario) !== undefined;
}

/**
 * Starts fetching the recording, so it is ready the moment the call connects.
 * Called as a call begins: a call begun again rings again, and the house
 * sounds like the place this call is taken.
 */
export function warmOpeningVoice(scenario: PublicScenarioView): void {
  answered.delete(scenario.id);
  noteAct(scenario.id);
  const url = openingVoice(scenario);
  if (url && soundSettings().on) void loadBuffer(url);
}

/** Keep the vintage telephone band and midrange lift on the recording alone. */
function phoneLine(ctx: AudioContext, vintage: boolean): AudioNode[] {
  const low = ctx.createBiquadFilter();
  low.type = "highpass";
  low.frequency.value = vintage ? 320 : 130;
  low.Q.value = 0.7;
  const high = ctx.createBiquadFilter();
  high.type = "lowpass";
  high.frequency.value = vintage ? 3400 : 7200;
  high.Q.value = 0.7;
  if (!vintage) return [low, high];
  const nose = ctx.createBiquadFilter();
  nose.type = "peaking";
  nose.frequency.value = 1700;
  nose.Q.value = 0.9;
  nose.gain.value = 2.5;
  return [low, nose, high];
}

/** Stops the voice, if it is ringing or speaking. */
export function hush(): void {
  ticket += 1;
  for (const timer of timers) window.clearTimeout(timer);
  timers = [];
  for (const part of parts) part.stop(0.08);
  parts = [];
  const was = line;
  line = null;
  was?.voice?.stop(0.12);
  if (ducked) {
    ducked = false;
    setPhoneDuck(false);
  }
  if (was) announce();
}

/**
 * Speaks this call's opening message down the line: the handset lifted, the
 * act's line chime (cues.ts), then the voice. Resolves to false if there is
 * nothing to play: no recording, sound off, or the voice turned down to nothing.
 */
export async function speakOpening(scenario: PublicScenarioView, vintage: boolean): Promise<boolean> {
  const url = openingVoice(scenario);
  if (!url || !live() || soundSettings().voice === 0) return false;
  hush();
  const mine = ticket;
  const id = scenario.id;
  noteAct(id);
  line = { id, answered: false, voice: null, ctx: null, start: 0, seconds: 0 };
  announce();

  const buffer = await loadBuffer(url);
  // hushed, or another line begun, while the file was on its way: that one is not ours to tidy up
  if (mine !== ticket) return false;
  const m = live();
  if (!buffer || !m) {
    hush();
    return false;
  }

  const { ctx } = m;
  const now = ctx.currentTime;
  const ring = answered.has(id) ? RING_AGAIN : RING;
  answered.add(id);
  const chimeStarts = ring + PICKUP_TO_CHIME;

  const pickup = sfx("pickup", { delay: ring });
  if (pickup) parts.push(pickup);
  const chime = chimeAt(m, id, now + chimeStarts);
  parts.push(chime);
  const voice = playBuffer(buffer, {
    bus: "voice",
    delay: chime.seconds,
    gain: vintage ? 0.6 : 1.1,
    chain: () => phoneLine(ctx, vintage),
  });
  if (!voice) {
    hush();
    return false;
  }
  line = { id, answered: false, voice, ctx, start: now + chime.seconds, seconds: buffer.duration };
  setPhoneDuck(true);
  ducked = true;
  announce();

  // the state word turns from RINGING to ANSWERING on the chime
  timers.push(
    window.setTimeout(() => {
      if (line?.voice !== voice) return;
      line = { ...line, answered: true };
      announce();
    }, chimeStarts * 1000)
  );

  void voice.ended.then(() => {
    if (line?.voice !== voice) return;
    for (const part of parts) part.stop();
    parts = [];
    line = null;
    if (ducked) {
      ducked = false;
      setPhoneDuck(false);
    }
    announce();
  });
  return true;
}

// Switched off mid-line: stop it, rather than leave it held in a sleeping context.
if (typeof window !== "undefined") {
  onPower((awake) => {
    if (!awake && !soundSettings().on) hush();
  });
}

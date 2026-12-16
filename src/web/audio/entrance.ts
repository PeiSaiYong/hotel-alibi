/**
 * Walking in off the street. One touch on the doors sets off a short piece of
 * sound in four moves, timed to the picture:
 *
 *   0.00  the latch: two knocks of brass
 *   0.05  the curtains part, one to each side, while a swell rises under them
 *   1.22  a held breath
 *   1.30  the doors land open: a thud, and the house band's chord blooms
 *
 * Music that starts with the doors comes out from behind glass. A band
 * already playing on the main screen stays clear throughout the entrance.
 */
import { bufferNow, cancelDoors, live, openDoors, playBuffer, primeBuffer, strip, type Voice } from "./engine";
import { sound } from "./files";
import { isMusicEstablished } from "./score";
import { bell, hiss, noise, tone, type OwnSource } from "./synth";

/** Seconds from the touch to the doors landing open. The gate's own animation runs to the same clock. */
export const DOORS_LAND = 1.3;
const OPENING = 1.5;

/**
 * E flat major ninth: the chord the recorded bloom lands on, and the relative
 * major of the C minor the dining-room band plays in, so the swell rises into
 * the one and the one opens onto the other.
 */
const HOUSE_CHORD = [155.56, 196, 233.08, 293.66, 349.23];

/** Fetches and decodes the two recorded parts ahead of the touch, so nothing is late on the day. */
export function primeEntrance(): void {
  for (const slot of ["fx-door", "sting-house"]) {
    const url = sound(slot);
    if (url) primeBuffer(url);
  }
}

/** One heavy velvet curtain drawn to one side: cloth on the move, and its brass rings along the rail. */
function curtain(own: OwnSource, ctx: AudioContext, out: AudioNode, at: number, side: -1 | 1): void {
  const length = DOORS_LAND - 0.1;
  const source = ctx.createBufferSource();
  source.buffer = noise(ctx);
  source.loop = true;
  const band = ctx.createBiquadFilter();
  band.type = "bandpass";
  band.Q.value = 0.6;
  band.frequency.setValueAtTime(360, at);
  band.frequency.exponentialRampToValueAtTime(2200, at + length);
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, at);
  amp.gain.linearRampToValueAtTime(0.36, at + 0.42);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + length);
  // cloth does not slide evenly: it catches and gives
  const flutter = ctx.createOscillator();
  flutter.frequency.value = side < 0 ? 11 : 13;
  const depth = ctx.createGain();
  depth.gain.value = 0.05;
  flutter.connect(depth);
  depth.connect(amp.gain);

  // where on the stage this curtain is: it travels outward as it opens
  let stage: AudioNode = out;
  if (typeof ctx.createStereoPanner === "function") {
    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(side * 0.1, at);
    pan.pan.linearRampToValueAtTime(side * 0.9, at + length);
    pan.connect(out);
    stage = pan;
  }
  source.connect(band);
  band.connect(amp);
  amp.connect(stage);
  source.start(at, Math.random() * 1.5);
  flutter.start(at);
  source.stop(at + length + 0.05);
  flutter.stop(at + length + 0.05);
  own(source, band, amp, ...(stage === out ? [] : [stage]));
  own(flutter, depth);

  // rings on the rail, quickening as the curtain gathers
  let when = at + 0.12;
  for (let ring = 0; ring < 7; ring += 1) {
    tone(ctx, stage, { from: 3300 + ring * 140 + side * 90, at: when, decay: 0.035, gain: 0.05 }, own);
    when += 0.17 - ring * 0.012;
  }
}

/** The breath drawn before the doors land: the house chord and a wash of air, both rising, then cut short. */
function swell(own: OwnSource, ctx: AudioContext, out: AudioNode, at: number, until: number): void {
  const amp = ctx.createGain();
  // starts where it can already be heard, so the rise is felt all the way up
  amp.gain.setValueAtTime(0.03, at);
  amp.gain.exponentialRampToValueAtTime(1, until - 0.02);
  amp.gain.linearRampToValueAtTime(0, until);
  amp.connect(out);
  HOUSE_CHORD.forEach((note, index) => {
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.value = note;
    const part = ctx.createGain();
    part.gain.value = 0.1 - index * 0.012;
    osc.connect(part);
    part.connect(amp);
    osc.start(at);
    osc.stop(until + 0.05);
    own(osc, part);
  });
  const air = ctx.createBufferSource();
  air.buffer = noise(ctx);
  air.loop = true;
  const high = ctx.createBiquadFilter();
  high.type = "bandpass";
  high.Q.value = 0.8;
  high.frequency.setValueAtTime(900, at);
  high.frequency.exponentialRampToValueAtTime(5200, until);
  const airLevel = ctx.createGain();
  airLevel.gain.value = 0.17;
  air.connect(high);
  high.connect(airLevel);
  airLevel.connect(amp);
  air.start(at, Math.random());
  air.stop(until + 0.05);
  own(air, high, airLevel, amp);
}

function latch(own: OwnSource, ctx: AudioContext, out: AudioNode, at: number, weight: number): void {
  hiss(ctx, out, { at, decay: 0.03, gain: 0.32 * weight, filter: "bandpass", from: 2100, q: 1.8 }, own);
  tone(ctx, out, { from: 190, to: 120, at, decay: 0.08, gain: 0.34 * weight }, own);
}

/** The doors arriving at the end of their swing, with the weight of the building behind them. */
function landing(own: OwnSource, ctx: AudioContext, out: AudioNode, at: number): void {
  tone(ctx, out, { from: 92, to: 42, at, decay: 0.55, gain: 0.55 }, own);
  hiss(ctx, out, { at, decay: 0.14, gain: 0.3, filter: "lowpass", from: 420 }, own);
  hiss(ctx, out, { at: at + 0.012, decay: 0.02, gain: 0.1, filter: "highpass", from: 4200 }, own);
}

/** The chord made in code, for when the recorded one is not here: struck metal bars, rolled upward. */
function bloom(own: OwnSource, ctx: AudioContext, out: AudioNode, at: number): void {
  HOUSE_CHORD.forEach((note, index) => {
    bell(ctx, out, at + index * 0.045, note * 2, 0.05, 2.4, own);
  });
  tone(ctx, out, { from: 77.78, at, attack: 0.02, decay: 2.2, gain: 0.22 }, own);
}

// The context clock stops during mute. Only source endings (including the
// recordings' Voice.ended promises) can tell us when the last note is gone.
class Entrance {
  readonly outputs = new Set<AudioNode>();
  private readonly sources = new Map<AudioScheduledSourceNode, AudioNode[]>();
  private readonly recordings = new Set<Voice>();

  readonly own: OwnSource = (source, ...nodes) => {
    this.sources.set(source, nodes);
    source.onended = () => {
      this.release(source, nodes);
      this.finishIfQuiet();
    };
  };

  record(voice: Voice | null): void {
    if (!voice) return;
    this.recordings.add(voice);
    void voice.ended.then(() => {
      this.recordings.delete(voice);
      this.finishIfQuiet();
    });
  }

  private release(source: AudioScheduledSourceNode, nodes: AudioNode[]): void {
    source.onended = null;
    source.disconnect();
    for (const node of nodes) node.disconnect();
    this.sources.delete(source);
  }

  private finishIfQuiet(): void {
    if (this.sources.size || this.recordings.size) return;
    for (const output of this.outputs) output.disconnect();
    this.outputs.clear();
    if (activeEntrance !== this) return;
    activeEntrance = null;
    window.removeEventListener("pagehide", cancelEntrance);
    window.removeEventListener("pageshow", cancelEntrance);
  }

  cancel(): void {
    for (const [source, nodes] of this.sources) {
      source.stop();
      this.release(source, nodes);
    }
    for (const voice of this.recordings) voice.stop(0);
    this.recordings.clear();
    this.finishIfQuiet();
  }
}

let activeEntrance: Entrance | null = null;

export function cancelEntrance(): void {
  activeEntrance?.cancel();
  cancelDoors();
}

/**
 * Plays the entrance. Call it from the touch that opens the doors, after
 * unlockAudio(). `full` is the whole piece; without it only the landing is
 * played, for a player who asked for less motion or whose files came late.
 */
export function playEntrance(full: boolean): void {
  cancelEntrance();
  const m = live();
  if (!m) return;
  const { ctx } = m;
  const start = ctx.currentTime + 0.03;
  const land = full ? start + DOORS_LAND : start + 0.14;
  const entrance = new Entrance();
  activeEntrance = entrance;
  window.addEventListener("pagehide", cancelEntrance);
  window.addEventListener("pageshow", cancelEntrance);
  const { own, outputs } = entrance;
  const out = strip(m, "effects", 1, 0, outputs);

  latch(own, ctx, out, start, full ? 0.8 : 1);
  if (full) {
    latch(own, ctx, out, start + 0.16, 1);
    curtain(own, ctx, out, start + 0.05, -1);
    curtain(own, ctx, out, start + 0.05, 1);
    swell(own, ctx, out, start + 0.28, land - 0.08);
  }

  landing(own, ctx, out, land);
  const delay = land - ctx.currentTime;
  const doorUrl = sound("fx-door");
  const door = doorUrl ? bufferNow(doorUrl) : undefined;
  if (door) entrance.record(playBuffer(door, { delay, gain: 0.5 }));
  const chordUrl = sound("sting-house");
  const chord = chordUrl ? bufferNow(chordUrl) : undefined;
  if (chord) entrance.record(playBuffer(chord, { delay: delay + 0.02, gain: 0.55 }));
  else bloom(own, ctx, out, land + 0.02);

  // two glasses touch somewhere in the room, now that it can be heard
  for (const [after, pitch, pan] of [
    [0.75, 2793.8, -0.45],
    [1.5, 3520, 0.4],
  ] as const) {
    const input = strip(m, "effects", 1, pan, outputs);
    tone(ctx, input, { from: pitch, at: land + after, decay: 0.6, gain: 0.022 }, own);
    tone(ctx, input, { from: pitch * 1.5, at: land + after + 0.02, decay: 0.4, gain: 0.012 }, own);
  }

  openDoors(land, OPENING, isMusicEstablished());
}

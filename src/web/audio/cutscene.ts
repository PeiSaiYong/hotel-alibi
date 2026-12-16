/**
 * The sound of a cutscene, and of the scene after a win, which is played by
 * the same player: the two narrators, the house heard through its walls, the
 * night's weather, and the small noises of each picture. The narrators and the
 * voices behind the doors are recordings (src/web/assets/cutscene, and
 * src/web/assets/after for the plates and the after-scenes); everything else
 * is made in code, so a shot is never silent for want of a file.
 */
import type { Act, Cue, OpenSound, Shot } from "../cutscene/script";
import { recordingOf } from "../cutscene/script";
import { soundSettings, subscribeSound } from "./core";
import { voiceOf, type NarrateOptions, type NarratorVoice } from "./cues";
import { bufferNow, holdHouse, live, loadBuffer, playBuffer, setNarratorDuck, strip, track, type Voice } from "./engine";
import { sound } from "./files";
import { placeLayer, rainLayer, type Layer, type RainKind } from "./places";
import { bell, hiss, lineChimeAt, noise, RECIPES, tone } from "./synth";

// "no-inline" keeps small files as files: the policy does not allow sound from a data: address.
const files = import.meta.glob("../assets/cutscene/*.mp3", {
  eager: true,
  query: "?url&no-inline",
  import: "default",
}) as Record<string, string>;

// The plates and the after-scenes: "plate-l1", "aft-l1-1", "aft-l0-1". Empty until the files exist.
const afterFiles = import.meta.glob("../assets/after/*.mp3", {
  eager: true,
  query: "?url&no-inline",
  import: "default",
}) as Record<string, string>;

const bySlot: Record<string, string> = {};
for (const [path, url] of [...Object.entries(files), ...Object.entries(afterFiles)]) {
  const name = path.split("/").pop()?.replace(/\.[^.]+$/, "");
  if (name) bySlot[name] = url;
}

type Mixer = NonNullable<ReturnType<typeof live>>;

/* ---------- the narrators ---------- */

/**
 * Two voices tell the film. The storyteller is outside the room, unhurried,
 * with a little air around her. My inner voice is close, quiet and dry, as if
 * thought, so the music steps further back for it.
 */
const NARRATOR_GAIN: Record<NarratorVoice, number> = { storyteller: 1, inner: 1.05 };
/** How far the music and the room step back while each voice talks. */
const UNDER: Record<NarratorVoice, number> = { storyteller: 0.6, inner: 0.42 };

/** A little weight at the bottom and air at the top: a voice recorded close. */
function closeMic(ctx: AudioContext): AudioNode[] {
  const chest = ctx.createBiquadFilter();
  chest.type = "lowshelf";
  chest.frequency.value = 170;
  chest.gain.value = 2.5;
  const air = ctx.createBiquadFilter();
  air.type = "highshelf";
  air.frequency.value = 5200;
  air.gain.value = 2;
  return [chest, air];
}

/** A voice in a room: no rumble, a touch of air, and a little of it sent off the walls. */
function inTheRoom(ctx: AudioContext, m: Mixer): { chain: AudioNode[]; close: () => void } {
  const floor = ctx.createBiquadFilter();
  floor.type = "highpass";
  floor.frequency.value = 85;
  floor.Q.value = 0.6;
  const air = ctx.createBiquadFilter();
  air.type = "highshelf";
  air.frequency.value = 6000;
  air.gain.value = 1.5;
  const walls = ctx.createGain();
  walls.gain.value = 2.2 * soundSettings().voice;
  const unsubscribe = subscribeSound(() => {
    walls.gain.value = 2.2 * soundSettings().voice;
  });
  air.connect(walls);
  walls.connect(m.send);
  return {
    chain: [floor, air],
    close() {
      unsubscribe();
      walls.disconnect();
    },
  };
}

let pictures = false;
/** The lines being spoken now, by voice. */
const speaking: Record<NarratorVoice, number> = { storyteller: 0, inner: 0 };
let held: number | null = null;
let letUp = 0;
/**
 * How long the music waits after a line before it comes back up: long enough
 * to stay down across the gap to the next line, so it does not pump.
 */
const BETWEEN_LINES = 1.6;

/**
 * The music and the room under whatever is being said, and under the pictures
 * while they run: further back under the inner voice. `wait` holds them down
 * that many seconds more before they come back up.
 */
function settleUnder(wait = 0): void {
  const level = speaking.inner > 0 ? UNDER.inner : pictures || speaking.storyteller > 0 ? UNDER.storyteller : null;
  window.clearTimeout(letUp);
  letUp = 0;
  const louder = held !== null && (level === null || level > held);
  if (louder && wait > 0) {
    letUp = window.setTimeout(() => settleUnder(), wait * 1000);
    return;
  }
  if (level === held) return;
  held = level;
  setNarratorDuck(level);
}

/**
 * The faint scratch of a pencil just before my inner voice speaks in a film:
 * the same hand that writes my thoughts in play. Not in the after-scenes,
 * whose pencil is a cue of its own, drawn where the script puts it.
 */
function scratchBefore(m: Mixer, delay: number): void {
  if (delay < 0.25) return;
  const { ctx } = m;
  const input = strip(m, "effects", 1.1);
  RECIPES.pencil(ctx, input, ctx.currentTime + delay - 0.22, 0);
  window.setTimeout(() => input.disconnect(), (delay + 1) * 1000);
}

/** Plays one narrator's recording `lead` seconds from now. */
function speak(slot: string, voice: NarratorVoice, lead: number): Voice | null {
  const url = bySlot[slot];
  if (!url || !live() || soundSettings().voice === 0) return null;
  const asked = performance.now();
  const inner = voice === "inner";
  let playing: Voice | null = null;
  let room: ReturnType<typeof inTheRoom> | null = null;
  let cancelled = false;
  let finished = false;
  let done: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => (done = resolve));
  // the house steps back for every line, in a film or after one
  speaking[voice] += 1;
  settleUnder();
  const finish = () => {
    if (finished) return;
    finished = true;
    room?.close();
    speaking[voice] -= 1;
    settleUnder(BETWEEN_LINES);
    done();
  };
  void loadBuffer(url).then((buffer) => {
    const late = (performance.now() - asked) / 1000;
    const m = live();
    if (!buffer || !m || cancelled || late > lead + 0.6) return finish();
    const delay = Math.max(0, lead - late);
    if (inner && slot.startsWith("nar-")) scratchBefore(m, delay);
    if (!inner) room = inTheRoom(m.ctx, m);
    playing = playBuffer(buffer, {
      bus: "voice",
      gain: NARRATOR_GAIN[voice],
      delay,
      chain: (ctx) => room?.chain ?? closeMic(ctx),
    });
    if (playing) void playing.ended.then(finish);
    else finish();
  });
  return {
    ended,
    stop(seconds = 0.15) {
      cancelled = true;
      playing?.stop(seconds);
      finish();
    },
  };
}

/**
 * Speaks a line. Returns null when there is nothing to play: no recording,
 * sound off, or the voice turned down to nothing. A recording that arrives too
 * late stays silent rather than run behind its caption.
 *
 * Today's form takes a film shot and checks that its recording says exactly
 * the shot's words; it plays in the shot's own voice.
 *
 * The new form takes the recording's name, which is its file name without
 * ".mp3" and its `slot` in its list: "nar-l1-1" from the film's folder,
 * "plate-l1", "aft-l1-1" and "aft-l0-1" from the after-scenes' folder. The
 * caller has checked the recording's words. `voice` chooses the mix, "inner"
 * when left out; `lead` is the seconds until the first word, 0 when left out.
 */
export function narrate(shot: Shot, lead: number): Voice | null;
export function narrate(id: string, options?: NarrateOptions): Voice | null;
export function narrate(what: Shot | string, how?: number | NarrateOptions): Voice | null {
  if (typeof what === "string") {
    const options = typeof how === "object" ? how : {};
    return speak(what, options.voice ?? "inner", options.lead ?? 0);
  }
  const take = recordingOf(what);
  if (!take) return null;
  return speak(take.slot, voiceOf(what as Shot & { voice?: NarratorVoice }), typeof how === "number" ? how : 0);
}

/**
 * Holds the music and the room under the narrators for as long as the
 * pictures run. A scene that does not call it still has them step back under
 * each line, and stay back across the gaps between lines.
 */
export function underNarrator(on: boolean): void {
  pictures = on;
  settleUnder();
}

/* ---------- recordings heard through a wall ---------- */

interface Through {
  slot: string;
  /** Where the wall stops letting sound through. Lower is thicker. */
  cutoff: number;
  gain: number;
}

// Nobody in these recordings has a name: they are rooms the maître d' walks past.
// Levels were set by playing each alone and measuring it: under the narrator while he
// talks, and level with him for the one that has the corridor to itself.
const THROUGH: Record<string, Through> = {
  laugh: { slot: "heat-laugh", cutoff: 1500, gain: 1.3 },
  moanSoft: { slot: "heat-soft", cutoff: 1150, gain: 0.8 },
  moanRise: { slot: "heat-build", cutoff: 760, gain: 0.95 },
  moanBuild: { slot: "heat-build", cutoff: 900, gain: 0.95 },
  climax: { slot: "heat-peak", cutoff: 1700, gain: 1.5 },
};

function throughWall(m: Mixer, spec: Through, cue: Cue): Voice | null {
  const url = bySlot[spec.slot];
  const buffer = url ? bufferNow(url) : undefined;
  if (!buffer) return null;
  const { ctx } = m;
  const voice = playBuffer(buffer, {
    gain: spec.gain * (cue.gain ?? 1),
    pan: cue.pan,
    offset: cue.from,
    fadeIn: 0.25,
    chain: () => {
      const floor = ctx.createBiquadFilter();
      floor.type = "highpass";
      floor.frequency.value = 130;
      const wall = ctx.createBiquadFilter();
      wall.type = "lowpass";
      wall.frequency.value = spec.cutoff;
      wall.Q.value = 0.6;
      // one soft slap off the corridor's far wall
      const slap = ctx.createDelay(0.3);
      slap.delayTime.value = 0.11;
      const back = ctx.createGain();
      back.gain.value = 0.2 * spec.gain;
      wall.connect(slap);
      slap.connect(back);
      back.connect(m.buses.effects);
      return [floor, wall];
    },
  });
  return voice;
}

/* ---------- sounds made in code ---------- */

/**
 * Makes one sound into `out`, starting at `at`. Anything that goes on until it
 * is stopped is handed to `keep`, and is stopped with the sound.
 */
type Make = (ctx: AudioContext, out: AudioNode, at: number, cue: Cue, keep: (layer: Layer) => void) => number;

/** A sound longer than this is a bed under the shot, not a touch on it. */
const LONG = 4;
/** How long a sound that lasts "for the rest of the shot" may last, if nothing stops it first. */
const REST_OF_SHOT = 60;

function knock(ctx: AudioContext, out: AudioNode, at: number, gain: number): void {
  tone(ctx, out, { at, from: 84, to: 46, decay: 0.17, gain: gain * 0.9 });
  hiss(ctx, out, { at, decay: 0.05, gain: gain * 0.4, filter: "lowpass", from: 320 });
}

function latch(ctx: AudioContext, out: AudioNode, at: number, gain = 1): void {
  tone(ctx, out, { at, from: 170, to: 80, decay: 0.07, gain: 0.6 * gain });
  hiss(ctx, out, { at, decay: 0.022, gain: 0.45 * gain, filter: "bandpass", from: 2600, q: 1.4 });
}

/** A tall clock's tick and tock, close enough to count. */
function clockwork(ctx: AudioContext, out: AudioNode, at: number, count: number, gap: number): void {
  const near = ctx.createGain();
  near.gain.value = 6;
  near.connect(out);
  for (let i = 0; i < count; i += 1) RECIPES.clock(ctx, near, at + i * gap, i % 2 === 0 ? -1 : 1);
  window.setTimeout(() => near.disconnect(), (at - ctx.currentTime + count * gap + 1.5) * 1000);
}

// Each made sound against the narrator: an accent may match him, a detail sits well under.
const LEVEL: Record<string, number> = {
  creak: 3.4,
  thumps: 0.6,
  flash: 1.5,
  ping: 1.3,
  hit: 0.7,
  heart: 0.7,
  cork: 0.8,
  pour: 1,
  partition: 1.3,
  static: 1.6,
  trolley: 2.6,
  keys: 1.6,
  street: 1.4,
  thunder: 1.6,
  twelve: 1.5,
  serviceTone: 1.2,
  lineChime: 1.2,
  stairs: 1.8,
  pencil: 2.4,
  stamp: 1.1,
  seal: 0.9,
};

/** Footsteps on stone, close: a heel, then the sole. */
function step(ctx: AudioContext, out: AudioNode, at: number, weight: number): void {
  tone(ctx, out, { at, from: 118 + Math.random() * 24, to: 68, decay: 0.07, gain: 0.32 * weight });
  hiss(ctx, out, { at, decay: 0.028, gain: 0.15 * weight, filter: "bandpass", from: 1500 + Math.random() * 600, q: 1.2 });
  hiss(ctx, out, { at: at + 0.055, decay: 0.05, gain: 0.06 * weight, filter: "bandpass", from: 2600, q: 0.9 });
}

/** A roll of thunder: low noise swelling and breaking in uneven waves, the last of it carried away. */
function roll(ctx: AudioContext, out: AudioNode, at: number, length: number, waves: number[], top: number): void {
  const source = ctx.createBufferSource();
  source.buffer = noise(ctx);
  source.loop = true;
  const low = ctx.createBiquadFilter();
  low.type = "lowpass";
  low.Q.value = 0.5;
  low.frequency.setValueAtTime(top, at);
  low.frequency.exponentialRampToValueAtTime(Math.max(90, top * 0.35), at + length);
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, at);
  const span = length / (waves.length + 1);
  waves.forEach((level, index) => {
    const crest = at + span * (index + 0.55) + (Math.random() - 0.5) * span * 0.3;
    amp.gain.linearRampToValueAtTime(level, crest);
    amp.gain.linearRampToValueAtTime(level * 0.35, crest + span * 0.5);
  });
  amp.gain.exponentialRampToValueAtTime(0.0001, at + length);
  source.connect(low);
  low.connect(amp);
  amp.connect(out);
  source.start(at, Math.random() * 1.5);
  source.stop(at + length + 0.05);
  source.onended = () => amp.disconnect();
}

/** How much of the house a sealed booth lets through: almost nothing. */
const SEALED_LEVEL = 0.08;
let sealedBy = 0;

/**
 * Shuts the house out, `delay` seconds from now, until stopped. Two shots that
 * ask for it in turn keep it shut across the cut between them.
 */
function shutHouse(delay: number): Layer {
  let shut = false;
  let stopped = false;
  const timer = window.setTimeout(
    () => {
      if (stopped) return;
      shut = true;
      sealedBy += 1;
      holdHouse(SEALED_LEVEL);
    },
    Math.max(0, delay) * 1000
  );
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      window.clearTimeout(timer);
      if (!shut) return;
      sealedBy -= 1;
      if (sealedBy === 0) holdHouse(null);
    },
  };
}

/** Each returns how long it sounds, in seconds, so it can be cleared away afterwards. */
const MADE: Record<string, Make> = {
  // a bed frame taking weight: one slow groan of wood
  creak(ctx, out, at) {
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(58, at);
    osc.frequency.linearRampToValueAtTime(94, at + 0.3);
    osc.frequency.linearRampToValueAtTime(66, at + 0.62);
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = 820;
    band.Q.value = 5;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, at);
    amp.gain.linearRampToValueAtTime(0.5, at + 0.1);
    amp.gain.exponentialRampToValueAtTime(0.0001, at + 0.68);
    osc.connect(band);
    band.connect(amp);
    amp.connect(out);
    osc.start(at);
    osc.stop(at + 0.75);
    osc.onended = () => amp.disconnect();
    return 1;
  },
  // a headboard against the other side of the wall, steady or gathering speed
  thumps(ctx, out, at, cue) {
    const count = cue.count ?? 8;
    let when = at;
    let gap = cue.fast ? 0.4 : 0.56;
    for (let i = 0; i < count; i += 1) {
      const swell = cue.fast ? 1 + (0.9 * i) / count : 0.75 + 0.25 * Math.sin((i / count) * Math.PI);
      knock(ctx, out, when + (Math.random() - 0.5) * 0.02, swell);
      when += gap;
      if (cue.fast) gap = Math.max(0.19, gap * 0.93);
    }
    return when - at + 0.6;
  },
  // a press photographer's flashbulb, and the shutter behind it
  flash(ctx, out, at) {
    hiss(ctx, out, { at, decay: 0.07, gain: 0.5, filter: "highpass", from: 2800 });
    tone(ctx, out, { at: at + 0.02, from: 2600, to: 7800, attack: 0.02, decay: 0.55, gain: 0.035 });
    RECIPES.shutter(ctx, out, at + 0.03, 0);
    return 1.2;
  },
  // an invitation arriving
  ping(ctx, out, at) {
    bell(ctx, out, at, 1568, 0.2, 0.5);
    bell(ctx, out, at + 0.12, 2093, 0.2, 0.8);
    return 1.4;
  },
  // the floor going out from under the scene
  hit(ctx, out, at) {
    tone(ctx, out, { at, from: 70, to: 33, decay: 1.5, gain: 1 });
    hiss(ctx, out, { at, decay: 0.55, gain: 0.7, filter: "lowpass", from: 240 });
    hiss(ctx, out, { at, decay: 0.03, gain: 0.25, filter: "bandpass", from: 1800 });
    tone(ctx, out, { at, type: "sawtooth", from: 73.42, decay: 2, gain: 0.16, lowpass: 420 });
    tone(ctx, out, { at, type: "sawtooth", from: 77.78, decay: 1.7, gain: 0.1, lowpass: 380 });
    return 2.4;
  },
  heart(ctx, out, at) {
    for (let i = 0; i < 3; i += 1) RECIPES.heartbeat(ctx, out, at + i * 0.86, 0);
    return 3.4;
  },
  liftDoors(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.25, decay: 0.95, gain: 0.32, filter: "lowpass", from: 520, to: 180 });
    tone(ctx, out, { at: at + 1.05, from: 58, to: 40, decay: 0.2, gain: 0.7 });
    hiss(ctx, out, { at: at + 1.05, decay: 0.03, gain: 0.3, filter: "bandpass", from: 900 });
    return 1.8;
  },
  // the motor at the top of the shaft, and the cable singing
  liftHum(ctx, out, at) {
    const length = 7.4;
    const motor = ctx.createOscillator();
    motor.type = "sawtooth";
    motor.frequency.setValueAtTime(46, at);
    motor.frequency.linearRampToValueAtTime(63, at + length);
    const dull = ctx.createBiquadFilter();
    dull.type = "lowpass";
    dull.frequency.value = 240;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, at);
    amp.gain.linearRampToValueAtTime(0.2, at + 1.2);
    amp.gain.setValueAtTime(0.2, at + length - 1.6);
    amp.gain.linearRampToValueAtTime(0.0001, at + length);
    motor.connect(dull);
    dull.connect(amp);
    amp.connect(out);
    motor.start(at);
    motor.stop(at + length + 0.05);
    motor.onended = () => amp.disconnect();
    hiss(ctx, out, { at, attack: 2.4, decay: 4.6, gain: 0.03, filter: "bandpass", from: 2400, to: 3100, q: 9 });
    for (let i = 0; i < 6; i += 1) hiss(ctx, out, { at: at + 0.9 + i * 1.05, decay: 0.03, gain: 0.07, filter: "bandpass", from: 1500, q: 3 });
    return length + 0.4;
  },
  liftDing(ctx, out, at) {
    bell(ctx, out, at, 1318.5, 0.32, 1.8);
    bell(ctx, out, at + 0.02, 1975.5, 0.09, 1.2);
    return 2.2;
  },
  cork(ctx, out, at) {
    hiss(ctx, out, { at, decay: 0.1, gain: 0.32, filter: "bandpass", from: 650, q: 0.8 });
    return 0.6;
  },
  pour(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.55, decay: 1.35, gain: 0.14, filter: "bandpass", from: 1150, q: 0.65 });
    return 2;
  },
  // the booth's partition running up on its motor, and locking
  partition(ctx, out, at) {
    tone(ctx, out, { at, type: "sawtooth", from: 108, to: 130, attack: 0.2, decay: 1.15, gain: 0.12, lowpass: 900 });
    hiss(ctx, out, { at, attack: 0.2, decay: 1.05, gain: 0.05, filter: "bandpass", from: 1900, q: 4 });
    latch(ctx, out, at + 1.35);
    return 2;
  },
  glass(ctx, out, at) {
    bell(ctx, out, at, 2093, 0.15, 0.9);
    bell(ctx, out, at + 0.03, 3136, 0.09, 0.7);
    return 1.2;
  },
  // a security monitor switching feeds
  static(ctx, out, at) {
    hiss(ctx, out, { at, decay: 0.3, gain: 0.26, filter: "bandpass", from: 3200, q: 0.5 });
    tone(ctx, out, { at, type: "square", from: 60, decay: 0.22, gain: 0.05, lowpass: 400 });
    hiss(ctx, out, { at: at + 0.32, decay: 0.05, gain: 0.16, filter: "highpass", from: 6000 });
    return 0.8;
  },
  // a room-service trolley on thick carpet: wheels, and cutlery that will not sit still
  trolley(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.25, decay: 1.5, gain: 0.5, filter: "lowpass", from: 170 });
    for (let i = 0; i < 7; i += 1) {
      const when = at + 0.1 + i * 0.2 + Math.random() * 0.05;
      hiss(ctx, out, { at: when, decay: 0.02, gain: 0.11, filter: "bandpass", from: 2800, q: 6 });
    }
    bell(ctx, out, at + 0.62, 2637, 0.04, 0.5);
    return 2.2;
  },
  // a silver dome lifted off a plate
  cloche(ctx, out, at) {
    hiss(ctx, out, { at, decay: 0.05, gain: 0.1, filter: "highpass", from: 5000 });
    bell(ctx, out, at + 0.02, 1244.5, 0.2, 1.6);
    bell(ctx, out, at + 0.03, 1864.7, 0.11, 1.2);
    bell(ctx, out, at + 0.04, 2793.8, 0.06, 0.9);
    return 2;
  },
  ticks(ctx, out, at) {
    clockwork(ctx, out, at, 4, 0.62);
    return 3;
  },
  // the lobby clock striking the quarter
  chime(ctx, out, at) {
    [311.13, 261.63, 196].forEach((pitch, i) => bell(ctx, out, at + i * 0.62, pitch, 0.2, 2.6));
    clockwork(ctx, out, at + 2.2, 4, 1);
    return 6.4;
  },
  keys(ctx, out, at) {
    for (let i = 0; i < 6; i += 1) bell(ctx, out, at + i * 0.07 + Math.random() * 0.03, 3200 + Math.random() * 2600, 0.07, 0.25);
    tone(ctx, out, { at: at + 0.46, from: 120, to: 70, decay: 0.07, gain: 0.3 });
    return 1.2;
  },
  // a room key pushed across polished wood, and a lock turning somewhere behind it
  latch(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.03, decay: 0.24, gain: 0.14, filter: "bandpass", from: 1200, to: 2600, q: 2 });
    latch(ctx, out, at + 0.62);
    return 1.2;
  },
  // rain on the awning, a car going by on the wet street, the door of the house
  street(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.9, decay: 1.9, gain: 0.07, filter: "highpass", from: 2400 });
    const side = typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null;
    if (side) {
      side.pan.setValueAtTime(-0.8, at);
      side.pan.linearRampToValueAtTime(0.8, at + 2.3);
      side.connect(out);
    }
    hiss(ctx, side ?? out, { at, attack: 1.1, decay: 1.3, gain: 0.3, filter: "bandpass", from: 280, to: 620, q: 0.8 });
    tone(ctx, out, { at: at + 2.05, from: 92, to: 50, decay: 0.22, gain: 0.5 });
    return 3.4;
  },
  // thunder. Left alone it is far off, only a roll over the roofs; `fast` brings the strike right
  // overhead: the crack, then the roll rolling away
  thunder(ctx, out, at, cue) {
    if (cue.fast) {
      hiss(ctx, out, { at, decay: 0.14, gain: 0.42, filter: "bandpass", from: 2200, q: 0.5 });
      hiss(ctx, out, { at: at + 0.03, decay: 0.6, gain: 0.4, filter: "lowpass", from: 1600, to: 260 });
      tone(ctx, out, { at, from: 64, to: 33, decay: 1.8, gain: 0.45 });
      roll(ctx, out, at + 0.12, 7.2, [0.75, 0.5, 0.6, 0.32, 0.18], 520);
      return 7.6;
    }
    roll(ctx, out, at + 0.2, 6, [0.22, 0.34, 0.2, 0.12], 260);
    return 6.4;
  },
  // the lobby clock striking twelve, nine floors down, with the stairwell between: `count` strokes,
  // all twelve when left out, and the last of them left to ring
  twelve(ctx, out, at, cue) {
    const strokes = Math.max(1, Math.min(12, cue.count ?? 12));
    const gap = 2.3;
    const far = ctx.createBiquadFilter();
    far.type = "lowpass";
    far.frequency.value = 1500;
    far.Q.value = 0.5;
    far.connect(out);
    for (let i = 0; i < strokes; i += 1) {
      const last = i === strokes - 1;
      bell(ctx, far, at + i * gap, 196, 0.24, last ? 4.4 : 2.6);
      tone(ctx, far, { at: at + i * gap, from: 98, decay: last ? 3.8 : 2.2, gain: 0.16 });
    }
    return (strokes - 1) * gap + 4.6;
  },
  // the room-service tone of Suite 909, calling twice: the same two notes as its line chime
  serviceTone(ctx, out, at) {
    const pair = lineChimeAt(ctx, out, at, 4);
    lineChimeAt(ctx, out, at + 1.1, 4);
    return 1.1 + pair + 0.8;
  },
  // an assistant's line chime: `count` (1 to 5) is the act whose assistant it is
  lineChime(ctx, out, at, cue) {
    return lineChimeAt(ctx, out, at, Math.max(1, Math.min(5, cue.count ?? 1))) + 1.2;
  },
  // his own steps on the service stairs, climbing (`count` of them, eight when left out),
  // and the stairwell giving each one back
  stairs(ctx, out, at, cue) {
    const count = cue.count ?? 8;
    const feet = ctx.createGain();
    feet.connect(out);
    const well = ctx.createDelay(0.5);
    well.delayTime.value = 0.09;
    const back = ctx.createGain();
    back.gain.value = 0.3;
    const dull = ctx.createBiquadFilter();
    dull.type = "lowpass";
    dull.frequency.value = 1800;
    feet.connect(well);
    well.connect(dull);
    dull.connect(back);
    back.connect(out);
    back.connect(well);
    for (let i = 0; i < count; i += 1) step(ctx, feet, at + i * 0.47 + (Math.random() - 0.5) * 0.03, i % 2 === 0 ? 1 : 0.86);
    return count * 0.47 + 1;
  },
  // a red pencil drawing a ring round something on a print: graphite on paper, round and round
  pencil(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.06, decay: 0.55, gain: 0.07, filter: "bandpass", from: 3200, to: 4600, q: 1.4 });
    for (let i = 0; i < 9; i += 1) {
      hiss(ctx, out, {
        at: at + 0.03 + i * 0.065,
        attack: 0.008,
        decay: 0.04,
        gain: 0.04 + 0.03 * Math.sin((i / 8) * Math.PI),
        filter: "bandpass",
        from: 3600 + 900 * Math.sin(i * 1.3),
        q: 1.8,
      });
    }
    return 1;
  },
  // a rubber stamp brought down on the plan: the same stamp as the desk's
  stamp(ctx, out, at) {
    RECIPES.stamp(ctx, out, at, 0);
    return 0.8;
  },
  // the booth sealed: from here the Bar and the relayed trio drop to almost nothing, until the shot ends.
  // The same cue at the start of the next shot keeps the booth shut across the cut
  sealed(ctx, _out, at, _cue, keep) {
    keep(shutHouse(at - ctx.currentTime));
    return REST_OF_SHOT;
  },
  // a wax seal: the same seal that cracks on the play screen, the recording of it once it is here
  seal(ctx, out, at) {
    const url = sound("fx-seal");
    const buffer = url ? bufferNow(url) : undefined;
    if (!buffer) {
      RECIPES.seal(ctx, out, at, 0);
      return 0.8;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(out);
    source.start(at);
    return buffer.duration + 0.2;
  },
};

/**
 * Plays a sound made in code. A short one counts against the limit on effects
 * sounding at once; a long one is a bed under the shot, and a burst of small
 * sounds over it (the time stamp typing itself out) must not cut it short.
 */
function made(m: Mixer, name: string, cue: Cue, counted = true): Voice | null {
  const make = MADE[name];
  if (!make) return null;
  const { ctx } = m;
  const input = strip(m, "effects", (cue.gain ?? 1) * (LEVEL[name] ?? 1), cue.pan);
  const kept: Layer[] = [];
  const tail = make(ctx, input, ctx.currentTime + 0.01, cue, (layer) => kept.push(layer));
  let done: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => (done = resolve));
  let over = false;
  const clear = () => {
    if (over) return;
    over = true;
    for (const layer of kept) layer.stop(0.05);
    input.disconnect();
    done();
  };
  const timer = window.setTimeout(clear, (tail + 0.5) * 1000);
  const voice: Voice = {
    ended,
    stop(seconds = 0.3) {
      input.gain.setTargetAtTime(0, ctx.currentTime, Math.max(0.01, seconds / 4));
      window.clearTimeout(timer);
      window.setTimeout(clear, seconds * 1000 + 80);
    },
  };
  return counted && tail <= LONG ? track(voice) : voice;
}

/* ---------- the weather, as a shot hears it ---------- */

interface Weather {
  rain?: { kind: RainKind; gain: number };
  /** The rain stops: what was falling thins away over this many seconds, and the drips go on. */
  clears?: { kind: RainKind; seconds: number };
  /** The tone of my working place, on the act that is the cue's `count` (1 to 5), as the play screen has it. */
  place?: boolean;
}

/**
 * The rain where a shot is, and the tone of a working place. They go to the
 * ambience group with the room, so they step back under the narrators. Each
 * plays until its shot ends. When the next shot asks for the same at its very
 * start, it runs on across the cut; otherwise it stops dead there, the way the
 * rain does when a door shuts behind me. Rain is heard only where there is a
 * street, a window or a roof: the script places it.
 */
const WEATHER: Record<string, Weather> = {
  // rain on the canvas of the red awning over the street doors
  awning: { rain: { kind: "awning", gain: 0.9 } },
  // rain clear on a window close by: the Grill's, the empty lobby's
  rainWindow: { rain: { kind: "pane", gain: 0.8 } },
  // rain on the roof overhead, the eighth and ninth floors
  rainRoof: { rain: { kind: "roof", gain: 0.7 } },
  // inside 909: heavy rain on the suite's glass
  rainSuite: { rain: { kind: "pane", gain: 0.7 } },
  // the rain stopping a little after twelve: the last of it thins away on the awning, and the awning drips
  drips: { rain: { kind: "drips", gain: 1 }, clears: { kind: "awning", seconds: 7 } },
  // a working place: `count` is its act, from the podium (1) to the floor desk (5)
  placeTone: { place: true },
};

/** How long a shot's weather waits, once the shot is cut, for the next shot to ask for the same. */
const ACROSS_CUT = 0.06;

interface Sky {
  key: string;
  layers: Layer[];
  holders: number;
  leaving: number;
  cap: number;
  end: (seconds: number) => void;
}

let sky: Sky | null = null;

function startSky(m: Mixer, key: string, spec: Weather, cue: Cue): Sky {
  const input = strip(m, "ambience", cue.gain ?? 1, cue.pan);
  const layers: Layer[] = [];
  const fadeIn = 0.4;
  if (spec.place) {
    const place = placeLayer(input, Math.round(cue.count ?? 1), fadeIn);
    if (place) layers.push(place);
  }
  if (spec.rain) layers.push(rainLayer(input, spec.rain.kind, spec.rain.gain, fadeIn));
  if (spec.clears) {
    // what was still falling a moment ago, thinning away
    const { kind, seconds: clears } = spec.clears;
    const last = rainLayer(input, kind, 0.7, 0.2);
    const timer = window.setTimeout(() => last.stop(clears), 600);
    layers.push({
      stop(seconds) {
        window.clearTimeout(timer);
        last.stop(seconds);
      },
    });
  }
  const here: Sky = {
    key,
    layers,
    holders: 0,
    leaving: 0,
    cap: 0,
    end(seconds) {
      window.clearTimeout(here.leaving);
      window.clearTimeout(here.cap);
      if (sky === here) sky = null;
      for (const layer of layers) layer.stop(seconds);
      window.setTimeout(() => input.disconnect(), seconds * 1000 + 200);
    },
  };
  return here;
}

function playWeather(m: Mixer, spec: Weather, cue: Cue): Voice {
  const key = `${cue.sound}:${cue.count ?? ""}:${cue.gain ?? 1}:${cue.pan ?? 0}`;
  if (sky && sky.key === key) {
    // the same weather as the shot before: it runs on across the cut
    window.clearTimeout(sky.leaving);
    sky.leaving = 0;
  } else {
    sky?.end(0.6);
    sky = startSky(m, key, spec, cue);
  }
  const mine = sky;
  mine.holders += 1;
  // never longer than a shot can be, whoever forgets to stop it
  window.clearTimeout(mine.cap);
  mine.cap = window.setTimeout(() => mine.end(2), REST_OF_SHOT * 1000);
  let done: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => (done = resolve));
  let released = false;
  return {
    ended,
    stop(seconds = 0.3) {
      if (released) return;
      released = true;
      done();
      mine.holders -= 1;
      if (mine.holders > 0) return;
      window.clearTimeout(mine.leaving);
      mine.leaving = window.setTimeout(() => mine.end(Math.min(seconds, 0.2)), ACROSS_CUT * 1000);
    },
  };
}

/** Plays one of a shot's sounds, now. Returns null when sound is off or the sound is not there. */
export function playCue(cue: Cue): Voice | null {
  const m = live();
  if (!m) return null;
  const spec = THROUGH[cue.sound];
  if (spec) return throughWall(m, spec, cue);
  const weather = WEATHER[cue.sound];
  return weather ? playWeather(m, weather, cue) : made(m, cue.sound, cue);
}

const OPENING: Record<OpenSound, string> = {
  street: "street",
  lift: "liftDing",
  latch: "latch",
  shaft: "liftHum",
  clock: "ticks",
};

/**
 * The one sound an act begins with, over black, before there is anything to
 * see. An after-scene has none. It is heard whole: the time stamp's keys
 * typing over it do not count it out.
 */
export function playOpening(kind?: OpenSound): Voice | null {
  const m = live();
  if (!m || !kind) return null;
  return made(m, OPENING[kind], { at: 0, sound: OPENING[kind], gain: kind === "shaft" ? 0.65 : 1 }, false);
}

/* ---------- the title ---------- */

/** The silence held between the music stopping and the hit. */
const STING_BREATH = 0.5;
/** Where in the recording the hit lands, and where the recording is over. */
const STING_HIT = 0.06;
const STING_LENGTH = 3.95;

/** The picture lands at hit. Skipping cancels the recording or the delayed fallback. */
export function playTitleSting(low: boolean): { hit: number; stop: () => void } {
  const m = live();
  const url = bySlot["sting-title"];
  const buffer = m && url ? bufferNow(url) : undefined;
  const rate = low ? 0.891 : 1;
  let voice: Voice | null = null;
  let timer = 0;
  if (buffer) {
    voice = playBuffer(buffer, { delay: STING_BREATH, gain: 1.2, rate, length: STING_LENGTH });
  } else if (m) {
    timer = window.setTimeout(() => {
      if (live() === m) voice = made(m, "hit", { at: 0, sound: "hit", gain: 1.1 });
    }, 550);
  }
  return {
    hit: buffer ? STING_BREATH + STING_HIT / rate : 0.6,
    stop() {
      window.clearTimeout(timer);
      voice?.stop(0.05);
      voice = null;
    },
  };
}

/* ---------- fetching ahead ---------- */

/**
 * Fetches and decodes what an act's cutscene, or a scene after a win, will
 * play, so no shot waits on a file. An after-scene's shot is named after its
 * own recording ("aft-l1-1"), so that is fetched too.
 */
export function warmCutsceneSound(act: Act): void {
  if (!soundSettings().on) return;
  const wanted = new Set<string>(["sting-title"]);
  // the recorded sounds of the game's own folder: the seal, and the rooms the weather is heard from
  const sounds = new Set<string>();
  for (const shot of act.shots) {
    const take = recordingOf(shot);
    if (take) wanted.add(take.slot);
    if (bySlot[shot.id]) wanted.add(shot.id);
    for (const cue of shot.cues ?? []) {
      const spec = THROUGH[cue.sound];
      if (spec) wanted.add(spec.slot);
      if (cue.sound === "seal") sounds.add("fx-seal");
      const weather = WEATHER[cue.sound];
      if (weather?.rain || weather?.clears) sounds.add("room-suite");
      if (weather?.place) {
        const level = cue.count ?? 1;
        if (level <= 3) sounds.add("room-dining");
        if (level !== 3) sounds.add("room-suite");
      }
    }
  }
  for (const slot of wanted) warmNarration(slot);
  for (const slot of sounds) {
    const url = sound(slot);
    if (url) void loadBuffer(url);
  }
}

/** Fetches one recording by its name ("plate-l2", "aft-l2-1", "nar-l2-1"), so it is ready when `narrate` asks for it. */
export function warmNarration(id: string): void {
  const url = bySlot[id];
  if (url && soundSettings().on) void loadBuffer(url);
}

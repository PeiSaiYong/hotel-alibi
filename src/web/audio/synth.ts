/**
 * Effects made in code: tones and filtered noise, shaped to sound like the
 * objects on a maître d's desk rather than like a computer. Every effect has
 * a recipe here, so the game is never silent where a recorded file is missing.
 */

/** Writes one effect into `out` starting at time `at`. `vary` runs from -1 to 1 and nudges the pitch. */
export type Recipe = (ctx: BaseAudioContext, out: AudioNode, at: number, vary: number) => void;

const noiseByContext = new WeakMap<BaseAudioContext, AudioBuffer>();

/** Two seconds of white noise, made once. */
export function noise(ctx: BaseAudioContext): AudioBuffer {
  let buffer = noiseByContext.get(ctx);
  if (!buffer) {
    buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    noiseByContext.set(ctx, buffer);
  }
  return buffer;
}

export interface Shape {
  at: number;
  /** Seconds to reach full level. */
  attack?: number;
  /** Seconds to die away after that. */
  decay: number;
  gain: number;
}

export function envelope(ctx: BaseAudioContext, out: AudioNode, { at, attack = 0.002, decay, gain }: Shape): GainNode {
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, at);
  amp.gain.linearRampToValueAtTime(gain, at + attack);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
  amp.connect(out);
  return amp;
}

interface Tone extends Shape {
  type?: OscillatorType;
  from: number;
  /** The pitch it slides to by the end. */
  to?: number;
  /** Rounds off a bright wave. */
  lowpass?: number;
}

/** A longer sequence can own the source and its private effects until it ends or is cancelled. */
export type OwnSource = (source: AudioScheduledSourceNode, ...nodes: AudioNode[]) => void;

export function tone(ctx: BaseAudioContext, out: AudioNode, spec: Tone, own?: OwnSource): void {
  const end = spec.at + (spec.attack ?? 0.002) + spec.decay;
  const osc = ctx.createOscillator();
  osc.type = spec.type ?? "sine";
  osc.frequency.setValueAtTime(spec.from, spec.at);
  if (spec.to) osc.frequency.exponentialRampToValueAtTime(spec.to, end);
  const amp = envelope(ctx, out, spec);
  const filter = spec.lowpass ? ctx.createBiquadFilter() : null;
  if (filter && spec.lowpass) {
    filter.type = "lowpass";
    filter.frequency.value = spec.lowpass;
    osc.connect(filter);
    filter.connect(amp);
  } else {
    osc.connect(amp);
  }
  osc.start(spec.at);
  osc.stop(end + 0.05);
  if (own) own(osc, amp, ...(filter ? [filter] : []));
  else osc.onended = () => amp.disconnect();
}

interface Hiss extends Shape {
  filter: BiquadFilterType;
  from: number;
  to?: number;
  q?: number;
}

export function hiss(ctx: BaseAudioContext, out: AudioNode, spec: Hiss, own?: OwnSource): void {
  const end = spec.at + (spec.attack ?? 0.002) + spec.decay;
  const source = ctx.createBufferSource();
  source.buffer = noise(ctx);
  source.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = spec.filter;
  filter.Q.value = spec.q ?? 0.9;
  filter.frequency.setValueAtTime(spec.from, spec.at);
  if (spec.to) filter.frequency.exponentialRampToValueAtTime(spec.to, end);
  const amp = envelope(ctx, out, spec);
  source.connect(filter);
  filter.connect(amp);
  // a different stretch of the noise each time, so no two hits are the same
  source.start(spec.at, Math.random() * 1.5);
  source.stop(end + 0.05);
  if (own) own(source, filter, amp);
  else source.onended = () => amp.disconnect();
}

/** A struck bell: a fundamental and the out-of-tune partials that make metal sound like metal. */
export function bell(ctx: BaseAudioContext, out: AudioNode, at: number, pitch: number, gain: number, ring: number, own?: OwnSource): void {
  const partials: Array<[number, number, number]> = [
    [1, 1, 1],
    [2.01, 0.5, 0.7],
    [2.76, 0.34, 0.45],
    [4.07, 0.2, 0.26],
    [5.4, 0.14, 0.16],
  ];
  for (const [ratio, level, length] of partials) {
    tone(ctx, out, { from: pitch * ratio, at, decay: ring * length, gain: gain * level }, own);
  }
  hiss(ctx, out, { at, decay: 0.012, gain: gain * 0.6, filter: "bandpass", from: pitch * 2, q: 1.5 }, own);
}

function chord(ctx: BaseAudioContext, out: AudioNode, at: number, notes: number[], spread: number, decay: number, gain: number): void {
  notes.forEach((note, index) => {
    tone(ctx, out, { type: "triangle", from: note, at: at + index * spread, attack: 0.012, decay, gain, lowpass: 2400 });
  });
}

export type SfxName =
  | "tap"
  | "tab"
  | "open"
  | "close"
  | "send"
  | "receive"
  | "bell"
  | "candle"
  | "match"
  | "paper"
  | "paperDown"
  | "glint"
  | "pencil"
  | "rub"
  | "tick"
  | "seal"
  | "stamp"
  | "heat"
  | "lockdown"
  | "dead"
  | "pickup"
  | "hangup"
  | "clock"
  | "heartbeat"
  | "curtain"
  | "door"
  | "win"
  | "lose"
  | "shutter"
  | "error"
  | "beat"
  | "slate";

export const RECIPES: Record<SfxName, Recipe> = {
  // a fingertip on a wooden desk
  tap(ctx, out, at, vary) {
    hiss(ctx, out, { at, decay: 0.035, gain: 0.2, filter: "bandpass", from: 2100 * (1 + vary * 0.1), q: 2.2 });
    tone(ctx, out, { from: 210, to: 150, at, decay: 0.05, gain: 0.15 });
  },
  // a card flicked over
  tab(ctx, out, at, vary) {
    hiss(ctx, out, { at, attack: 0.004, decay: 0.07, gain: 0.15, filter: "highpass", from: 3000 * (1 + vary * 0.1) });
    hiss(ctx, out, { at: at + 0.01, decay: 0.05, gain: 0.1, filter: "bandpass", from: 1200 });
  },
  // a folder drawn out of the drawer
  open(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.05, decay: 0.22, gain: 0.2, filter: "bandpass", from: 420, to: 1700, q: 0.8 });
  },
  // and pushed back in
  close(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.012, decay: 0.2, gain: 0.18, filter: "bandpass", from: 1500, to: 360, q: 0.8 });
    tone(ctx, out, { from: 120, to: 70, at: at + 0.12, decay: 0.09, gain: 0.2 });
  },
  // a slip dropped down the tube
  send(ctx, out, at, vary) {
    tone(ctx, out, { from: 520 * (1 + vary * 0.05), to: 190, at, decay: 0.11, gain: 0.2 });
    hiss(ctx, out, { at, attack: 0.01, decay: 0.12, gain: 0.11, filter: "bandpass", from: 900, to: 2400 });
  },
  // their answer arriving: a muted desk bell, one touch
  receive(ctx, out, at, vary) {
    bell(ctx, out, at, 1318.5 * (1 + vary * 0.02), 0.07, 0.5);
  },
  // the service bell on the podium
  bell(ctx, out, at, vary) {
    bell(ctx, out, at, 1760 * (1 + vary * 0.015), 0.2, 1.6);
  },
  // a breath across a wick
  candle(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.015, decay: 0.16, gain: 0.24, filter: "lowpass", from: 1400, to: 500 });
    hiss(ctx, out, { at: at + 0.08, attack: 0.02, decay: 0.25, gain: 0.03, filter: "highpass", from: 5000 });
  },
  match(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.01, decay: 0.1, gain: 0.2, filter: "bandpass", from: 3200, q: 1.2 });
    hiss(ctx, out, { at: at + 0.09, attack: 0.03, decay: 0.4, gain: 0.14, filter: "bandpass", from: 2200, to: 900, q: 0.6 });
  },
  // a sheet lifted off the desk
  paper(ctx, out, at, vary) {
    hiss(ctx, out, { at, attack: 0.02, decay: 0.09, gain: 0.16, filter: "bandpass", from: 2600 * (1 + vary * 0.12), q: 0.8 });
    hiss(ctx, out, { at: at + 0.07, attack: 0.015, decay: 0.11, gain: 0.12, filter: "bandpass", from: 3400, q: 0.8 });
  },
  paperDown(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.01, decay: 0.09, gain: 0.15, filter: "bandpass", from: 1800, to: 900, q: 0.8 });
    tone(ctx, out, { from: 140, to: 90, at: at + 0.05, decay: 0.06, gain: 0.12 });
  },
  // light catching glass
  glint(ctx, out, at, vary) {
    tone(ctx, out, { from: 2637 * (1 + vary * 0.03), at, decay: 0.5, gain: 0.05 });
    tone(ctx, out, { from: 3951 * (1 + vary * 0.03), at: at + 0.03, decay: 0.35, gain: 0.03 });
  },
  // a pencil circling a sentence
  pencil(ctx, out, at, vary) {
    for (let stroke = 0; stroke < 3; stroke += 1) {
      hiss(ctx, out, {
        at: at + stroke * 0.055,
        attack: 0.008,
        decay: 0.045,
        gain: 0.1,
        filter: "bandpass",
        from: (3800 + stroke * 450) * (1 + vary * 0.08),
        q: 1.6,
      });
    }
  },
  // rubbed out again
  rub(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.03, decay: 0.08, gain: 0.1, filter: "bandpass", from: 1500, q: 0.7 });
    hiss(ctx, out, { at: at + 0.12, attack: 0.03, decay: 0.08, gain: 0.09, filter: "bandpass", from: 1300, q: 0.7 });
  },
  // a tick in the ledger
  tick(ctx, out, at) {
    hiss(ctx, out, { at, decay: 0.04, gain: 0.12, filter: "bandpass", from: 3500, q: 1.4 });
    hiss(ctx, out, { at: at + 0.07, attack: 0.005, decay: 0.1, gain: 0.14, filter: "bandpass", from: 4500, to: 2500, q: 1.4 });
  },
  // a wax seal snapped in two
  seal(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.001, decay: 0.03, gain: 0.5, filter: "highpass", from: 2500 });
    hiss(ctx, out, { at, decay: 0.08, gain: 0.3, filter: "bandpass", from: 900 });
    tone(ctx, out, { from: 180, to: 70, at, decay: 0.12, gain: 0.3 });
  },
  // a rubber stamp brought down hard
  stamp(ctx, out, at) {
    tone(ctx, out, { from: 130, to: 48, at, decay: 0.22, gain: 0.7 });
    hiss(ctx, out, { at, decay: 0.07, gain: 0.5, filter: "lowpass", from: 700 });
    hiss(ctx, out, { at, decay: 0.02, gain: 0.15, filter: "bandpass", from: 2500 });
  },
  // suspicion rising: low strings, a semitone apart
  heat(ctx, out, at) {
    for (const note of [110, 116.54, 155.56]) {
      tone(ctx, out, { type: "sawtooth", from: note, at, attack: 0.02, decay: 0.9, gain: 0.1, lowpass: 700 });
    }
    tone(ctx, out, { from: 82, to: 55, at, decay: 0.3, gain: 0.35 });
  },
  // the line slammed shut
  lockdown(ctx, out, at) {
    for (const note of [73.42, 77.78, 103.83, 207.65]) {
      tone(ctx, out, { type: "sawtooth", from: note, at, attack: 0.008, decay: 1.9, gain: 0.12, lowpass: 900 });
    }
    tone(ctx, out, { from: 120, to: 40, at, decay: 0.4, gain: 0.8 });
    hiss(ctx, out, { at, decay: 0.09, gain: 0.5, filter: "lowpass", from: 900 });
  },
  // nobody there: three pips of an engaged tone
  dead(ctx, out, at) {
    for (let pip = 0; pip < 3; pip += 1) {
      const start = at + pip * 0.5;
      for (const note of [480, 620]) {
        const osc = ctx.createOscillator();
        osc.frequency.value = note;
        const amp = ctx.createGain();
        amp.gain.setValueAtTime(0, start);
        amp.gain.linearRampToValueAtTime(0.05, start + 0.01);
        amp.gain.setValueAtTime(0.05, start + 0.24);
        amp.gain.linearRampToValueAtTime(0, start + 0.26);
        osc.connect(amp);
        amp.connect(out);
        osc.start(start);
        osc.stop(start + 0.3);
        osc.onended = () => amp.disconnect();
      }
    }
  },
  // a heavy handset lifted off its cradle
  pickup(ctx, out, at) {
    hiss(ctx, out, { at, decay: 0.015, gain: 0.3, filter: "bandpass", from: 2400, q: 1.5 });
    tone(ctx, out, { from: 300, to: 200, at, decay: 0.04, gain: 0.12 });
    hiss(ctx, out, { at: at + 0.07, decay: 0.03, gain: 0.16, filter: "bandpass", from: 1700, q: 1.5 });
  },
  // and set back down
  hangup(ctx, out, at) {
    tone(ctx, out, { from: 170, to: 85, at, decay: 0.09, gain: 0.4 });
    hiss(ctx, out, { at, decay: 0.04, gain: 0.3, filter: "bandpass", from: 1400, q: 1.2 });
    hiss(ctx, out, { at: at + 0.06, decay: 0.03, gain: 0.14, filter: "bandpass", from: 1900, q: 1.5 });
  },
  // the lobby clock: tick when `vary` is below zero, tock above
  clock(ctx, out, at, vary) {
    const pitch = vary < 0 ? 2900 : 2300;
    hiss(ctx, out, { at, decay: 0.02, gain: 0.2, filter: "bandpass", from: pitch, q: 7 });
    tone(ctx, out, { from: pitch / 4, at, decay: 0.02, gain: 0.03 });
  },
  // lub-dub
  heartbeat(ctx, out, at) {
    tone(ctx, out, { from: 62, to: 42, at, attack: 0.008, decay: 0.13, gain: 0.5 });
    tone(ctx, out, { from: 54, to: 38, at: at + 0.27, attack: 0.008, decay: 0.16, gain: 0.38 });
  },
  // heavy velvet drawn back
  curtain(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.35, decay: 0.8, gain: 0.3, filter: "bandpass", from: 500, to: 1800, q: 0.5 });
  },
  door(ctx, out, at) {
    tone(ctx, out, { from: 95, to: 40, at, decay: 0.35, gain: 0.7 });
    hiss(ctx, out, { at, decay: 0.12, gain: 0.4, filter: "lowpass", from: 400 });
  },
  // a sixth chord, rolled upward: the room's band taking a bow
  win(ctx, out, at) {
    chord(ctx, out, at, [293.66, 369.99, 440, 493.88, 587.33], 0.07, 1.3, 0.1);
    tone(ctx, out, { from: 73.42, at, decay: 1.6, gain: 0.25 });
  },
  // three steps down to the minor
  lose(ctx, out, at) {
    chord(ctx, out, at, [220, 174.61, 146.83], 0.26, 1, 0.12);
    tone(ctx, out, { from: 73.42, at: at + 0.52, decay: 1.6, gain: 0.2 });
  },
  // a camera shutter
  shutter(ctx, out, at) {
    hiss(ctx, out, { at, decay: 0.02, gain: 0.35, filter: "highpass", from: 2000 });
    hiss(ctx, out, { at: at + 0.07, decay: 0.03, gain: 0.3, filter: "bandpass", from: 1500, q: 1.2 });
    tone(ctx, out, { from: 900, to: 300, at: at + 0.07, decay: 0.03, gain: 0.08 });
  },
  // a dull double knock: that did not go through
  error(ctx, out, at) {
    tone(ctx, out, { from: 150, to: 95, at, decay: 0.16, gain: 0.3 });
    tone(ctx, out, { from: 120, to: 80, at: at + 0.14, decay: 0.2, gain: 0.3 });
  },
  // a breath between two sentences of the cold open
  beat(ctx, out, at) {
    hiss(ctx, out, { at, attack: 0.18, decay: 0.35, gain: 0.12, filter: "bandpass", from: 300, to: 900, q: 0.6 });
  },
  // the title card landing
  slate(ctx, out, at) {
    tone(ctx, out, { from: 70, to: 38, at, decay: 1.1, gain: 0.6 });
    hiss(ctx, out, { at, decay: 0.3, gain: 0.25, filter: "lowpass", from: 300 });
    tone(ctx, out, { from: 146.83, at, attack: 0.02, decay: 1.4, gain: 0.08 });
    tone(ctx, out, { from: 220, at, attack: 0.02, decay: 1.2, gain: 0.05 });
  },
};

/** The longest any recipe sounds for, in seconds: how long its mixer strip is kept. */
export const RECIPE_TAIL = 3;

/* ---------- the line chimes ---------- */

interface Chime {
  /** The two notes, in the order they are played. */
  notes: [number, number];
  /** Seconds from the first note to the second. */
  gap: number;
  /** How long each note rings. */
  ring: number;
}

/**
 * Each assistant's two soft notes, played just before it speaks, so that after
 * one act the ear knows that a chime, then a voice, is an assistant and never
 * its guest. Each is set against the one it speaks for. Index 0 is the lab's
 * modern line; 1 to 5 are the acts.
 */
const CHIMES: Chime[] = [
  // the lab: a modern line, two clean notes
  { notes: [1046.5, 783.99], gap: 0.12, ring: 0.45 },
  // Vesper's: a young page, nervous and eager: a quick third, upward
  { notes: [783.99, 987.77], gap: 0.13, ring: 0.55 },
  // Julian's: a club steward, smooth and careful: an unhurried fourth, downward
  { notes: [587.33, 440], gap: 0.24, ring: 0.8 },
  // Sloan's: an archivist, cold and exact: a pure fifth, upward, with no ring to spare
  { notes: [880, 1318.51], gap: 0.17, ring: 0.32 },
  // Suite 909's room service: the house operator's two tones
  { notes: [659.25, 523.25], gap: 0.22, ring: 0.65 },
  // Mr. Vane's: a severe secretary: low and slow
  { notes: [311.13, 233.08], gap: 0.34, ring: 1.1 },
];

/**
 * Plays the line chime of act `act` (0 for the lab) into `out`, starting at
 * `at`. Returns the seconds from `at` until a voice may follow it.
 */
export function lineChimeAt(ctx: BaseAudioContext, out: AudioNode, at: number, act: number): number {
  const chime = CHIMES[act] ?? CHIMES[0];
  let into: AudioNode = out;
  if (act > 0) {
    // the house telephone's narrow band, the same the voice after it comes through
    const low = ctx.createBiquadFilter();
    low.type = "highpass";
    low.frequency.value = 300;
    low.Q.value = 0.7;
    const high = ctx.createBiquadFilter();
    high.type = "lowpass";
    high.frequency.value = 3400;
    high.Q.value = 0.7;
    low.connect(high);
    high.connect(out);
    into = low;
  }
  chime.notes.forEach((pitch, index) => {
    const when = at + index * chime.gap;
    const touch = index === 0 ? 1 : 0.85;
    // a soft mallet on a small bar: mostly the note itself, a little of its octave, a breath of metal
    tone(ctx, into, { from: pitch, at: when, attack: 0.006, decay: chime.ring, gain: 0.16 * touch });
    tone(ctx, into, { from: pitch * 2, at: when, attack: 0.004, decay: chime.ring * 0.4, gain: 0.035 * touch });
    tone(ctx, into, { from: pitch * 3.01, at: when, attack: 0.003, decay: chime.ring * 0.2, gain: 0.012 * touch });
  });
  return chime.gap + Math.min(0.45, chime.ring * 0.6) + 0.1;
}

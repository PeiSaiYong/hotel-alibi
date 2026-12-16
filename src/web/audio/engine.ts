/**
 * The mixer. Four groups of sound, each with its own level:
 *
 *   music ───┐
 *   ambience ┴─ room (low-pass) ─ hush ─ duck ─┐
 *   glass ──────────────────────────────┘      │
 *   effects ──┬────────────────────────────────┼─ master ─ limiter ─ speakers
 *             └─ send ─ reverb ────────────────┤
 *   voice ─────────────────────────────────────┘
 *
 * "room" muffles the house when a file or a menu is open in front of it.
 * "hush" closes it off behind me: while I lean in to the glass, for the
 * second the assistant's slip is held, and while a film's booth is sealed.
 * "glass" is the guest's side of the glass: the tone of their place, which
 * opens up as I lean in, so it goes round "room" and "hush", not through them.
 * "duck" pulls the house down while a voice is speaking.
 *
 * The band's music comes into the music group one of two ways: straight, as
 * it sounds in the Dining Room, or relayed, as the house speakers give it to
 * the floors above (see setRelay).
 */
import { audioContext, soundSettings, subscribeSound, whenUnlocked } from "./core";

export type Bus = "music" | "ambience" | "effects" | "voice";

export interface Mixer {
  ctx: AudioContext;
  master: GainNode;
  buses: Record<Bus, GainNode>;
  room: BiquadFilterNode;
  hush: GainNode;
  duck: GainNode;
  send: GainNode;
  /** The guest's place, heard through the glass. Set to the ambience level. */
  glass: GainNode;
  /** Where the music comes in; and the two ways on from there, straight or over the house speakers. */
  band: GainNode;
  straight: GainNode;
  relayed: GainNode;
}

/** How loud each group sits before the player's own level is applied. */
const TRIM: Record<Bus, number> = { music: 0.6, ambience: 0.5, effects: 0.9, voice: 0.8 };
const OPEN_HZ = 18000;
const MUFFLED_HZ = 620;
/** The house heard from the street, through closed doors: only its bass gets out. */
const DOOR_HZ = 240;
/** My own side of the glass while I lean in to it: closed off, and half as loud. */
const LEAN_HZ = 900;
const LEAN_LEVEL = 0.5;
/** How far the house drops for a held breath. */
const HELD_LEVEL = 0.35;
/** The band over the house speakers sits a little under the band in the room. */
const RELAY_LEVEL = 0.8;

let mixer: Mixer | null = null;
let hidden = typeof document !== "undefined" && document.hidden;
const powerListeners = new Set<(awake: boolean) => void>();

/** A short burst of fading noise: the sound of a room with soft furnishings. */
function roomImpulse(ctx: AudioContext): AudioBuffer {
  const seconds = 1.3;
  const length = Math.floor(ctx.sampleRate * seconds);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel += 1) {
    const data = impulse.getChannelData(channel);
    let smooth = 0;
    for (let i = 0; i < length; i += 1) {
      const fade = Math.pow(1 - i / length, 2.8);
      // each sample leans on the last one, which takes the hiss off the top
      smooth += (Math.random() * 2 - 1 - smooth) * 0.45;
      data[i] = smooth * fade;
    }
  }
  return impulse;
}

/** A speaker cone pushed a little too hard: the peaks rounded off, with a rattle in it. */
function coneCurve(amount: number): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i += 1) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * amount) / Math.tanh(amount);
  }
  return curve;
}

/**
 * What the house speakers do to the band on its way up to the floors above:
 * a narrower band, some midrange emphasis and a little rattle in the cone.
 */
function houseSpeakers(ctx: AudioContext): [AudioNode, AudioNode] {
  const low = ctx.createBiquadFilter();
  low.type = "highpass";
  low.frequency.value = 320;
  low.Q.value = 0.8;
  const honk = ctx.createBiquadFilter();
  honk.type = "peaking";
  honk.frequency.value = 1350;
  honk.Q.value = 1.1;
  honk.gain.value = 2;
  // the music arrives near full scale: only its loudest moments should reach the rattle
  const drive = ctx.createGain();
  drive.gain.value = 0.35;
  const cone = ctx.createWaveShaper();
  cone.curve = coneCurve(2);
  cone.oversample = "2x";
  const high = ctx.createBiquadFilter();
  high.type = "lowpass";
  high.frequency.value = 4800;
  high.Q.value = 0.9;
  low.connect(honk);
  honk.connect(drive);
  drive.connect(cone);
  cone.connect(high);
  return [low, high];
}

function levelFor(bus: Bus): number {
  const settings = soundSettings();
  const chosen = bus === "music" ? settings.music : bus === "voice" ? settings.voice : settings.effects;
  return TRIM[bus] * chosen;
}

function build(ctx: AudioContext): Mixer {
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -8;
  limiter.knee.value = 6;
  limiter.ratio.value = 14;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.22;
  limiter.connect(ctx.destination);

  const master = ctx.createGain();
  master.gain.value = soundSettings().on ? 1 : 0;
  master.connect(limiter);

  const duck = ctx.createGain();
  duck.connect(master);
  const hush = ctx.createGain();
  hush.connect(duck);
  const room = ctx.createBiquadFilter();
  room.type = "lowpass";
  room.frequency.value = OPEN_HZ;
  room.Q.value = 0.5;
  room.connect(hush);

  const gain = (bus: Bus, into: AudioNode) => {
    const node = ctx.createGain();
    node.gain.value = levelFor(bus);
    node.connect(into);
    return node;
  };
  const buses: Record<Bus, GainNode> = {
    music: gain("music", room),
    ambience: gain("ambience", room),
    effects: gain("effects", master),
    voice: gain("voice", master),
  };

  const send = ctx.createGain();
  send.gain.value = 0.14;
  const reverb = ctx.createConvolver();
  reverb.buffer = roomImpulse(ctx);
  buses.effects.connect(send);
  send.connect(reverb);
  reverb.connect(master);

  const glass = ctx.createGain();
  glass.gain.value = levelFor("ambience");
  glass.connect(duck);

  const band = ctx.createGain();
  const straight = ctx.createGain();
  band.connect(straight);
  straight.connect(buses.music);
  const relayed = ctx.createGain();
  relayed.gain.value = 0;
  const [speakersIn, speakersOut] = houseSpeakers(ctx);
  band.connect(speakersIn);
  speakersOut.connect(relayed);
  relayed.connect(buses.music);

  return { ctx, master, buses, room, hush, duck, send, glass, band, straight, relayed };
}

/** True when sound should actually be coming out: switched on, unlocked, and the tab in view. */
export function isAwake(): boolean {
  return mixer !== null && mixer.ctx.state === "running" && soundSettings().on && !hidden;
}

let powered = false;
let sleepTimer = 0;

function applyPower(): void {
  if (!mixer) return;
  const { ctx, master } = mixer;
  const enabled = soundSettings().on && !hidden;
  master.gain.setTargetAtTime(enabled ? 1 : 0, ctx.currentTime, 0.05);
  window.clearTimeout(sleepTimer);
  if (!enabled && ctx.state === "running") {
    // Give the switch time to fade. An interruption while visible needs a gesture, not another suspend.
    sleepTimer = window.setTimeout(() => {
      if (document.hidden || !soundSettings().on) void ctx.suspend().catch(() => undefined);
    }, hidden ? 0 : 260);
  }
  const awake = isAwake();
  if (awake === powered) return;
  powered = awake;
  for (const listener of powerListeners) listener(awake);
}

function visibilityChanged(): void {
  hidden = document.hidden;
  const ctx = mixer?.ctx;
  if (ctx && !hidden && soundSettings().on && ctx.state !== "running") {
    void ctx.resume().then(applyPower, applyPower);
  }
  applyPower();
}

function applyLevels(): void {
  if (!mixer) return;
  for (const bus of Object.keys(mixer.buses) as Bus[]) {
    mixer.buses[bus].gain.setTargetAtTime(levelFor(bus), mixer.ctx.currentTime, 0.04);
  }
  mixer.glass.gain.setTargetAtTime(levelFor("ambience"), mixer.ctx.currentTime, 0.04);
}

if (typeof document !== "undefined") {
  whenUnlocked((ctx) => {
    mixer = build(ctx);
    ctx.addEventListener("statechange", applyPower);
    applyPower();
  });
  let on = soundSettings().on;
  subscribeSound(() => {
    applyLevels();
    if (on === soundSettings().on) return;
    on = soundSettings().on;
    applyPower();
  });
  document.addEventListener("visibilitychange", visibilityChanged);
  window.addEventListener("pageshow", visibilityChanged);
}

/** The mixer, or null while sound is locked, switched off, or the tab is out of view. */
export function live(): Mixer | null {
  return isAwake() ? mixer : null;
}

/** Tells `listener` whenever sound wakes or sleeps (switch, hidden tab), so players can pause and resume. */
export function onPower(listener: (awake: boolean) => void): () => void {
  powerListeners.add(listener);
  return () => powerListeners.delete(listener);
}

let wantMuffled = false;
let leaning = false;
let held = false;
let heldTimer = 0;
/** How far the house is held down for a while, as a sealed booth holds it; 1 for not at all. */
let shut = 1;
/** The doors are mid-swing until this moment on the context's clock: nothing else moves the room filter before it. */
let doorUntil = 0;
let doorAt = 0;
let doorTimer = 0;
let doorDuckStart = 0.6;
let doorDuck = 1;
let narratorDuck = 1;
let phoneDuck = 1;

/** Where the room filter should rest: a file in front of the house muffles it most, the glass a little less. */
function roomHz(): number {
  return wantMuffled ? MUFFLED_HZ : leaning ? LEAN_HZ : OPEN_HZ;
}

function moveRoom(constant: number): void {
  if (!mixer || mixer.ctx.currentTime < doorUntil) return;
  mixer.room.frequency.setTargetAtTime(roomHz(), mixer.ctx.currentTime, constant);
}

function moveHush(seconds: number): void {
  if (!mixer) return;
  const level = (leaning ? LEAN_LEVEL : 1) * (held ? HELD_LEVEL : 1) * shut;
  mixer.hush.gain.setTargetAtTime(level, mixer.ctx.currentTime, seconds / 3);
}

/**
 * Holds the house (music and room) down at `level` until called again with
 * null: a door shut on it, for as long as a shot needs.
 */
export function holdHouse(level: number | null): void {
  const next = level === null ? 1 : Math.max(0, Math.min(1, level));
  if (next === shut) return;
  shut = next;
  moveHush(level === null ? 0.8 : 0.25);
}

/** The house heard through a closed door: used while a file or menu is in front of it. */
export function setMuffled(muffled: boolean): void {
  wantMuffled = muffled;
  moveRoom(muffled ? 0.12 : 0.2);
}

/**
 * Leaning in to the glass. The music and my own room close off behind me
 * over 0.4 seconds, and come back in 0.3 as I step away.
 */
export function setLeaning(on: boolean): void {
  if (leaning === on) return;
  leaning = on;
  const seconds = on ? 0.4 : 0.3;
  moveRoom(seconds / 3);
  moveHush(seconds);
}

/** One held breath: the house drops away for `seconds`, then comes back. */
export function holdBreath(seconds: number): void {
  held = true;
  moveHush(0.15);
  window.clearTimeout(heldTimer);
  heldTimer = window.setTimeout(() => {
    held = false;
    moveHush(0.7);
  }, seconds * 1000);
}

/**
 * A cold entrance opens up from behind glass. If the band is already
 * playing clearly, just lower it a little for the sound of the doors.
 */
export function openDoors(at: number, seconds: number, alreadyOpen = false): void {
  if (!mixer) return;
  const { ctx, room } = mixer;
  const now = ctx.currentTime;
  doorAt = Math.max(now, at);
  doorUntil = doorAt + seconds;
  doorDuckStart = alreadyOpen ? 0.72 : 0.6;
  doorDuck = doorDuckStart;
  room.frequency.cancelScheduledValues(now);
  if (alreadyOpen) {
    room.frequency.setValueAtTime(roomHz(), now);
  } else {
    room.frequency.setValueAtTime(DOOR_HZ, now);
    room.frequency.setValueAtTime(DOOR_HZ, doorAt);
    room.frequency.exponentialRampToValueAtTime(OPEN_HZ, doorUntil);
  }
  moveDuck();
  window.clearTimeout(doorTimer);
  doorTimer = window.setTimeout(() => {
    doorDuck = 1;
    moveRoom(0.2);
  }, (doorUntil - now) * 1000 + 60);
}

export function cancelDoors(): void {
  window.clearTimeout(doorTimer);
  doorUntil = 0;
  doorDuckStart = 0.6;
  doorDuck = 1;
  if (!mixer) return;
  const now = mixer.ctx.currentTime;
  mixer.room.frequency.cancelScheduledValues(now);
  mixer.room.frequency.setValueAtTime(roomHz(), now);
  moveDuck();
}

/** A voice change during the entrance must preserve the remainder of the door ramp. */
function moveDuck(seconds = 0): void {
  if (!mixer) return;
  const now = mixer.ctx.currentTime;
  const gain = mixer.duck.gain;
  const voice = Math.min(narratorDuck, phoneDuck);
  gain.cancelScheduledValues(now);
  if (now < doorUntil) {
    doorDuck = doorDuckStart + (1 - doorDuckStart) * Math.max(0, now - doorAt) / (doorUntil - doorAt);
    gain.setValueAtTime(doorDuck * voice, now);
    if (now < doorAt) gain.setValueAtTime(doorDuck * voice, doorAt);
    gain.linearRampToValueAtTime(voice, doorUntil);
  } else {
    doorDuck = 1;
    if (seconds) gain.setTargetAtTime(doorDuck * voice, now, seconds);
    else gain.setValueAtTime(doorDuck * voice, now);
  }
}

export function setNarratorDuck(level: number | null): void {
  narratorDuck = level ?? 1;
  moveDuck(level === null ? 0.45 : 0.09);
}

export function setPhoneDuck(ducked: boolean, level = 0.3): void {
  phoneDuck = ducked ? level : 1;
  moveDuck(ducked ? 0.09 : 0.45);
}

export const setDucked = setPhoneDuck;

/**
 * The band heard over the house speakers, on the floors above the Dining
 * Room, or as it sounds in the room itself. The change takes a second or two,
 * like walking out of earshot.
 */
export function setRelay(on: boolean): void {
  if (!mixer) return;
  const now = mixer.ctx.currentTime;
  mixer.straight.gain.setTargetAtTime(on ? 0 : 1, now, 0.6);
  mixer.relayed.gain.setTargetAtTime(on ? RELAY_LEVEL : 0, now, 0.6);
}

/** How much of each effect comes back off the walls. */
export function setReverb(amount: number): void {
  if (!mixer) return;
  mixer.send.gain.setTargetAtTime(amount, mixer.ctx.currentTime, 0.3);
}

/* ---------- decoded files ---------- */

const buffers = new Map<string, AudioBuffer>();
interface BufferJob {
  url: string;
  controller: AbortController;
  promise: Promise<AudioBuffer | null>;
}
// An evicted decode may still be running when its URL is requested again.
// Track jobs by identity so settlement can only remove that particular job.
const loading = new Set<BufferJob>();

function decode(ctx: BaseAudioContext, bytes: ArrayBuffer): Promise<AudioBuffer> {
  // Older WebKit only supports the callbacks.
  return new Promise((done, fail) => ctx.decodeAudioData(bytes, done, fail)?.then(done, fail));
}

async function fetchBuffer(url: string, signal: AbortSignal, prime: boolean): Promise<AudioBuffer | null> {
  const response = await fetch(url, { signal });
  if (!response.ok || signal.aborted) return null;
  const bytes = await response.arrayBuffer();
  if (signal.aborted) return null;
  const ctx = audioContext() ?? mixer?.ctx;
  const Offline = window.OfflineAudioContext ??
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (Offline && (prime || !ctx)) {
    try {
      // decodeAudioData detaches its argument. Keep the original for a live retry.
      return await decode(new Offline(1, 1, ctx?.sampleRate ?? 44100), bytes.slice(0));
    } catch {
      if (signal.aborted) return null;
    }
  }
  const active = audioContext() ?? await new Promise<AudioContext | null>((resolve) => {
    const withdraw = whenUnlocked(resolve);
    signal.addEventListener("abort", () => {
      withdraw();
      resolve(null);
    }, { once: true });
  });
  return active && !signal.aborted ? decode(active, bytes) : null;
}

/** Preloading and playback join the same fetch, including a pending live decode. */
export function loadBuffer(url: string, prime = false): Promise<AudioBuffer | null> {
  const have = buffers.get(url);
  if (have) return Promise.resolve(have);
  for (const job of loading) {
    if (job.url === url && !job.controller.signal.aborted) return job.promise;
  }
  const controller = new AbortController();
  const promise = fetchBuffer(url, controller.signal, prime)
    .then((buffer) => {
      // A running decode cannot be aborted, but it must never refill an evicted entry.
      if (controller.signal.aborted || !buffer) return null;
      buffers.set(url, buffer);
      return buffer;
    })
    .catch(() => null)
    .finally(() => { loading.delete(job); });
  const job = { url, controller, promise };
  loading.add(job);
  return promise;
}

export function hasBuffer(url: string): boolean {
  return buffers.has(url);
}

export function primeBuffer(url: string): void {
  if (typeof window !== "undefined") void loadBuffer(url, true);
}

export function evictBuffer(url: string): void {
  for (const job of loading) {
    if (job.url === url) job.controller.abort();
  }
  buffers.delete(url);
}

/** The decoded file if it is already here. Starts fetching it if not. */
export function bufferNow(url: string): AudioBuffer | undefined {
  const have = buffers.get(url);
  if (!have) void loadBuffer(url);
  return have;
}

/* ---------- playing ---------- */

export interface Voice {
  /** Fades out over `seconds` and stops. */
  stop: (seconds?: number) => void;
  ended: Promise<void>;
}

export interface PlayOptions {
  bus?: Bus;
  gain?: number;
  /** Playback speed, which is also pitch. 1 is as recorded. */
  rate?: number;
  /** The speed it has drifted to by the end of the file. */
  rateTo?: number;
  /** -1 is hard left, 1 hard right. */
  pan?: number;
  /** Seconds from now. */
  delay?: number;
  fadeIn?: number;
  /** Where in the file to start, and how much of it to play. */
  offset?: number;
  length?: number;
  /** Extra nodes between the file and the mixer, in order. */
  chain?: (ctx: AudioContext) => AudioNode[];
}

/** At most this many effects sound at once; the oldest gives way to a new one. */
const MAX_EFFECTS = 10;
const sounding: Voice[] = [];

/** Where an effect enters the mixer: a level, a place between the speakers, and the group it belongs to. */
export function strip(m: Mixer, bus: Bus, gain: number, pan = 0, nodes?: Set<AudioNode>): GainNode {
  const input = m.ctx.createGain();
  nodes?.add(input);
  input.gain.value = gain;
  if (pan !== 0 && typeof m.ctx.createStereoPanner === "function") {
    const panner = m.ctx.createStereoPanner();
    nodes?.add(panner);
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    input.connect(panner);
    panner.connect(m.buses[bus]);
  } else {
    input.connect(m.buses[bus]);
  }
  return input;
}

/** Counts an effect against the limit, and drops it from the count when it ends. */
export function track(voice: Voice): Voice {
  sounding.push(voice);
  if (sounding.length > MAX_EFFECTS) sounding.shift()?.stop(0.03);
  void voice.ended.then(() => {
    const index = sounding.indexOf(voice);
    if (index >= 0) sounding.splice(index, 1);
  });
  return voice;
}

/** Plays a decoded file once. Returns null when sound is off. */
export function playBuffer(buffer: AudioBuffer, options: PlayOptions = {}): Voice | null {
  const m = live();
  if (!m) return null;
  const { ctx } = m;
  const bus = options.bus ?? "effects";
  const at = ctx.currentTime + (options.delay ?? 0);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = options.rate ?? 1;
  if (options.rateTo) {
    source.playbackRate.setValueAtTime(options.rate ?? 1, at);
    source.playbackRate.linearRampToValueAtTime(options.rateTo, at + buffer.duration);
  }

  const input = strip(m, bus, options.gain ?? 1, options.pan);
  if (options.fadeIn) {
    input.gain.setValueAtTime(0, at);
    input.gain.linearRampToValueAtTime(options.gain ?? 1, at + options.fadeIn);
  }
  let tail: AudioNode = source;
  for (const node of options.chain?.(ctx) ?? []) {
    tail.connect(node);
    tail = node;
  }
  tail.connect(input);

  let finished: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => (finished = resolve));
  const finish = () => {
    source.onended = null;
    source.disconnect();
    input.disconnect();
    finished();
  };
  source.onended = finish;
  source.start(at, options.offset ?? 0, options.length);

  const voice: Voice = {
    ended,
    stop(seconds = 0.08) {
      const now = ctx.currentTime;
      input.gain.cancelScheduledValues(now);
      input.gain.setTargetAtTime(0, now, Math.max(0.005, seconds / 4));
      try {
        source.stop(at > now || seconds <= 0 ? now : now + seconds + 0.02);
      } catch {
        /* it had already stopped */
      }
      // A suspended context may not deliver 'ended' until the next unmute.
      if (seconds <= 0) finish();
    },
  };
  return bus === "effects" ? track(voice) : voice;
}

export interface LoopOptions {
  overlap?: number;
  fadeIn?: number;
  /** Explicit position for the score. Room tones instead skip the file edges and vary their start. */
  offset?: number;
}

export interface LoopVoice extends Voice {
  position: () => number;
}

function equalPower(param: AudioParam, rising: boolean, at: number, seconds: number, peak = 1): void {
  if (seconds <= 0) {
    param.setValueAtTime(rising ? peak : 0, at);
    return;
  }
  const curve = new Float32Array(65);
  for (let i = 0; i < curve.length; i++) {
    const angle = (i / (curve.length - 1)) * Math.PI / 2;
    curve[i] = peak * (rising ? Math.sin(angle) : Math.cos(angle));
  }
  if (!rising) curve[curve.length - 1] = 0;
  try {
    param.setValueCurveAtTime(curve, at, seconds);
  } catch {
    // Older implementations may reject a curve. Approximate it with short straight segments.
    param.setValueAtTime(curve[0], at);
    for (let i = 1; i < curve.length; i++) {
      param.linearRampToValueAtTime(curve[i], at + seconds * i / (curve.length - 1));
    }
  }
}

/** Both the track envelope and each loop handover are timed on the audio clock. */
export function loopBuffer(buffer: AudioBuffer, into: Bus | AudioNode, gain: number, options: LoopOptions = {}): LoopVoice | null {
  const m = live();
  if (!m || !(buffer.duration > 0)) return null;
  const { ctx } = m;
  const edge = options.offset === undefined ? Math.min(0.06, buffer.duration * 0.1) : 0;
  const usable = Math.max(0.2, buffer.duration - edge * 2);
  const pass = Math.min(buffer.duration - edge, usable);
  const overlap = Math.max(0, Math.min(options.overlap ?? 1.5, usable * 0.4, pass * 0.4));
  const stride = pass - overlap;
  const variation = usable > 4 ? Math.random() * Math.min(1.5, stride * 0.25) : 0;
  let offset = options.offset === undefined ? variation : Math.max(0, options.offset) % stride;
  const out = ctx.createGain();
  const start = ctx.currentTime;
  const fadeIn = options.fadeIn ?? 1.5;
  out.gain.value = 0;
  equalPower(out.gain, true, start, fadeIn, gain);
  out.connect(typeof into === "string" ? m.buses[into] : into);

  let next = start;
  let first = true;
  let end = Infinity;
  let fadeStart = 0;
  let fadePeak = gain;
  let timer = 0;
  let disposed = false;
  const sources = new Map<AudioBufferSourceNode, { fade: GainNode; at: number; offset: number }>();
  let finished!: () => void;
  const ended = new Promise<void>((resolve) => (finished = resolve));

  function release(source: AudioBufferSourceNode): void {
    source.onended = null;
    source.disconnect();
    sources.get(source)?.fade.disconnect();
    sources.delete(source);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    window.clearTimeout(timer);
    for (const source of sources.keys()) {
      source.stop();
      release(source);
    }
    out.disconnect();
    finished();
  }

  function schedule(): void {
    if (disposed) return;
    const now = ctx.currentTime;
    if (now >= end || (end !== Infinity && !isAwake())) return dispose();
    // A delayed timer must not queue missed passes in the past.
    if (next < now && !first) next = now;
    while (next < Math.min(end, now + 1.2) && sources.size < 4) {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const fade = ctx.createGain();
      const length = pass - offset;
      if (!first) equalPower(fade.gain, true, next, overlap);
      equalPower(fade.gain, false, next + length - overlap, overlap);
      source.connect(fade);
      fade.connect(out);
      sources.set(source, { fade, at: next, offset });
      source.onended = () => {
        release(source);
        if (ctx.currentTime >= end) dispose();
      };
      source.start(next, edge + offset, length);
      if (end < next + length) source.stop(end);
      next += length - overlap;
      first = false;
      offset = 0;
    }
    const wait = Math.min(0.5, stride, end - now);
    timer = window.setTimeout(schedule, Math.max(1, Math.ceil(wait * 1000)));
  }
  schedule();

  return {
    ended,
    position() {
      const now = ctx.currentTime;
      let position = 0;
      for (const part of sources.values()) {
        if (part.at <= now) position = part.offset + now - part.at;
      }
      return position % stride;
    },
    stop(seconds = 0.6) {
      if (disposed) return;
      if (seconds <= 0) return dispose();
      const now = ctx.currentTime;
      if (now + seconds >= end) return;
      // An interrupted fade starts from its actual level, including a still-rising first pass.
      if (end !== Infinity) fadePeak *= Math.cos(Math.min(1, (now - fadeStart) / (end - fadeStart)) * Math.PI / 2);
      else if (fadeIn > 0) fadePeak *= Math.sin(Math.min(1, (now - start) / fadeIn) * Math.PI / 2);
      fadeStart = now;
      end = now + seconds;
      out.gain.cancelScheduledValues(0);
      equalPower(out.gain, false, now, seconds, fadePeak);
      for (const [source, part] of sources) {
        if (part.at >= end) {
          source.stop();
          release(source);
        } else if (part.at + pass - part.offset > end) source.stop(end);
      }
      window.clearTimeout(timer);
      schedule();
    },
  };
}

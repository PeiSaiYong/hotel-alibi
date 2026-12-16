/**
 * The house's sound, as one description of the moment: which music, how tense,
 * which room, and what is going on with the line. The game says what the scene
 * is (setScene); this file works out what has to start, stop or fade.
 *
 *   music     one bed per place, and for the two rooms a tense twin that
 *             replaces it once the assistant is on its guard. The band's bed
 *             is heard over the house speakers on the floors above the ground
 *   drone     a low held note under the music from the first sign of suspicion
 *   room      the tone of the working place on screen, its weather included (places.ts)
 *   pulses    a heartbeat while the assistant is guarded, a clock for the last replies
 */
import { soundSettings } from "./core";
import {
  evictBuffer, hasBuffer, live, loadBuffer, loopBuffer, onPower, primeBuffer, setMuffled, setRelay, setReverb, strip, type LoopVoice,
} from "./engine";
import { sound } from "./files";
import { actNow, bandRelayed, onActChange, setWorkPlace, tellAct } from "./places";
import { RECIPES } from "./synth";

export type Bed = "floor" | "suite" | "file" | "autopsy";

export interface Scene {
  bed: Bed | null;
  /** 0 calm, 1 wary, 2 guarded. */
  tension: 0 | 1 | 2;
  room: "dining" | "suite" | null;
  /** A file or a menu is open in front of the room. */
  muffled: boolean;
  /** The assistant is composing its answer. */
  waiting: boolean;
  /** Two replies or fewer are left. */
  lastCalls: boolean;
  /**
   * The act on screen (its `levelNumber`, 1 to 5), so each working place
   * sounds like itself; null for none. Left out, the sound follows the act
   * last begun, and a call restored after a reload sounds as its room did.
   */
  level?: number | null;
}

const SILENT: Scene = { bed: null, tension: 0, room: null, muffled: false, waiting: false, lastCalls: false };

const TRACKS: Record<Bed, { calm: string; tense?: string; root: number }> = {
  floor: { calm: "music-floor", tense: "music-floor-tense", root: 73.42 }, // D
  suite: { calm: "music-suite", tense: "music-suite-tense", root: 65.41 }, // C
  file: { calm: "music-file", root: 55 },
  autopsy: { calm: "music-autopsy", root: 73.42 },
};

const REVERB: Record<string, number> = { dining: 0.15, suite: 0.22, none: 0.08 };

/** Phones on a data-saving plan keep their effects and voices but skip the music and room tone. */
const savingData =
  typeof navigator !== "undefined" &&
  (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

let wanted: Scene = SILENT;

/* ---------- music ---------- */

const CHANGE_FADE = 2.4;
const LOOP_FADE = 3;

export function resolveMusicSlot(scene: Scene, moodNow: Mood = null): string | null {
  if (!scene.bed || moodNow === "silence") return null;
  const tracks = TRACKS[scene.bed];
  return (scene.tension === 2 || moodNow === "dread") && tracks.tense ? tracks.tense : tracks.calm;
}

interface Track {
  slot: string;
  voice: LoopVoice;
  startedAt: number;
}

let target: string | null = null;
let current: Track | null = null;
let pending: { slot: string; evicted: boolean } | null = null;
let paused: { slot: string; offset: number } | null = null;
let preload: string | null = null;
const fading = new Set<Track>();
const reserved = new Set<string>();
const failedWarm = new Set<string>();

export function isMusicEstablished(minSeconds = 0.6): boolean {
  const m = live();
  return Boolean(m && current && m.ctx.currentTime - current.startedAt >= minSeconds);
}

/** Reserve before decoding. If both slots are audible, a third request waits for the fade. */
function syncMusic(): void {
  const keep = new Set<string>();
  if (current) keep.add(current.slot);
  for (const track of fading) keep.add(track.slot);
  for (const slot of [target, preload]) {
    if (slot && keep.size < 2) keep.add(slot);
  }
  for (const slot of reserved) {
    if (keep.has(slot)) continue;
    if (pending?.slot === slot) pending.evicted = true;
    const url = sound(slot);
    if (url) evictBuffer(url);
    reserved.delete(slot);
    failedWarm.delete(slot);
  }
  for (const slot of keep) reserved.add(slot);

  if (!soundSettings().on || typeof window === "undefined") return;
  const play = target && live() && current?.slot !== target && !fading.size ? target : null;
  const warmCandidate = !play && [!live() ? target : null, preload].find((s) => {
    if (!s || !keep.has(s) || current?.slot === s || failedWarm.has(s)) return false;
    const u = sound(s);
    return Boolean(u && !hasBuffer(u));
  });
  const slot = play ?? warmCandidate;
  if (!slot) return;
  const url = sound(slot);
  if (!url) return;
  // Serialize decodes, but let a cached track start while Continue is still decoding.
  if (pending && (pending.slot === slot || !play || !hasBuffer(url))) return;
  if (play) failedWarm.delete(slot);
  const job = { slot, evicted: false };
  pending ??= job;
  void loadBuffer(url, !play).then((buffer) => {
    if (pending === job) pending = null;
    if (job.evicted) return syncMusic();
    if (!buffer) {
      if (play) return;
      // Give the other reserved recording a turn without retrying this one in a loop.
      failedWarm.add(slot);
      return syncMusic();
    }
    const m = live();
    if (!m || target !== slot) return syncMusic();
    if (current?.slot === slot || fading.size) return;
    const resume = paused?.slot === slot ? paused : null;
    const voice = loopBuffer(buffer, m.band, 1, {
      overlap: LOOP_FADE,
      offset: resume?.offset ?? 0,
      fadeIn: resume ? 0.12 : CHANGE_FADE,
    });
    if (!voice) return;
    paused = null;
    // The old track stays at full level until this one has actually started.
    if (current) retire(current, CHANGE_FADE);
    current = { slot, voice, startedAt: m.ctx.currentTime };
    if (preload && preload !== slot) syncMusic();
  });
}

function retire(track: Track, seconds: number): void {
  fading.add(track);
  track.voice.stop(seconds);
  void track.voice.ended.then(() => {
    if (fading.delete(track)) syncMusic();
  });
}

function stopFades(): void {
  for (const track of fading) track.voice.stop(0);
  fading.clear();
}

function playTrack(slot: string | null): void {
  if (slot !== target) {
    paused = null;
    preload = null;
    target = slot;
    // Coming back from silence never brings an earlier call's tail with it.
    if (slot && !current) stopFades();
  }
  if (!slot) {
    const seconds = mood === "silence" ? 0.3 : 1.2;
    if (mood === "silence") preload = null;
    for (const track of fading) track.voice.stop(seconds);
    if (current) retire(current, seconds);
    current = null;
  }
  syncMusic();
}

function pauseMusic(): void {
  if (current?.slot === target) paused = { slot: current.slot, offset: current.voice.position() };
  current?.voice.stop(0);
  current = null;
  stopFades();
  syncMusic();
}

export function warmMusicSlot(slot: string | null): void {
  preload = soundSettings().on && !savingData ? slot : null;
  if (preload) failedWarm.delete(preload);
  syncMusic();
}

/** A restored call skips its film, so prepare its rain here too. */
export function warmRain(level: number | null): void {
  if (!soundSettings().on || savingData || !level || level === 3) return;
  const url = sound("room-suite");
  if (url) primeBuffer(url);
}

export function warmBed(bed: Bed): void {
  warmMusicSlot(resolveMusicSlot({ ...SILENT, bed }));
}

/* ---------- the drone under the music ---------- */

interface Drone {
  root: number;
  level: GainNode;
  voices: OscillatorNode[];
}

let drone: Drone | null = null;

function droneFor(ctx: AudioContext, into: AudioNode, root: number): Drone {
  const level = ctx.createGain();
  level.gain.value = 0;
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 340;
  // the note swells and sinks, slowly, like a held breath
  const swell = ctx.createGain();
  swell.gain.value = 0.8;
  const slow = ctx.createOscillator();
  slow.frequency.value = 0.21;
  const depth = ctx.createGain();
  depth.gain.value = 0.2;
  slow.connect(depth);
  depth.connect(swell.gain);
  slow.start();

  // root, fifth and octave: the upper two are what a phone speaker can actually reproduce
  const voices = [1, 1.5, 2].map((ratio, index) => {
    const osc = ctx.createOscillator();
    osc.type = index === 0 ? "sine" : "triangle";
    osc.frequency.value = root * ratio;
    const part = ctx.createGain();
    part.gain.value = [1, 0.5, 0.35][index];
    osc.connect(part);
    part.connect(filter);
    osc.start();
    return osc;
  });
  filter.connect(swell);
  swell.connect(level);
  level.connect(into);
  return { root, level, voices: [...voices, slow] };
}

function setDrone(tension: number, root: number): void {
  const m = live();
  if (!m) return;
  const now = m.ctx.currentTime;
  if (drone && (!tension || drone.root !== root)) {
    const old = drone;
    old.level.gain.setTargetAtTime(0, now, 0.08);
    for (const voice of old.voices) voice.stop(now + 0.5);
    old.voices[0].onended = () => old.level.disconnect();
    drone = null;
  }
  if (!tension) return;
  drone ??= droneFor(m.ctx, m.buses.music, root);
  drone.level.gain.setTargetAtTime([0, 0.04, 0.065][tension] ?? 0, now, 1.6);
}

/* ---------- pulses ---------- */

interface Pulse {
  recipe: "heartbeat" | "clock";
  period: number;
  gain: number;
  on: boolean;
  next: number;
  count: number;
}

const pulses: Pulse[] = [
  { recipe: "heartbeat", period: 0.92, gain: 0.5, on: false, next: 0, count: 0 },
  { recipe: "clock", period: 1, gain: 0.16, on: false, next: 0, count: 0 },
];
let pulseTimer = 0;

function schedulePulses(): void {
  const m = live();
  if (!m) return;
  const { ctx } = m;
  for (const pulse of pulses) {
    if (!pulse.on) continue;
    if (pulse.next < ctx.currentTime) pulse.next = ctx.currentTime + 0.1;
    while (pulse.next < ctx.currentTime + 0.9) {
      const input = strip(m, "ambience", pulse.gain);
      // the clock alternates tick and tock
      RECIPES[pulse.recipe](ctx, input, pulse.next, pulse.count % 2 === 0 ? -1 : 1);
      window.setTimeout(() => input.disconnect(), (pulse.next - ctx.currentTime + 1.2) * 1000);
      pulse.next += pulse.period;
      pulse.count += 1;
    }
  }
}

function setPulse(recipe: Pulse["recipe"], on: boolean): void {
  const pulse = pulses.find((item) => item.recipe === recipe);
  if (pulse) pulse.on = on;
  const any = pulses.some((item) => item.on);
  if (any && !pulseTimer) {
    pulseTimer = window.setInterval(schedulePulses, 300);
    schedulePulses();
  } else if (!any && pulseTimer) {
    window.clearInterval(pulseTimer);
    pulseTimer = 0;
  }
}

/* ---------- the open line ---------- */

function setLine(_open: boolean): void {
  // Waiting for a written reply is silent. Only a spoken line has a telephone sound.
}

/* ---------- putting it together ---------- */

function apply(): void {
  const scene = wanted;
  playTrack(savingData ? null : resolveMusicSlot(scene, mood));
  if (!live()) return;
  const tracks = scene.bed && mood !== "silence" ? TRACKS[scene.bed] : null;
  // the band plays in the Dining Room; on the floors above it comes over the house speakers
  setRelay(scene.bed === "floor" && bandRelayed(actNow()));
  setDrone(tracks ? scene.tension : 0, tracks?.root ?? 73.42);
  // a room is felt more than heard; phones saving data skip it, as they skip the music
  setWorkPlace(savingData ? null : scene.room);
  setMuffled(scene.muffled);
  setReverb(REVERB[scene.room ?? "none"]);
  setPulse("heartbeat", scene.tension === 2);
  setPulse("clock", scene.lastCalls);
  setLine(scene.waiting);
}

/**
 * What a cutscene asks of the music, over the top of the scene. "dread" turns
 * to the uneasy twin of the bed without the heartbeat that a guarded line
 * brings; "silence" stops the music dead, for the beat before a title lands.
 */
export type Mood = "dread" | "silence" | null;
let mood: Mood = null;

export function setMood(next: Mood, withScene = false): void {
  if (mood === next) return;
  mood = next;
  // Let a simultaneous scene change use the new mood before scoring the old room.
  if (withScene) queueMicrotask(apply);
  else apply();
}

/** Describes the moment. Safe to call with sound off: the description is kept and used when sound comes on. */
export function setScene(scene: Scene): void {
  wanted = scene;
  tellAct(scene.level);
  apply();
}

/** The room the scene is set in right now, as last described. */
export function roomNow(): Scene["room"] {
  return wanted.room;
}

if (typeof window !== "undefined") {
  onActChange(apply);
  onPower((awake) => {
    if (awake) apply();
    else {
      pauseMusic();
      setPulse("heartbeat", false);
      setPulse("clock", false);
    }
  });
}

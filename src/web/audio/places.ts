/**
 * Places, as they are heard, and the night's weather in them.
 *
 * Each of the five working places has a tone of its own, so that a listener
 * who cannot see the screen knows which one this is:
 *
 *   1  the podium, ground floor   the Dining Room full, the trio in the room, rain faint on the far windows
 *   2  the Grill desk, third      a quieter room, the trio thin over the house speakers, rain clear on the window
 *   3  the Bar desk, sixth        thinner still as the rooms below empty, the relayed trio, no rain
 *   4  the pantry desk, eighth    the band gone home, rain on the roof one floor up
 *   5  the floor desk, ninth      heavy rain on the roof directly overhead, and nothing else
 *
 * It has rained since six. Rain is heard only where there is a street, a
 * window or a roof, and it climbs with me. Thunder and the clock striking
 * twelve are never part of a place: the script places them, as film cues.
 *
 * The guest's side of the glass has a tone of its own too, which opens up as
 * I lean in. A guest is seen, never heard: what comes through is their room.
 */
import { live, loadBuffer, loopBuffer, onPower, type Voice } from "./engine";
import { sound } from "./files";
import { bell, hiss, noise } from "./synth";

/**
 * The act (1 to 5) that a scenario id ("hotel-alibi-level-3"), a shot id
 * ("l3-2") or a recording's name ("nar-l3-2", "aft-l3-1", "plate-l3") belongs
 * to. Null for anything else, the lab's call and the variant line included.
 */
export function actOf(id: string | null | undefined): number | null {
  if (!id) return null;
  const match = /level-([1-5])$/.exec(id) ?? /(?:^|-)l([1-5])(?:-|$)/.exec(id);
  return match ? Number(match[1]) : null;
}

/* ---------- which act is on screen ---------- */

/** What the play screen says (score.ts): an act, null for none, or undefined while it says nothing. */
let told: number | null | undefined;
/** The act last begun or played, heard from the sound it asked for. */
let heard: number | null = null;
const changes = new Set<() => void>();

function changed(before: number | null): void {
  if (actNow() !== before) for (const listener of changes) listener();
}

/** The act whose sound is wanted now, or null when that is not known. */
export function actNow(): number | null {
  return told !== undefined ? told : heard;
}

/** Notes the act a call, a film or a recording belongs to, from its id. */
export function noteAct(id: string | null | undefined): void {
  const act = actOf(id);
  if (!act) return;
  const before = actNow();
  heard = act;
  changed(before);
}

/** The play screen's own word on which act is on screen. Undefined leaves it to what has been heard. */
export function tellAct(act: number | null | undefined): void {
  const before = actNow();
  told = act === undefined ? undefined : act !== null && act >= 1 && act <= 5 ? Math.round(act) : null;
  changed(before);
}

/** Called whenever the act on screen changes. */
export function onActChange(listener: () => void): () => void {
  changes.add(listener);
  return () => changes.delete(listener);
}

/** The band is heard over the house speakers on the floors above the ground, until it goes home at eleven. */
export function bandRelayed(act: number | null): boolean {
  return act === 2 || act === 3;
}

/* ---------- the layers a place is made of ---------- */

export interface Layer {
  stop: (seconds?: number) => void;
}

export type Room = "dining" | "suite";

/** Where the rain is heard falling: far windows, a pane close by, a roof overhead, an awning, or the last drips. */
export type RainKind = "far" | "pane" | "roof" | "awning" | "drips";

export interface Tone {
  /** A recorded room tone: the Dining Room's murmur, or heavy rain on the suite's windows. */
  slot: "room-dining" | "room-suite";
  gain: number;
  /** What of it comes through: lower is further away, or behind more. */
  lowpass?: number;
  highpass?: number;
}

type Detail = "booth" | "table";

interface Place {
  tone?: Tone;
  rain?: { kind: RainKind; gain: number };
  detail?: Detail;
}

/** My own side: the working place of each act. */
const WORK: Record<number, Place> = {
  1: { tone: { slot: "room-dining", gain: 0.55 }, rain: { kind: "far", gain: 0.5 } },
  2: { tone: { slot: "room-dining", gain: 0.36, lowpass: 5200, highpass: 170 }, rain: { kind: "pane", gain: 0.55 } },
  3: { tone: { slot: "room-dining", gain: 0.24, lowpass: 3400, highpass: 260 } },
  4: { rain: { kind: "far", gain: 0.34 } },
  5: { rain: { kind: "roof", gain: 0.72 } },
};

/** The working place when the act is not known: the room tones as they always were. */
const ROOM: Record<Room, Place> = {
  dining: { tone: { slot: "room-dining", gain: 0.55 } },
  suite: { rain: { kind: "roof", gain: 0.48 } },
};

/** The guest's side of the glass, at half the level of a room: the glass is between us. */
const GUEST: Record<number, Place> = {
  // Table 4, in the corner of the full room away from the windows: the room, and glasses at her table
  1: { tone: { slot: "room-dining", gain: 0.32, lowpass: 9000 }, detail: "table" },
  // Table 9, against the Grill's window: the rain right there on the glass
  2: { tone: { slot: "room-dining", gain: 0.16, lowpass: 4500 }, rain: { kind: "pane", gain: 1.2 } },
  // Booth 1 with its partition up: the room stops existing
  3: { tone: { slot: "room-dining", gain: 0.07, lowpass: 320 }, detail: "booth" },
  // inside 909, supper in bed for two: rain heavy on the suite's window
  4: { rain: { kind: "pane", gain: 0.48 } },
  // the study in 909: heavy rain on its wall of glass
  5: { rain: { kind: "pane", gain: 0.68 } },
};

const GUEST_ROOM: Record<Room, Place> = {
  dining: { tone: { slot: "room-dining", gain: 0.3, lowpass: 7000 } },
  suite: { rain: { kind: "pane", gain: 0.26 } },
};

/** The act's place, when the act is known and belongs in this room. */
function placeFor(table: Record<number, Place>, fallback: Record<Room, Place>, room: Room, act: number | null): [string, Place] {
  const fits = act !== null && (room === "dining" ? act <= 3 : act >= 4);
  return fits ? [`act-${act}`, table[act]] : [`room-${room}`, fallback[room]];
}

/** Filters between a sound and where it goes. Returns the node to feed, and everything made, to let go of later. */
function through(into: AudioNode, lowpass?: number, highpass?: number): [AudioNode, AudioNode[]] {
  const ctx = into.context;
  const made: AudioNode[] = [];
  let head = into;
  if (lowpass) {
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = lowpass;
    filter.Q.value = 0.5;
    filter.connect(head);
    head = filter;
    made.push(filter);
  }
  if (highpass) {
    const filter = ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = highpass;
    filter.Q.value = 0.5;
    filter.connect(head);
    head = filter;
    made.push(filter);
  }
  return [head, made];
}

/** A recorded room tone, looped, through whatever stands between it and me. */
export function toneLayer(into: AudioNode, spec: Tone, fadeIn: number): Layer {
  const url = sound(spec.slot);
  let voice: Voice | null = null;
  let stopped = false;
  const dining = spec.slot === "room-dining";
  const cutoff = dining ? Math.min(3600, spec.lowpass ?? Infinity) : spec.lowpass;
  let [head, made] = through(into, cutoff, spec.highpass);
  if (dining) {
    const cut = into.context.createBiquadFilter();
    cut.type = "peaking";
    cut.frequency.value = 4765;
    cut.Q.value = 3.5;
    cut.gain.value = -10;
    cut.connect(head);
    head = cut;
    made.push(cut);
  }
  let unsubscribe: (() => void) | undefined;
  const letGo = () => made.forEach((node) => node.disconnect());
  if (!url) letGo();
  else {
    void loadBuffer(url).then((buffer) => {
      // the place may have changed while the file was on its way
      if (!buffer || stopped) return letGo();
      const start = () => {
        if (!live() || stopped) return;
        unsubscribe?.();
        voice = loopBuffer(buffer, head, spec.gain, { fadeIn });
        if (voice) void voice.ended.then(letGo);
        else letGo();
      };
      // A fetch finishing in a hidden tab must not leave the place permanently empty.
      if (live()) start();
      else unsubscribe = onPower(start);
    });
  }
  return {
    stop(seconds = 1) {
      if (stopped) return;
      stopped = true;
      unsubscribe?.();
      if (voice) voice.stop(seconds);
      else letGo();
    },
  };
}

/* ---------- one recording, heard from different places ---------- */

type SteadyRain = Exclude<RainKind, "drips">;
const RAIN: Record<SteadyRain, { lowpass: number; highpass: number }> = {
  far: { lowpass: 780, highpass: 110 },
  pane: { lowpass: 6800, highpass: 160 },
  roof: { lowpass: 2400, highpass: 55 },
  awning: { lowpass: 1550, highpass: 95 },
};

interface WindowRain {
  into: AudioNode;
  kind: SteadyRain;
  gain: number;
}

// A guest or a shot can take over the rain and then give it back. Even during
// a handover there is just one loop, with one route to the mixer.
const windows = new Set<WindowRain>();
let rain: { layer: Layer; low: BiquadFilterNode; high: BiquadFilterNode; level: GainNode } | null = null;
let clearRain = 0;

function moveRain(seconds: number): void {
  window.clearTimeout(clearRain);
  const owner = [...windows].at(-1);
  if (!rain && owner) {
    const ctx = owner.into.context;
    const low = ctx.createBiquadFilter();
    low.type = "lowpass";
    low.Q.value = 0.5;
    low.frequency.value = RAIN[owner.kind].lowpass;
    const high = ctx.createBiquadFilter();
    high.type = "highpass";
    high.Q.value = 0.5;
    high.frequency.value = RAIN[owner.kind].highpass;
    const level = ctx.createGain();
    level.gain.value = 0;
    low.connect(high);
    high.connect(level);
    rain = { low, high, level, layer: toneLayer(low, { slot: "room-suite", gain: 1 }, 0) };
  }
  if (!rain) return;
  const { low, high, level } = rain;
  const now = level.context.currentTime;
  const time = Math.max(0.01, seconds / 4);
  level.gain.cancelScheduledValues(now);
  if (owner) {
    const filter = RAIN[owner.kind];
    low.frequency.setTargetAtTime(filter.lowpass, now, time);
    high.frequency.setTargetAtTime(filter.highpass, now, time);
    level.gain.setTargetAtTime(owner.gain, now, time);
    level.disconnect();
    level.connect(owner.into);
  } else {
    level.gain.setValueAtTime(level.gain.value, now);
    level.gain.linearRampToValueAtTime(0, now + seconds);
    const stop = () => {
      rain?.layer.stop(0);
      rain = null;
      low.disconnect();
      high.disconnect();
      level.disconnect();
    };
    if (seconds <= 0) stop();
    else clearRain = window.setTimeout(stop, seconds * 1000);
  }
}

export function rainLayer(into: AudioNode, kind: RainKind, gain: number, fadeIn: number): Layer {
  if (kind === "drips") {
    return nowAndThen(into, [0.45, 1.8], (ctx, at) => {
      hiss(ctx, into, {
        at, attack: 0.004, decay: 0.045 + Math.random() * 0.07, gain: gain * (0.03 + Math.random() * 0.045),
        filter: "bandpass", from: 650 + Math.random() * 950, q: 0.55,
      });
    });
  }
  const owner = { into, kind, gain };
  windows.add(owner);
  moveRain(fadeIn);
  return {
    stop(seconds = 1) {
      const active = [...windows].at(-1) === owner;
      if (windows.delete(owner) && active) moveRain(seconds);
    },
  };
}

/* ---------- the small sounds of a place ---------- */

/** Sounds that come now and then, each `every` seconds or so, until stopped. */
function nowAndThen(into: AudioNode, every: [number, number], play: (ctx: BaseAudioContext, at: number) => void): Layer {
  const ctx = into.context;
  let timer = 0;
  let stopped = false;
  const next = () => {
    timer = window.setTimeout(
      () => {
        if (stopped) return;
        // with sound asleep nothing is played, and nothing piles up for later
        if (live()) play(ctx, ctx.currentTime + 0.02);
        next();
      },
      (every[0] + Math.random() * (every[1] - every[0])) * 1000
    );
  };
  next();
  return {
    stop() {
      stopped = true;
      window.clearTimeout(timer);
    },
  };
}

/** A sound that runs as long as the place does, faded in and out. */
function held(into: AudioNode, gain: number, fadeIn: number, build: (ctx: BaseAudioContext, out: AudioNode) => AudioScheduledSourceNode[]): Layer {
  const ctx = into.context;
  const level = ctx.createGain();
  level.gain.value = 0;
  level.gain.setTargetAtTime(gain, ctx.currentTime, fadeIn / 3);
  level.connect(into);
  const sources = build(ctx, level);
  let stopped = false;
  return {
    stop(seconds = 1) {
      if (stopped) return;
      stopped = true;
      level.gain.cancelScheduledValues(ctx.currentTime);
      level.gain.setTargetAtTime(0, ctx.currentTime, Math.max(0.01, seconds / 4));
      window.setTimeout(
        () => {
          for (const source of sources) {
            try {
              source.stop();
            } catch {
              /* already stopped */
            }
          }
          level.disconnect();
        },
        seconds * 1000 + 100
      );
    },
  };
}

function detailLayer(into: AudioNode, detail: Detail, fadeIn: number): Layer {
  switch (detail) {
    // a sealed booth: close, dead air
    case "booth":
      return held(into, 1, fadeIn, (ctx, out) => {
        const air = ctx.createBufferSource();
        air.buffer = noise(ctx);
        air.loop = true;
        const dull = ctx.createBiquadFilter();
        dull.type = "lowpass";
        dull.frequency.value = 160;
        const level = ctx.createGain();
        level.gain.value = 0.08;
        air.connect(dull);
        dull.connect(level);
        level.connect(out);
        air.start();
        return [air];
      });
    // her table, not yet served: a glass touched now and then
    case "table":
      return nowAndThen(into, [3, 8], (ctx, at) => bell(ctx, into, at, 2800 + Math.random() * 600, 0.012, 0.5));
  }
}

/** Starts a place into `into`. Returns the one handle that stops all of it. */
function startPlace(into: AudioNode, place: Place, fadeIn: number): Layer {
  const layers: Layer[] = [];
  if (place.tone) layers.push(toneLayer(into, place.tone, fadeIn));
  if (place.rain) layers.push(rainLayer(into, place.rain.kind, place.rain.gain, fadeIn));
  if (place.detail) layers.push(detailLayer(into, place.detail, fadeIn));
  return { stop: (seconds) => layers.forEach((layer) => layer.stop(seconds)) };
}

/**
 * The working place of an act (1 to 5), started into any node: the film uses
 * it so that a shot of my desk sounds as the play screen will. Null for an act
 * that has none.
 */
export function placeLayer(into: AudioNode, act: number, fadeIn: number): Layer | null {
  const place = WORK[act];
  return place ? startPlace(into, place, fadeIn) : null;
}

/* ---------- my working place ---------- */

let workKey: string | null = null;
let work: Layer | null = null;

/**
 * The tone of the place I am working at, on the ambience group: by the act on
 * screen, or by the room when the act is not known. Null for none.
 */
export function setWorkPlace(room: Room | null): void {
  const m = live();
  const [key, place] = room ? placeFor(WORK, ROOM, room, actNow()) : [null, null];
  if (key === workKey && (work || !m)) return;
  closeGuestPlace();
  work?.stop(room === null ? 0.2 : 1.2);
  work = null;
  workKey = key;
  if (!m || !place) return;
  work = startPlace(m.buses.ambience, place, 1.5);
}

/* ---------- the guest's side of the glass ---------- */

let guest: Layer | null = null;

onPower((awake) => {
  if (awake) return;
  guest?.stop(0);
  guest = null;
  work?.stop(0);
  work = null;
  workKey = null;
});

/** The guest's place opens up through the glass, over 0.4 seconds. */
export function openGuestPlace(room: Room | null): void {
  const m = live();
  if (guest || !m || !room) return;
  const [, place] = placeFor(GUEST, GUEST_ROOM, room, actNow());
  guest = startPlace(m.glass, place, 0.4);
}

/** And closes again as I step back, over 0.3 seconds. */
export function closeGuestPlace(): void {
  guest?.stop(0.3);
  guest = null;
}

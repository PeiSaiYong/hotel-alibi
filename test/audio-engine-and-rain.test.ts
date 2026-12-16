import { readFileSync } from "node:fs";
import { act, createElement, isValidElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHotelAlibiLevel1Policy } from "../content/hotel-alibi/scenarios";
import { App, mainScreenMusic } from "../src/web/App";
import afterScenes from "../src/web/after/scenes.json";
import * as api from "../src/web/api";
import * as sceneAudio from "../src/web/audio/react";
import type { Scene } from "../src/web/audio/score";
import { Cutscene } from "../src/web/components/Cutscene";
import type { EntryAction } from "../src/web/components/R21Gate";
import * as storage from "../src/web/lib/storage";
import type { NightSummary } from "../src/web/lib/storage";
import { planScreen } from "../src/web/plan/loadPlanScreen";

const source = (file: string) => readFileSync(new URL(`../src/web/${file}`, import.meta.url), "utf8");
const scene = (patch: Partial<Scene> = {}): Scene => ({
  bed: "floor", tension: 0, room: null, muffled: false, lastCalls: false, waiting: false, ...patch,
});

// Record Web Audio scheduling, including future starts and stops. Timers advance
// on Vitest's clock. No network, audio hardware or HTML media player is involved.
class Param {
  value = 1;
  curves: { values: Float32Array; at: number; seconds: number }[] = [];
  events: { value: number; at: number }[] = [];
  cancellations: number[] = [];

  setValueAtTime(value: number, at: number) {
    this.value = value;
    this.events.push({ value, at });
  }
  setTargetAtTime = this.setValueAtTime;
  linearRampToValueAtTime = this.setValueAtTime;
  exponentialRampToValueAtTime(value: number, at: number) {
    if (value <= 0) throw new Error("An exponential ramp cannot reach zero");
    this.setValueAtTime(value, at);
  }
  setValueCurveAtTime(values: Float32Array, at: number, seconds: number) {
    this.curves.push({ values, at, seconds });
  }
  cancelScheduledValues(at: number) {
    this.cancellations.push(at);
  }
}

class NodeStub {
  gain = new Param();
  frequency = new Param();
  Q = new Param();
  playbackRate = new Param();
  loop = false;
  pan = new Param();
  type = "";
  buffer?: { slot?: string; duration: number; length?: number };
  outputs: NodeStub[] = [];
  starts: number[][] = [];
  stops: number[] = [];
  onended: (() => void) | null = null;
  disconnected = false;
  constructor(readonly context: Clock) {}
  connect(output: NodeStub) {
    this.outputs.push(output);
    return output;
  }
  disconnect() {
    this.disconnected = true;
    this.outputs = [];
  }
  start(...args: number[]) {
    this.starts.push(args);
  }
  stop(at = this.context.currentTime) {
    this.stops.push(at);
  }
}

class Clock extends EventTarget {
  state = "suspended";
  blocked = false;
  sampleRate = 48000;
  destination = new NodeStub(this);
  sources: NodeStub[] = [];
  filters: NodeStub[] = [];
  gains: NodeStub[] = [];
  oscillators: NodeStub[] = [];
  panners: NodeStub[] = [];
  decoded: string[] = [];
  holds = new Map<string, Promise<void>>();

  get currentTime() { return Date.now() / 1000; }
  change(state: string) {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
  resume = vi.fn(async () => {
    if (!this.blocked) this.change("running");
  });
  suspend = vi.fn(async () => this.change("suspended"));
  createBuffer(_channels: number, length: number, rate: number) {
    return { length, duration: length / rate, getChannelData: () => new Float32Array(length) };
  }
  node(list: NodeStub[]) {
    const node = new NodeStub(this);
    list.push(node);
    return node;
  }
  createGain() { return this.node(this.gains); }
  createBufferSource() { return this.node(this.sources); }
  createOscillator() { return this.node(this.oscillators); }
  createBiquadFilter() { return this.node(this.filters); }
  createStereoPanner() { return this.node(this.panners); }
  createWaveShaper() { return new NodeStub(this); }
  createDelay() { return Object.assign(new NodeStub(this), { delayTime: new Param() }); }
  createConvolver() { return new NodeStub(this); }
  createDynamicsCompressor() {
    return Object.assign(new NodeStub(this), {
      threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param(),
    });
  }
  hold(slot: string) {
    let finish!: () => void;
    this.holds.set(slot, new Promise<void>((resolve) => (finish = resolve)));
    return finish;
  }
  async decodeAudioData(bytes: ArrayBuffer) {
    const slot = new TextDecoder().decode(bytes);
    this.decoded.push(slot);
    await this.holds.get(slot);
    return { slot, duration: 10 };
  }
  playing(slot: string) { return this.sources.filter((node) => node.buffer?.slot === slot); }
}

const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

async function setup(options: { locked?: boolean; failOffline?: boolean; saveData?: boolean } = {}) {
  vi.resetModules();
  vi.useFakeTimers({ now: 0 });
  const clock = new Clock();
  const offline: number[] = [];
  const requests: { slot: string; signal: AbortSignal }[] = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  const browser = Object.assign(new EventTarget(), {
    setTimeout, clearTimeout, setInterval, clearInterval,
    AudioContext: function (options: AudioContextOptions) {
      expect(options.latencyHint).toBe("interactive");
      return clock;
    },
    OfflineAudioContext: class {
      constructor(_channels: number, _length: number, rate: number) { offline.push(rate); }
      async decodeAudioData(bytes: ArrayBuffer) {
        const copy = structuredClone(bytes, { transfer: [bytes] });
        if (options.failOffline) throw new Error("Codec unavailable offline");
        return clock.decodeAudioData(copy);
      }
    },
  });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", page);
  vi.stubGlobal("navigator", { connection: { saveData: options.saveData } });
  vi.stubGlobal("fetch", async (url: string, { signal }: RequestInit) => {
    const slot = url.split("/").at(-1)!.split(".")[0];
    requests.push({ slot, signal: signal! });
    return { ok: true, arrayBuffer: async () => new TextEncoder().encode(slot).buffer };
  });
  const core = await import("../src/web/audio/core");
  const engine = await import("../src/web/audio/engine");
  const score = await import("../src/web/audio/score");
  const places = await import("../src/web/audio/places");
  const { sound } = await import("../src/web/audio/files");
  const gesture = (event = "pointerdown") => browser.dispatchEvent(new Event(event));
  const hide = (hidden: boolean) => {
    page.hidden = hidden;
    page.dispatchEvent(new Event("visibilitychange"));
  };
  if (!options.locked) gesture();
  return { clock, requests, offline, core, engine, score, places, sound, gesture, hide };
}

afterEach(async () => {
  if (vi.isFakeTimers()) await advance();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("gate and entry music", () => {
  let root: ReturnType<typeof createRoot>;
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  });

  // Run the component's effects and handlers without mounting its child screens.
  async function mount(render: () => ReactElement) {
    Object.assign(document, { getElementById: () => null });
    Object.assign(window, {
      HTMLIFrameElement: class {},
      matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
    });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("Image", class {});
    root = createRoot(Object.assign(new EventTarget(), {
      nodeType: 1, tagName: "DIV", ownerDocument: document,
    }) as unknown as HTMLElement);
    let tree: ReactElement;
    function Probe() {
      tree = render();
      return null;
    }
    await act(async () => root.render(createElement(Probe)));
    function find(type: unknown, label?: string) {
      function visit(node: unknown): ReactElement | undefined {
        if (Array.isArray(node)) return node.map(visit).find(Boolean);
        if (!isValidElement<{ children?: unknown }>(node)) return;
        const { children } = node.props;
        return node.type === type && (!label || children === label) ? node : visit(children);
      }
      return visit(tree);
    }
    return { find, html: () => renderToStaticMarkup(tree) };
  }

  it("keeps Act 1 music after skipping its opening from House Plan while start is pending", async () => {
    await setup({ locked: true });
    const scenario = createHotelAlibiLevel1Policy().publicView;
    vi.spyOn(storage, "hasPassedGate").mockReturnValue(true);
    vi.spyOn(storage, "loadCatalog").mockReturnValue({
      scenarios: [scenario], budgetStatus: { demoMode: false, dailyCapUsd: 5 },
    });
    const start = vi.spyOn(api, "startSession").mockReturnValue(new Promise(() => {}));
    const scenes = vi.spyOn(sceneAudio, "useScene");
    const entryAction = { id: 1, mode: "plan" } as const;
    const { find } = await mount(() => App({ gateOpen: true, entryAction, onExit: vi.fn() }));
    expect(scenes.mock.lastCall?.[0].bed).toBe("file");
    const plan = find(planScreen.View)!.props as { onPlay(id: string): void };
    await act(async () => plan.onPlay(scenario.id));
    expect(start).toHaveBeenCalledExactlyOnceWith(scenario.id);
    expect(scenes.mock.lastCall?.[0]).toMatchObject({ bed: "floor", level: 1 });
    const opening = find(Cutscene)!.props as { onDone(): void };
    await act(async () => opening.onDone());
    expect(find(Cutscene)).toBeUndefined();
    expect(scenes.mock.lastCall?.[0]).toMatchObject({ bed: "floor", level: 1 });
  });

  it("keeps the sound switch available after declining the age gate", async () => {
    const { core } = await setup({ locked: true });
    const { R21Gate } = await import("../src/web/components/R21Gate");
    const { find, html } = await mount(() => R21Gate({ onEnter: vi.fn() }));
    const decline = find("button", "I am under 21")!.props as { onClick(): void };
    await act(async () => decline.onClick());
    expect(html()).toContain("I misspoke");
    expect(html()).toContain(">Sound on<");
    core.setSound({ on: false });
    expect(html()).toContain(">Sound off<");
  });

  it("probes autoplay when a background gate first becomes visible", async () => {
    const { clock, core, hide } = await setup({ locked: true });
    const probe = vi.spyOn(core, "probeAudio");
    hide(true);
    const { R21Gate } = await import("../src/web/components/R21Gate");
    await mount(() => R21Gate({ onEnter: vi.fn() }));
    expect(clock.resume).not.toHaveBeenCalled();
    hide(false);
    expect(core.audioContext()).toBe(clock);
    expect(clock.resume).toHaveBeenCalledOnce();
    await act(async () => root.render(null));
    probe.mockClear();
    hide(true);
    hide(false);
    expect(probe).not.toHaveBeenCalled();
  });
});

describe("verified gesture and buffer jobs", () => {
  it.each([false, true])("probes autoplay once per running context and keeps blocked gestures armed (blocked: %s)", async (blocked) => {
    const { core, clock, gesture } = await setup({ locked: true });
    const listen = vi.spyOn(clock, "addEventListener");
    const ready = vi.fn();
    core.whenUnlocked(ready);
    expect(clock.resume).not.toHaveBeenCalled();
    clock.blocked = blocked;
    core.probeAudio();
    await advance();
    expect(clock.sources).toHaveLength(0);
    if (blocked) {
      expect(core.audioContext()).toBeNull();
      expect(ready).not.toHaveBeenCalled();
      core.probeAudio();
      expect(listen).toHaveBeenCalledTimes(1);
      clock.blocked = false;
      gesture("keydown");
    }
    expect(core.audioContext()).toBe(clock);
    expect(ready).toHaveBeenCalledExactlyOnceWith(clock);
    core.probeAudio();
    expect(clock.resume).toHaveBeenCalledTimes(blocked ? 3 : 1);
    // The core and mixer each observe state changes once.
    expect(listen.mock.calls.map(([name]) => name)).toEqual(["statechange", "statechange"]);
  });

  it("does not unlock on the gesture that turns sound off", async () => {
    const { clock, core } = await setup({ locked: true });
    class MuteIcon {
      closest(selector: string) { return selector === "[data-sfx='none'][aria-pressed='true']" ? this : null; }
    }
    vi.stubGlobal("Element", MuteIcon);
    for (const type of ["pointerdown", "pointerup", "click"]) {
      window.dispatchEvent(Object.defineProperty(new Event(type), "target", { value: new MuteIcon() }));
    }
    core.setSound({ on: false });
    core.probeAudio();
    expect(clock.resume).not.toHaveBeenCalled();
    expect(clock.sources).toHaveLength(0);
  });

  it("waits for running, re-arms after interruption, and never resumes hidden or disabled audio", async () => {
    const { core, engine, clock, gesture, hide } = await setup({ locked: true });
    const ready = vi.fn();
    const power = vi.fn();
    core.whenUnlocked(ready);
    engine.onPower(power);
    clock.blocked = true;
    gesture();
    expect(clock.sources[0].buffer?.length).toBe(1);
    expect(clock.sources[0].outputs[0]).toBe(clock.destination);
    expect(clock.sources[0].starts).toHaveLength(1);
    await advance();
    expect(ready).not.toHaveBeenCalled();
    expect(core.audioContext()).toBeNull();
    expect(engine.live()).toBeNull();
    clock.change("running");
    expect(ready).toHaveBeenCalledExactlyOnceWith(clock);
    gesture("click");
    expect(clock.resume).toHaveBeenCalledTimes(1);
    clock.change("interrupted");
    expect(engine.isAwake()).toBe(false);
    clock.blocked = false;
    gesture("touchend");
    expect(power.mock.calls.flat()).toEqual([true, false, true]);
    hide(true);
    await advance();
    gesture("pageshow");
    gesture("keydown");
    expect(clock.resume).toHaveBeenCalledTimes(2);
    core.setSound({ on: false });
    hide(false);
    gesture("pageshow");
    expect(clock.resume).toHaveBeenCalledTimes(2);
    core.setSound({ on: true });
    expect(engine.isAwake()).toBe(true);
    clock.change("suspended");
    gesture("pageshow");
    expect(engine.isAwake()).toBe(true);
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it("promotes a failed offline decode to a single live retry with undetached bytes", async () => {
    const { core, engine, clock, offline, requests } = await setup({ locked: true, failOffline: true });
    engine.primeBuffer("bed");
    const request = engine.loadBuffer("bed");
    await advance();
    expect(offline).toEqual([44100]);
    expect(clock.decoded).toEqual([]);
    core.unlockAudio();
    expect(await request).toMatchObject({ slot: "bed" });
    expect(clock.decoded).toEqual(["bed"]);
    expect(requests).toHaveLength(1);
    engine.evictBuffer("bed");
    engine.primeBuffer("bed");
    await engine.loadBuffer("bed");
    expect(offline).toEqual([44100, 48000]);
    expect(requests).toHaveLength(2);
  });

  it("discards a stale offline job even if the same URL is requested again", async () => {
    const { engine, clock, requests } = await setup({ locked: true });
    const finish = clock.hold("old");
    engine.primeBuffer("old");
    const obsolete = engine.loadBuffer("old");
    await advance();
    engine.evictBuffer("old");
    expect(requests[0].signal.aborted).toBe(true);
    clock.holds.delete("old");
    const replacement = await engine.loadBuffer("old");
    finish();
    expect(await obsolete).toBeNull();
    expect(engine.bufferNow("old")).toBe(replacement);
  });
});

describe("exact music selection", () => {
  const summary: NightSummary = {
    ageVerified: true, activeCall: null, clearedCount: 0, nextActId: "hotel-alibi-level-1",
    nextActNumber: 1, storageBlocked: false,
  };
  it("keeps the floor playing at the gate and selects the entry music on the first boot render", () => {
    const scenes = vi.spyOn(sceneAudio, "useScene");
    const night = vi.spyOn(storage, "loadNightSummary").mockReturnValue(summary);
    const render = (entryAction: EntryAction | null) => {
      renderToStaticMarkup(createElement(App, { gateOpen: !!entryAction, entryAction, onExit: vi.fn() }));
      return scenes.mock.lastCall?.[0];
    };
    try {
      expect(render(null)).toEqual(scene({ level: null }));
      expect(render({ id: 1, mode: "fresh" })).toEqual(scene({ level: 1 }));
      expect(render({ id: 2, mode: "continue_act", targetScenarioId: "hotel-alibi-level-4" }))
        .toEqual(scene({ bed: "suite", level: 4 }));
      expect(render({ id: 3, mode: "plan" })).toEqual(scene({ bed: "file", level: null }));
      night.mockReturnValue({ ...summary, activeCall: {
        levelNumber: 5, scenarioId: "hotel-alibi-level-5", title: "", turnsRemaining: 2, suspicionTier: "guarded",
      } });
      for (const mode of ["continue_call", "plan"] as const) {
        expect(render({ id: 4, mode })).toEqual(scene({ bed: "suite", level: 5 }));
      }
    } finally {
      scenes.mockRestore();
      night.mockRestore();
    }
  });

  it("matches the primary gate action for a new night, every next act and the completed plan", () => {
    expect(mainScreenMusic({ ...summary, ageVerified: false })).toMatchObject({ mode: "fresh", slot: "music-floor" });
    for (const level of [2, 3, 4, 5]) {
      expect(mainScreenMusic({ ...summary, clearedCount: level - 1, nextActNumber: level, nextActId: `hotel-alibi-level-${level}` }))
        .toMatchObject({ mode: "continue_act", slot: level >= 4 ? "music-suite" : "music-floor" });
    }
    expect(mainScreenMusic({ ...summary, clearedCount: 5, nextActId: null, nextActNumber: null }))
      .toMatchObject({ mode: "plan", slot: "music-file" });
  });

  it("uses the active call before progress and resolves guarded, dread and silence identically", async () => {
    const { score } = await setup();
    for (const levelNumber of [1, 2, 3, 4, 5]) {
      const bed = levelNumber >= 4 ? "suite" : "floor";
      const call = { levelNumber, scenarioId: `hotel-alibi-level-${levelNumber}`, title: "", turnsRemaining: 2 };
      for (const suspicionTier of ["calm", "wary", "guarded"] as const) {
        const slot = `music-${bed}${suspicionTier === "guarded" ? "-tense" : ""}`;
        expect(mainScreenMusic({ ...summary, activeCall: { ...call, suspicionTier } }))
          .toMatchObject({ mode: "continue_call", slot });
        expect(score.resolveMusicSlot(scene({ bed, tension: suspicionTier === "guarded" ? 2 : 0 }))).toBe(slot);
      }
      expect(score.resolveMusicSlot(scene({ bed }), "dread")).toBe(`music-${bed}-tense`);
      expect(score.resolveMusicSlot(scene({ bed }), "silence")).toBeNull();
    }
    expect(score.resolveMusicSlot(scene({ bed: "autopsy" }), "dread")).toBe("music-autopsy");
    expect(score.resolveMusicSlot(scene({ bed: null }))).toBeNull();
  });

  it.each(["play", "explicit warm", "eviction"])("warms Continue after a failed gate fetch and retries on %s", async (retry) => {
    const { score, clock, gesture, sound } = await setup({ locked: true });
    const fetchFile = vi.fn(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetchFile);
    const gate = scene({ level: null });
    score.setScene(gate);
    score.warmMusicSlot("music-suite-tense");
    await advance();
    expect(clock.decoded).toEqual(["music-suite-tense"]);
    score.setScene(gate);
    await advance();
    expect(fetchFile.mock.calls.map(([url]) => url)).toEqual([sound("music-floor"), sound("music-suite-tense")]);
    if (retry === "play") gesture();
    else if (retry === "explicit warm") score.warmMusicSlot("music-floor");
    else {
      score.setScene(scene({ bed: null }));
      score.setScene(gate);
    }
    await advance();
    expect(clock.decoded).toEqual(["music-suite-tense", "music-floor"]);
    expect(clock.playing("music-floor")).toHaveLength(retry === "play" ? 1 : 0);
  });

  it.each([false, true])("starts the cached gate track on unlock even if Continue is decoding (pending: %s)", async (pending) => {
    const { score, clock, requests, gesture, offline } = await setup({ locked: true });
    const release = pending ? clock.hold("music-suite-tense") : null;
    score.setScene(scene({ bed: "floor", level: null }));
    score.warmMusicSlot("music-suite-tense");
    await advance();
    const slots = ["music-floor", "music-suite-tense"];
    expect(offline).toEqual([44100, 44100]);
    expect(clock.decoded).toEqual(slots);
    expect(clock.sources).toHaveLength(0);
    gesture();
    await advance();
    expect(clock.playing("music-floor")[0]?.starts[0][0]).toBe(0);
    release?.();
    await advance();
    expect(clock.playing("music-floor")).toHaveLength(1);
    expect(clock.playing("music-suite-tense")).toHaveLength(0);
    score.setMood("dread", true);
    score.setScene(scene({ bed: "suite", level: 5 }));
    await advance();
    expect(clock.playing("music-suite-tense")).toHaveLength(1);
    expect(clock.oscillators).toHaveLength(0);
    score.setMood(null, true);
    score.setScene(scene({ bed: "suite", level: 5, tension: 2 }));
    await advance();
    expect(clock.playing("music-suite-tense")).toHaveLength(1);
    expect(requests.map(({ slot }) => slot)).toEqual(slots);
  });

  it("pre-decodes one exact recording, then reuses it after a gesture", async () => {
    const { score, clock, requests, gesture, offline } = await setup({ locked: true });
    score.warmMusicSlot("music-suite-tense");
    await advance();
    expect(offline).toEqual([44100]);
    expect(clock.decoded).toEqual(["music-suite-tense"]);
    expect(clock.sources).toHaveLength(0);
    gesture();
    score.setScene(scene({ bed: "suite", tension: 2 }));
    await advance();
    expect(clock.playing("music-suite-tense")).toHaveLength(1);
    expect(requests.map(({ slot }) => slot)).toEqual(["music-suite-tense"]);
  });

  it("evicts superseded preloads, including after successful offline decode, and skips silent preloads", async () => {
    const { score, core, requests } = await setup({ locked: true });
    score.warmBed("floor");
    await advance();
    score.warmMusicSlot("music-floor-tense");
    await advance();
    score.warmBed("floor");
    score.warmRain(3);
    await advance();
    score.warmRain(2);
    core.setSound({ on: false });
    score.warmMusicSlot("music-file");
    expect(requests.map(({ slot }) => slot)).toEqual(["music-floor", "music-floor-tense", "music-floor", "room-suite"]);
  });

  it.each(["warm", "play"])("serializes rapid %s changes while a music decode cannot be cancelled", async (mode) => {
    const { clock, requests, score, gesture } = await setup({ locked: mode === "warm" });
    const release = clock.hold("music-floor");
    const select = (bed: "floor" | "suite") =>
      mode === "warm" ? score.warmBed(bed) : score.setScene(scene({ bed }));
    select("floor");
    await advance();
    for (let i = 0; i < 7; i++) {
      select(i % 2 ? "floor" : "suite");
      expect(requests[0].signal.aborted).toBe(true);
      await advance();
    }
    expect(clock.decoded).toEqual(["music-floor"]);
    release();
    await advance();
    gesture();
    score.setScene(scene({ bed: "suite" }));
    await advance();
    expect(clock.decoded).toEqual(["music-floor", "music-suite"]);
    expect(clock.playing("music-floor")).toHaveLength(0);
    expect(clock.playing("music-suite")).toHaveLength(1);
  });

  it("aborts a superseded fetch immediately and plays the last selection even on a return to the same URL", async () => {
    const { clock, score } = await setup();
    const fetchFile = fetch;
    let aborted = false;
    vi.stubGlobal("fetch", vi.fn(fetchFile).mockImplementationOnce((_url, init) =>
      new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener("abort", () => {
        aborted = true;
        reject(new DOMException("Cancelled", "AbortError"));
      }))));
    score.warmBed("floor");
    score.warmBed("suite");
    expect(aborted).toBe(true);
    score.setScene(scene());
    await advance();
    expect(clock.decoded).toEqual(["music-floor"]);
    expect(clock.playing("music-floor")).toHaveLength(1);
  });

  it("respects data saving for preloads and live music", async () => {
    const { score, requests } = await setup({ saveData: true });
    score.warmBed("suite");
    score.warmRain(1);
    score.setScene(scene({ room: "dining" }));
    await advance();
    expect(requests).toEqual([]);
  });
});

describe("context-clock music and ambience", () => {
  it("holds A while B decodes, crossfades on the band and evicts A before admitting C", async () => {
    const { score, clock, engine, requests, sound } = await setup();
    score.setScene(scene({ level: 2 }));
    await advance(3000);
    const first = clock.playing("music-floor")[0];
    const firstGain = first.outputs[0].outputs[0];
    expect(firstGain.outputs[0]).toBe(engine.live()!.band);
    expect(engine.live()!.relayed.gain.value).toBeGreaterThan(0);
    const finish = clock.hold("music-suite");
    score.setScene(scene({ bed: "suite", level: 4 }));
    await advance(2000);
    expect(first.stops).toEqual([]);
    expect(clock.playing("music-suite")).toHaveLength(0);
    finish();
    await advance();
    const second = clock.playing("music-suite")[0];
    const secondGain = second.outputs[0].outputs[0];
    expect(secondGain.outputs[0]).toBe(engine.live()!.band);
    expect(second.starts[0][0]).toBe(5);
    expect(first.stops[0]).toBeCloseTo(7.4);
    const out = firstGain.gain.curves.at(-1)!;
    const into = secondGain.gain.curves[0];
    expect(out).toMatchObject({ at: 5, seconds: 2.4 });
    expect(into).toMatchObject({ at: 5, seconds: 2.4 });
    expect(into.values[0]).toBe(0);
    expect(out.values.at(-1)).toBe(0);
    into.values.forEach((value, i) => expect(value ** 2 + out.values[i] ** 2).toBeCloseTo(1, 5));
    score.setScene(scene({ bed: "file" }));
    await advance(2350);
    expect(requests.map(({ slot }) => slot)).toEqual(["music-floor", "music-suite"]);
    await advance(60);
    expect(first.disconnected).toBe(true);
    expect(firstGain.disconnected).toBe(true);
    expect(clock.playing("music-file")).toHaveLength(1);
    expect(engine.bufferNow(sound("music-floor")!)).toBeUndefined();
  });

  it("invalidates late decodes on replacement, null and silence", async () => {
    const { score, clock, requests } = await setup();
    const releaseA = clock.hold("music-floor");
    const releaseB = clock.hold("music-file");
    score.setScene(scene());
    await advance();
    score.setScene(scene({ bed: "file" }));
    await advance();
    score.setScene(scene({ bed: null }));
    releaseA();
    releaseB();
    await advance();
    expect(requests.every(({ signal }) => signal.aborted)).toBe(true);
    expect(clock.playing("music-floor")).toHaveLength(0);
    expect(clock.playing("music-file")).toHaveLength(0);
    score.setScene(scene({ bed: "suite" }));
    await advance(3200);
    const releaseC = clock.hold("music-suite-tense");
    score.setMood("dread");
    await advance();
    score.setMood("silence");
    releaseC();
    await advance(310);
    expect(clock.playing("music-suite-tense")).toHaveLength(0);
    expect(clock.playing("music-suite")[0].stops[0]).toBeCloseTo(3.5);
    expect(clock.playing("music-suite")[0].disconnected).toBe(true);
  });

  it("does not restart music or fire power listeners when dragging any slider", async () => {
    const { core, clock, score, engine } = await setup();
    const power = vi.fn();
    engine.onPower(power);
    score.setScene(scene());
    await advance();
    for (const value of [0, 0.2, 0.7]) core.setSound({ music: value, effects: value, voice: value });
    expect(power).not.toHaveBeenCalled();
    expect(clock.playing("music-floor")).toHaveLength(1);
    expect(clock.playing("music-floor")[0].stops).toEqual([]);
    expect(engine.live()!.buses.music.gain.value).toBeCloseTo(0.42);
    expect(engine.live()!.buses.voice.gain.value).toBeCloseTo(0.56);
  });

  it("queues a three-second loop overlap, stops all passes on hide and only resumes the matching offset", async () => {
    const { score, clock, hide } = await setup();
    score.setScene(scene());
    await advance(6300);
    const [first, queued] = clock.playing("music-floor");
    expect(queued.starts[0]).toEqual([7, 0, 10]);
    expect(queued.outputs[0].gain.curves[0]).toMatchObject({ at: 7, seconds: 3 });
    expect(first.outputs[0].gain.curves.at(-1)).toMatchObject({ at: 7, seconds: 3 });
    hide(true);
    await advance();
    expect([first, queued].every((node) => node.disconnected && node.stops.length)).toBe(true);
    hide(false);
    await advance();
    const resumed = clock.playing("music-floor").slice(2);
    expect(resumed[0].starts[0][1]).toBeCloseTo(6.3);
    expect(resumed[1].starts[0]).toEqual([7, 0, 10]);
    hide(true);
    score.setScene(scene({ bed: "file" }));
    await advance();
    hide(false);
    await advance();
    expect(clock.playing("music-floor")).toHaveLength(4);
    expect(clock.playing("music-file")[0].starts[0][1]).toBe(0);
    score.setScene(scene({ bed: null }));
    expect(clock.playing("music-file")[0].stops[0]).toBeCloseTo(clock.currentTime + 1.2);
  });

  it("falls back to smooth linear segments when a browser refuses value curves", async () => {
    const { engine, clock } = await setup();
    const unsupported = vi.spyOn(Param.prototype, "setValueCurveAtTime").mockImplementation(() => {
      throw new Error("No curve support");
    });
    try {
      const voice = engine.loopBuffer({ duration: 2 } as AudioBuffer, "ambience", 0.5)!;
      const ramps = clock.sources[1].outputs[0].gain.events;
      expect(ramps.length).toBeGreaterThan(10);
      expect(ramps[0].value).toBe(1);
      expect(ramps.at(-1)!.value).toBe(0);
      voice.stop(0);
    } finally {
      unsupported.mockRestore();
    }
  });

  it("clamps short passes, schedules ahead and releases every queued source", async () => {
    const { clock, engine } = await setup();
    const voice = engine.loopBuffer({ duration: 0.4 } as AudioBuffer, "ambience", 1)!;
    const queued = clock.sources.slice(1);
    expect(queued.length).toBeGreaterThan(1);
    for (const node of queued) {
      const [, offset, length] = node.starts[0];
      expect(offset + length).toBeLessThanOrEqual(0.4);
      expect(node.outputs[0].gain.curves.at(-1)!.seconds).toBeLessThanOrEqual(length * 0.4);
    }
    voice.stop(0);
    await voice.ended;
    expect(queued.every((node) => node.stops.length && node.disconnected)).toBe(true);
    await advance(2500);
    expect(clock.sources.slice(1)).toHaveLength(queued.length);
  });
});

describe("entrance, voice and title", () => {
  it.each([599, 600])("filters only newly started music when opening the doors at %i ms", async (elapsed) => {
    const { score, engine, clock } = await setup();
    const { playEntrance, DOORS_LAND } = await import("../src/web/audio/entrance");
    score.setScene(scene({ level: null }));
    await advance(elapsed);
    const { room, duck } = engine.live()!;
    playEntrance(true);
    const hz = (room.frequency as unknown as Param).events.map(({ value }) => value);
    const gain = (duck.gain as unknown as Param).events;
    const initial = elapsed >= 600 ? 0.72 : 0.6;
    expect(Math.min(...hz)).toBe(elapsed >= 600 ? 18000 : 240);
    expect(hz.at(-1)).toBe(18000);
    expect(gain.at(-3)).toEqual({ value: initial, at: clock.currentTime });
    await advance(30 + DOORS_LAND * 1000 + 750);
    engine.setPhoneDuck(true);
    expect(gain.at(-2)?.value).toBeCloseTo((initial + 1) / 2 * 0.3);
  });

  it.each(["pagehide", "pageshow"])("stops a scheduled landing on %s after the gate unmounts", async (type) => {
    const { clock, engine, gesture } = await setup();
    const entrance = await import("../src/web/audio/entrance");
    entrance.primeEntrance();
    await advance();
    const { room } = engine.live()!;
    entrance.playEntrance(false);
    gesture(type);
    expect(room.frequency.value).toBe(18000);
    for (const slot of ["fx-door", "sting-house"]) {
      const recording = clock.playing(slot)[0];
      expect(recording.stops).toEqual([0]);
      expect(recording.disconnected).toBe(true);
    }
  });

  it.each([true, false])("can still cancel every entrance node after a long mute (recordings ready: %s)", async (recorded) => {
    const { clock, core, engine } = await setup();
    const entrance = await import("../src/web/audio/entrance");
    if (recorded) {
      entrance.primeEntrance();
      await advance();
    }
    const { room } = engine.live()!;
    const nodes = () => [...clock.sources, ...clock.oscillators, ...clock.filters, ...clock.gains, ...clock.panners];
    const mixer = new Set(nodes());
    entrance.playEntrance(true);
    const created = nodes().filter((node) => !mixer.has(node));
    const scheduled = created.filter((node) => node.starts.length > 0);
    expect(scheduled.length).toBeGreaterThan(30);
    expect(clock.playing("fx-door")).toHaveLength(recorded ? 1 : 0);
    expect(clock.playing("sting-house")).toHaveLength(recorded ? 1 : 0);
    core.setSound({ on: false });
    await advance(260);
    expect(clock.state).toBe("suspended");
    const frozen = clock.currentTime;
    vi.spyOn(clock, "currentTime", "get").mockReturnValue(frozen);
    await advance(30000);
    entrance.cancelEntrance();
    expect(scheduled.every((node) => node.stops.at(-1)! <= frozen)).toBe(true);
    expect(created.every((node) => node.disconnected)).toBe(true);
    expect(room.frequency.value).toBe(18000);
    core.setSound({ on: true });
    expect(scheduled.every((node) => !node.outputs.length)).toBe(true);
  });

  it("releases a completed entrance on the last audio ending, leaving the next opening independent", async () => {
    const { clock } = await setup();
    const entrance = await import("../src/web/audio/entrance");
    entrance.primeEntrance();
    await advance();
    const start = clock.sources.length;
    entrance.playEntrance(false);
    const sources = [...clock.sources.slice(start), ...clock.oscillators];
    const chord = clock.playing("sting-house")[0];
    const output = clock.oscillators[0].outputs[0].outputs[0];
    for (const node of sources) if (node !== chord) node.onended?.();
    await advance();
    expect(output.disconnected).toBe(false);
    chord.onended?.();
    await advance();
    expect(output.disconnected).toBe(true);
    entrance.playEntrance(false);
    entrance.cancelEntrance();
    expect(chord.stops).toEqual([]);
    expect(clock.playing("sting-house")[1].stops).toHaveLength(1);
  });

  it("cancels recorded entrance sources, resets the filter on Continue and preserves voice ducking", async () => {
    const { engine, clock } = await setup();
    const { primeEntrance, playEntrance, cancelEntrance } = await import("../src/web/audio/entrance");
    primeEntrance();
    await advance();
    const { room, duck } = engine.live()!;
    playEntrance(true);
    expect((room.frequency as unknown as Param).events.some(({ value }) => value === 240)).toBe(true);
    engine.setPhoneDuck(true);
    engine.setMuffled(true);
    cancelEntrance();
    expect(room.frequency.value).toBe(620);
    expect(duck.gain.value).toBeCloseTo(0.3);
    for (const slot of ["fx-door", "sting-house"]) {
      const part = clock.playing(slot)[0];
      expect(part.stops[0]).toBeLessThan(part.starts[0][0]);
    }
    engine.setMuffled(false);
    expect(room.frequency.value).toBe(18000);
    engine.setPhoneDuck(false);
    expect(duck.gain.value).toBe(1);
    const gate = source("components/R21Gate.tsx");
    expect(gate).toMatch(/if \(mode !== "fresh"\) \{\s*finish\(\);\s*return;\s*\}[\s\S]*doorSounds\(!reduced/);
    expect(source("App.tsx")).toContain('entryAction?.mode !== "fresh")) cancelEntrance()');
  });

  it("does not let a narrator release raise the room during a live phone call, or leak muted reverb", async () => {
    const { engine, core, clock } = await setup();
    const { narrate } = await import("../src/web/audio/cutscene");
    const { speakOpening, hush } = await import("../src/web/audio/voice");
    const { duck, send } = engine.live()!;
    const line = narrate("nar-l1-1", { voice: "storyteller" })!;
    await advance();
    expect(duck.gain.value).toBe(0.6);
    const walls = clock.gains.find((node) => node.outputs.includes(send as unknown as NodeStub) && node.gain.value === 2.2)!;
    core.setSound({ voice: 0 });
    expect(walls.gain.value).toBe(0);
    core.setSound({ voice: 1 });
    expect(walls.gain.value).toBe(2.2);
    line.stop();
    expect(walls.disconnected).toBe(true);
    expect(await speakOpening(createHotelAlibiLevel1Policy().publicView, true)).toBe(true);
    await advance(1800);
    expect(duck.gain.value).toBe(0.3);
    expect(clock.filters.find((node) => node.type === "peaking" && node.frequency.value === 1700)?.gain.value).toBe(2.5);
    hush();
    expect(duck.gain.value).toBe(1);
  });

  it("keeps the telephone EQ on the opening recording with no continuous synthetic static", async () => {
    const { clock } = await setup();
    const { speakOpening, hush } = await import("../src/web/audio/voice");
    expect(await speakOpening(createHotelAlibiLevel1Policy().publicView, true)).toBe(true);
    await advance(1800);
    expect(clock.filters.some((node) => node.type === "peaking" && node.frequency.value === 1700)).toBe(true);
    expect(clock.sources.filter((node) => node.loop && !node.stops.length)).toHaveLength(0);
    hush();
  });

  it("cancels both the fallback timer and a scheduled recorded sting on skip", async () => {
    const { clock } = await setup();
    const { playTitleSting } = await import("../src/web/audio/cutscene");
    const fallback = playTitleSting(false);
    fallback.stop();
    await advance(650);
    expect(clock.oscillators).toHaveLength(0);
    const recorded = playTitleSting(true);
    const node = clock.playing("sting-title")[0];
    expect(recorded.hit).toBeCloseTo(0.5 + 0.06 / 0.891);
    recorded.stop();
    expect(node.stops[0]).toBeLessThan(node.starts[0][0]);
    expect(source("components/Cutscene.tsx")).toMatch(/done.current = true;\s*titleSting.current\?\.stop\(\)/);
  });
});

describe("weather and unwanted tones", () => {
  it("plays the corridor voice at its recorded pitch", async () => {
    const { clock } = await setup();
    const { playCue, warmCutsceneSound } = await import("../src/web/audio/cutscene");
    const cue = { sound: "moanRise", at: 0 };
    warmCutsceneSound({ shots: [{ id: "corridor", layout: "full", line: "", cues: [cue] }] });
    await advance();
    const before = clock.sources.length;
    const voice = playCue(cue);
    expect(voice).toBeTruthy();
    const [recording] = clock.sources.slice(before);
    expect(recording.playbackRate.value).toBe(1);
    expect(recording.playbackRate.events.every(({ value }) => value === 1)).toBe(true);
    voice?.stop();
  });

  it.each(["cork", "pour"])("makes the 9:10 PM %s with filtered noise and no oscillators", async (sound) => {
    const { clock } = await setup();
    const { playCue } = await import("../src/web/audio/cutscene");
    const voice = playCue({ sound, at: 0 });
    expect(voice).toBeTruthy();
    expect(clock.oscillators).toHaveLength(0);
    expect(clock.filters.some((filter) => filter.type === "bandpass")).toBe(true);
    voice?.stop();
  });

  it("releases gameplay rain within 200 ms of leaving the room", async () => {
    const { score, clock } = await setup();
    score.setScene(scene({ bed: "suite", level: 5, room: "suite" }));
    await advance(1000);
    const rain = clock.playing("room-suite")[0];
    score.setScene(scene({ bed: null, level: 5 }));
    await advance(199);
    expect(rain.disconnected).toBe(false);
    await advance(1);
    expect(rain.disconnected).toBe(true);
    expect(rain.stops.at(-1)).toBeCloseTo(1.2);
  });

  it.each([1, 2])("preloads the dining room and real rain for Act %i", async (count) => {
    const { requests } = await setup({ locked: true });
    const { warmCutsceneSound } = await import("../src/web/audio/cutscene");
    warmCutsceneSound({ shots: [{ id: "test", layout: "full", line: "", cues: [{ at: 0, sound: "placeTone", count }] }] });
    expect(requests.map(({ slot }) => slot)).toEqual(expect.arrayContaining(["room-suite", "room-dining"]));
  });

  it("uses one rain loop across the roof, guest window and film, with no pitched drops", async () => {
    const { places, score, clock } = await setup();
    const { playCue } = await import("../src/web/audio/cutscene");
    for (const level of [4, 5]) {
      score.setScene(scene({ level, bed: "suite", room: "suite" }));
      await advance();
      places.openGuestPlace("suite");
      await advance();
      places.closeGuestPlace();
    }
    score.setScene(scene({ bed: null }));
    for (const sound of ["rainRoof", "rainSuite", "rainWindow", "awning"]) {
      const cue = playCue({ sound, at: 0 })!;
      await advance();
      cue.stop();
    }
    expect(clock.playing("room-suite")).toHaveLength(1);
    expect(clock.oscillators).toHaveLength(0);
    expect(source("audio/places.ts")).not.toMatch(/Math\.sin|rainBuffer|createOscillator/);
    await advance(1300);
    expect(clock.playing("room-suite")[0].disconnected).toBe(true);
  });

  it("keeps all twelve midnight strokes and fades the recorded rain for seven seconds over soft noise", async () => {
    const { clock } = await setup();
    const { playCue } = await import("../src/web/audio/cutscene");
    const act = afterScenes.acts["hotel-alibi-level-5"];
    const strokes = act.shots.flatMap((shot) => shot.cues.filter((cue) => cue.sound === "twelve"));
    expect(strokes.reduce((sum, cue) => sum + ("count" in cue ? Number(cue.count) : 0), 0)).toBe(12);
    const drips = playCue({ sound: "drips", at: 0 })!;
    await advance(610);
    expect(clock.gains.some((node) => node.gain.events.some(({ value, at }) => value === 0 && at === 7.6))).toBe(true);
    await advance(7000);
    expect(clock.oscillators).toHaveLength(0);
    expect(clock.filters.some((node) => node.type === "bandpass" && node.Q.value === 0.55)).toBe(true);
    expect(clock.playing("room-suite").every((node) => node.disconnected)).toBe(true);
    drips.stop();
  });

  it("recovers both layers when the decode completes while hidden and cuts the dining spike", async () => {
    const { clock, score, hide } = await setup();
    const done = clock.hold("room-dining");
    score.setScene(scene({ room: "dining", level: 2 }));
    await advance();
    hide(true);
    done();
    await advance();
    expect(clock.playing("room-dining")).toHaveLength(0);
    hide(false);
    await advance();
    expect(clock.playing("room-dining")).toHaveLength(1);
    expect(clock.playing("room-suite").filter((node) => !node.disconnected)).toHaveLength(1);
    const eq = clock.filters.find((node) => node.type === "peaking" && node.frequency.value === 4765)!;
    expect(eq.gain.value).toBe(-10);
    expect(eq.Q.value).toBe(3.5);
    expect(clock.filters.some((node) => node.type === "lowpass" && node.frequency.value === 3600)).toBe(true);
    score.setScene(scene({ room: "dining", level: 3 }));
    expect(clock.filters.some((node) => node.type === "lowpass" && node.frequency.value === 3400)).toBe(true);
  });

  it("keeps the booth dark, waiting silent, and upper floors free of ice pings or motor hum", async () => {
    const { clock, score, places } = await setup();
    score.setScene(scene({ room: "dining", level: 3, waiting: true }));
    places.openGuestPlace("dining");
    await advance(12000);
    expect(clock.filters.some((node) => node.type === "lowpass" && node.frequency.value === 160)).toBe(true);
    expect(clock.filters.some((node) => node.frequency.value === 1500)).toBe(false);
    score.setScene(scene({ room: "suite", level: 4, bed: "suite", waiting: true }));
    await advance(12000);
    expect(clock.oscillators).toHaveLength(0);
    expect(source("audio/places.ts")).not.toMatch(/"ice"|"fridge"/);
    expect(source("audio/engine.ts")).not.toContain("createDelay");
    expect(clock.filters.find((node) => node.frequency.value === 1350)?.gain.value).toBe(2);
  });

  it("creates each drone at its own root and stops all four old oscillators without pitch automation", async () => {
    const { score, clock } = await setup();
    score.setScene(scene({ tension: 1 }));
    const old = [...clock.oscillators];
    expect(old.map((node) => node.frequency.value)).toEqual([0.21, 73.42, 73.42 * 1.5, 73.42 * 2]);
    score.setScene(scene({ bed: "suite", tension: 1 }));
    expect(old.every((node) => node.stops.length === 1 && !node.frequency.events.length)).toBe(true);
    expect(clock.oscillators.slice(4).map((node) => node.frequency.value)).toEqual([0.21, 65.41, 65.41 * 1.5, 65.41 * 2]);
    expect(clock.gains.some((node) => node.gain.value === 0.04)).toBe(true);
  });

  it("removes the automatic glint and lockdown whistle but preserves deliberate lamp and busy tones", async () => {
    const tag = source("components/NameTag.tsx");
    expect(tag.slice(tag.indexOf("const introduce ="), tag.indexOf("const scan ="))).not.toContain('sfx("glint"');
    expect(tag).toContain('show(el, "intro")');
    expect(tag).toContain('sfx("glint", { gain: 0.35 })');
    const { clock, engine } = await setup();
    const { RECIPES } = await import("../src/web/audio/synth");
    const { ctx, buses } = engine.live()!;
    RECIPES.lockdown(ctx, buses.effects, 0, 0);
    expect(clock.oscillators.flatMap((node) => node.frequency.events.map(({ value }) => value))).not.toContain(2960);
    RECIPES.dead(ctx, buses.effects, 0, 0);
    expect(clock.oscillators.filter((node) => node.frequency.value === 480)).toHaveLength(3);
  });

  it("gates all gameplay ambience on a live stage, including after-scenes and closed autopsies", async () => {
    const app = source("App.tsx");
    expect(app).toContain("const gameplay = Boolean(live) && showStage && !autopsyShown && !afterOpen && !finale && !shiftDead");
    for (const field of ["tension", "room", "lastCalls"]) expect(app).toContain(`${field}: gameplay`);
    const { score, clock } = await setup();
    score.setScene(scene({ bed: "suite", room: "suite", level: 5 }));
    await advance();
    score.setScene(scene({ bed: "autopsy", level: 5 }));
    await advance(1500);
    score.setScene(scene({ bed: null, level: 5 }));
    await advance(1500);
    expect(clock.playing("room-suite")).toHaveLength(1);
    expect(clock.playing("room-suite")[0].disconnected).toBe(true);
  });
});

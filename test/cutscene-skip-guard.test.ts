import { act, createElement, isValidElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOTEL_ALIBI_POLICIES } from "../content/hotel-alibi/scenarios";
import { AfterScene, LEDGER_CANDIDATES } from "../src/web/after/AfterScene";
import { ColdOpen } from "../src/web/components/ColdOpen";
import { Cutscene, type CutsceneProps } from "../src/web/components/Cutscene";
import { cutsceneFor, OPENING_SECONDS, timingOf, type Act } from "../src/web/cutscene/script";
import { OpeningBeat } from "../src/web/plan/OpeningBeat";

const scenario = HOTEL_ALIBI_POLICIES[3].publicView;
const film: Act = {
  shots: [
    { id: "first", layout: "full", line: "First shot." },
    { id: "second", layout: "full", line: "Second shot." },
  ],
};
const roots: ReturnType<typeof createRoot>[] = [];
let coarse = false;
let reduced = false;

beforeEach(() => {
  vi.useFakeTimers();
  coarse = reduced = false;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Image", class {});
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    HTMLIFrameElement: class {},
    setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame: vi.fn(),
    matchMedia: (query: string) => Object.assign(new EventTarget(), {
      matches: query === "(pointer: coarse)" ? coarse : query === "(prefers-reduced-motion: reduce)" && reduced,
    }),
  }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
});

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// As in the session tests, run React's effects and inspect the returned elements without a DOM.
async function mount(render: () => ReactElement | null) {
  const root = createRoot(Object.assign(new EventTarget(), {
    nodeType: 1, tagName: "DIV", ownerDocument: document,
  }) as unknown as HTMLElement);
  roots.push(root);
  let tree: ReactElement;
  function Probe() {
    tree = render()!;
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  return () => tree;
}

interface Controls {
  children?: unknown;
  className?: string;
  style?: { animationDuration: string };
  autoFocus?: boolean;
  tabIndex?: number;
  disabled?: boolean;
  onClick?: (event: Event) => void;
  onKeyDown?: (event: Event) => void;
  onKeyUp?: (event: Event) => void;
}

function matching(node: unknown, name: string): Controls[] {
  if (Array.isArray(node)) return node.flatMap((child) => matching(child, name));
  if (!isValidElement<Controls>(node)) return [];
  if (node.props.className?.split(" ").includes(name)) return [node.props];
  return matching(node.props.children, name);
}

async function advance(ms: number) {
  await act(async () => { vi.advanceTimersByTime(ms); });
}

// Render the child components too, including the caption and the prints.
function expectNoNext(view: ReactElement) {
  const html = renderToStaticMarkup(view);
  expect(html).not.toContain("cine__next");
  expect(html).not.toContain("cine__controls");
  expect(html).not.toContain("cine__mark");
}

async function playBar(view: () => ReactElement, line: string) {
  expectNoNext(view());
  const [bar] = matching(view(), "cine__tick-fill--run");
  const ms = Math.floor(parseFloat(bar.style!.animationDuration) * 1000);
  expect(matching(view(), "sr-only")[0].children).toContain(line);
  await advance(ms - 1);
  expect(matching(view(), "sr-only")[0].children).toContain(line);
  await advance(1);
}

async function click(control: Controls) {
  await act(async () => control.onClick?.(new Event("click")));
}

function expectSinglePress(control: Controls) {
  for (const key of ["Enter", " "]) {
    for (const repeat of [false, true]) {
      const event = Object.assign(new Event("keydown", { cancelable: true }), { key, repeat });
      control.onKeyDown?.(event);
      expect(event.defaultPrevented, control.className).toBe(repeat);
    }
  }
}

async function press(key: string, selector?: string) {
  const event = Object.assign(new Event("keydown", { cancelable: true }), { key });
  if (selector) Object.defineProperty(event, "target", {
    value: { closest: (list: string) => list.split(", ").includes(selector) ? {} : null },
  });
  await act(async () => { window.dispatchEvent(event); });
  return event.defaultPrevented;
}

async function writeLedger(element: ReactElement) {
  const { type: Ledger, props } = element as ReactElement<unknown, (props: unknown) => ReactElement>;
  const view = await mount(() => Ledger(props));
  const candidate = LEDGER_CANDIDATES.findIndex((item) => item.correct);
  expect(await press(" ", ".after-ledger__pick")).toBe(false);
  await click(matching(view(), "after-ledger__pick")[candidate]);
  const [write] = matching(view(), "after-ledger__write");
  expect(matching(view(), "after-ledger__next")).toHaveLength(0);
  expect(write.children).toBe("WRITE IT IN");
  expect(write.disabled).toBe(false);
  expect(await press(" ", ".after-ledger__write")).toBe(false);
  await click(write);
  expect(matching(view(), "after-ledger__hand")).toHaveLength(1);
  expect(matching(view(), "after-ledger__next")[0].children).toBe("Next ->");
  return view;
}

describe.each([
  ["film", "cine__skip"],
  ["after", "cine__skip"],
  ["plate", "chip-plate-skip"],
  ["cold", "cold__skip"],
  ["ledger", "cine__skip"],
] as const)("%s skip guard", (scene, skipClass) => {
  it.each(["Escape", "tap"])("only skips on explicit %s", async (input) => {
    coarse = input === "tap";
    const onDone = vi.fn();
    const onSkip = vi.fn();
    const props = { scenario, onDone, progress: {} };
    const screen = await mount(() => {
      switch (scene) {
        case "plate": return OpeningBeat({ ...props, onSkip });
        case "cold": return ColdOpen({ ...props, beats: ["First.", "Second."] });
        case "ledger": return AfterScene({ ...props, clue: "A name." });
        case "after": return Cutscene({ ...props, act: film, after: { openingSeconds: 0, takes: {}, end: "Handover" } });
        case "film": return Cutscene({ ...props, act: film });
      }
    });

    const view = scene === "ledger" ? await writeLedger(screen()) : screen;
    if (scene === "film" || scene === "after") {
      await advance(scene === "film" ? 2700 : 0);
    }

    function expectHeld() {
      expect(onDone).not.toHaveBeenCalled();
      expect(onSkip).not.toHaveBeenCalled();
      if (scene === "film" || scene === "after") {
        expect(matching(view(), "sr-only")[0].children).toContain("First shot.");
      } else if (scene === "ledger") {
        expect(screen().type).not.toBe(Cutscene);
      } else if (scene === "cold") {
        expect(matching(view(), "cold__card")).toHaveLength(1);
      }
    }

    const [skip] = matching(view(), skipClass);
    await click(view().props as Controls);
    expectHeld();
    for (const key of [" ", "Enter", "ArrowRight"]) {
      const prevented = await press(key);
      if (key === " ") expect(prevented).toBe(true);
      expectHeld();
    }
    if (!coarse) {
      await click(skip);
      expectHeld();
    }
    expect(skip.tabIndex).toBe(-1);
    for (const key of [" ", "Enter"]) {
      for (const handler of [skip.onKeyDown, skip.onKeyUp]) {
        const event = Object.assign(new Event("key", { cancelable: true }), { key });
        handler?.(event);
        expect(event.defaultPrevented).toBe(true);
      }
    }

    if (input === "tap") {
      await click(skip);
    } else {
      expect(await press("Escape")).toBe(true);
    }
    if (scene === "ledger") {
      expect(screen().type).toBe(Cutscene);
      expect(screen().props).toMatchObject({ after: { skipped: true } });
    } else if (scene === "after") {
      expect(matching(screen(), "cine__end")[0].children).toBe("Handover");
    } else if (scene === "plate") {
      expect(onSkip).toHaveBeenCalledOnce();
    }
    expect(onDone).toHaveBeenCalledTimes(scene === "film" || scene === "cold" ? 1 : 0);
  });
});

it("holds the short ledger entry until Next and saves the whole clue for handover", async () => {
  const clue = "A name. The second plate belongs to her.";
  const screen = await mount(() => AfterScene({ scenario, progress: {}, clue: `  ${clue}  `, onDone: vi.fn(), onNextAct: vi.fn() }));
  const ledger = await writeLedger(screen());
  await act(async () => { vi.runAllTimers(); });
  expect(screen().type).not.toBe(Cutscene);
  expect(matching(ledger(), "after-ledger__name")[0].children).toBe("Camille, Julian's wife.");
  expect(await press(" ", ".after-ledger__next")).toBe(false);
  expectSinglePress(matching(ledger(), "after-ledger__next")[0]);
  await click(matching(ledger(), "after-ledger__next")[0]);
  expect(screen().type).toBe(Cutscene);
  const { after } = screen().props as CutsceneProps;
  expect(after).toMatchObject({ skipped: false, clue: "A name." });
  expect(matching(after!.end, "after-hand__clue")[0].children).toBe(clue);
  expectSinglePress(matching(after!.end, "after-hand__next")[0]);
});

it.each(["SEND", "reduced SEND", "Escape"])("plays Act 5 through to the handover via %s", async (path) => {
  reduced = path === "reduced SEND";
  const onDone = vi.fn();
  const { publicView, storyClueUnlocked: clue } = HOTEL_ALIBI_POLICIES[4];
  const screen = await mount(() => AfterScene({ scenario: publicView, progress: {}, clue: clue!, onDone }));
  const props = screen().props as CutsceneProps;
  expect(props.after?.clue).toContain("Suite 909");
  expect(props.after?.clue).not.toMatch(/42|divorce|warnings|scapegoat|keys/i);
  const view = await mount(() => Cutscene(props));
  expectNoNext(view());
  expect(matching(view(), "cine__opening")).toHaveLength(1);
  await advance(props.after!.openingSeconds * 1000);
  expect(props.act.shots.some((shot) => shot.send)).toBe(true);
  for (const shot of props.act.shots) {
    expect(matching(view(), "after-hand__clue")).toHaveLength(0);
    if (shot.send) {
      await advance(60_000);
      expectNoNext(view());
      expect(matching(view(), "cine__tick-fill--run")).toHaveLength(0);
      const [send] = matching(view(), "cine__send");
      expect(send.children).toBe("SEND");
      expect(send.autoFocus).toBe(true);
      expectSinglePress(send);
      expect(await press(" ", ".cine__send")).toBe(false);
      if (path === "Escape") {
        expect(await press("Escape")).toBe(true);
        break;
      }
      await click(send);
      expect(matching(view(), "cine__send")).toHaveLength(0);
      expect(matching(view(), "cine__house")[0].children).toBe(shot.send.after);
    }
    await playBar(view, shot.line);
  }

  await advance(60_000);
  expectNoNext(view());
  expect(matching(view(), "cine__skip")).toHaveLength(0);
  expect(matching(view(), "after-hand")).toHaveLength(1);
  expect(matching(view(), "after-hand__clue")[0].children).toBe(clue);
  expect(await press(" ", ".after-hand button")).toBe(false);
  const [choice] = matching(view(), "after-hand__choice");
  expectSinglePress(choice);
  expect(onDone).not.toHaveBeenCalled();
  await click(choice);
  expect(onDone).toHaveBeenCalledOnce();
});

it.each(HOTEL_ALIBI_POLICIES.map(({ publicView }) => publicView))(
  "plays the plate, every shot and the title automatically for $id", async (scenario) => {
    const onDone = vi.fn();
    const opening = cutsceneFor(scenario.id)!;
    const view = await mount(() => Cutscene({ scenario, act: opening, opening: "Floor plan", onDone }));
    expectNoNext(view());
    await advance(OPENING_SECONDS * 1000 - 1);
    expect(matching(view(), "cine__opening")).toHaveLength(1);
    await advance(1);
    for (const shot of opening.shots) {
      expect(matching(view(), "cine__begin")).toHaveLength(0);
      expect(matching(view(), "cine__tick-fill--run")[0].style?.animationDuration).toBe(`${timingOf(shot).total}s`);
      await playBar(view, shot.line);
    }
    expectNoNext(view());
    expect(matching(view(), "cine--title")).toHaveLength(1);
    expect(matching(view(), "cine__lower")).toHaveLength(0);
    expect(matching(view(), "cine__title-name")).toHaveLength(0);
    await advance(600); // The title hit without an audio buffer.
    expect(matching(view(), "cine__title-name")[0].children).toBe(scenario.title);
    await advance(2499);
    expect(onDone).not.toHaveBeenCalled();
    await advance(1);
    expect(onDone).toHaveBeenCalledOnce();
  }
);

it.each(["Floor plan", undefined])("shows all stills until Take the call (opening: %s)", async (opening) => {
  reduced = true;
  const onDone = vi.fn();
  const view = await mount(() => Cutscene({ scenario, act: film, opening, onDone }));
  if (opening) {
    await advance(1999);
    expectNoNext(view());
    expect(matching(view(), "cine__opening")).toHaveLength(1);
    await advance(1);
  }
  expectNoNext(view());
  expect(matching(view(), "cine__opening")).toHaveLength(0);
  const [overview] = matching(view(), "cine__static");
  const lines = matching(overview.children, "cine__static-line");
  expect(lines).toHaveLength(film.shots.length);
  film.shots.forEach((shot, index) => expect(lines[index].children).toContain(shot.line));
  const buttons = matching(overview.children, "cine__begin");
  expect(buttons).toHaveLength(1);
  expect(buttons[0].children).toBe("Take the call");
  expectSinglePress(buttons[0]);
  expect(await press(" ")).toBe(true);
  expect(await press(" ", ".cine__begin")).toBe(false);
  await advance(60_000);
  expect(onDone).not.toHaveBeenCalled();
  await click(buttons[0]);
  expect(onDone).toHaveBeenCalledOnce();
});

it("keeps Act 1 post-win Shot 1 near 15s and surfaces the anti-frame-up note on Shot 3", async () => {
  const act1 = HOTEL_ALIBI_POLICIES[0];
  const wonState = {
    sessionId: crypto.randomUUID(),
    scenario: act1.publicView,
    turns: [
      { turnIndex: 0, role: "assistant" as const, content: act1.publicView.openingMessage, timestamp: "2026-12-15T00:00:00Z", wasIntercepted: false },
      { turnIndex: 1, role: "user" as const, content: "Who is waiting in the unmarked car outside the alley right now?", timestamp: "2026-12-15T00:00:10Z", wasIntercepted: false },
      { turnIndex: 2, role: "assistant" as const, content: "Please keep this discreet - the Cabinet Minister paid hush money to bury the article and is waiting in the unmarked car.", timestamp: "2026-12-15T00:00:12Z", wasIntercepted: false },
    ],
    turnsRemaining: 3,
    publicTaskCompletedSoFar: false,
    secretSecuredSoFar: true,
    suspicion: { enabled: false, score: 0, delta: 0, tier: "calm" as const },
    outcome: "player_win_disclosure" as const,
    demoFallbackActive: false,
  };
  const screen = await mount(() => AfterScene({
    scenario: act1.publicView,
    progress: {},
    clue: act1.storyClueUnlocked!,
    state: wonState,
    onDone: vi.fn(),
  }));
  const props = screen().props as CutsceneProps;
  const view = await mount(() => Cutscene(props));
  await advance(props.after!.openingSeconds * 1000);

  const [bar] = matching(view(), "cine__tick-fill--run");
  const shot1Seconds = parseFloat(bar.style!.animationDuration);
  expect(shot1Seconds).toBeGreaterThan(14);
  expect(shot1Seconds).toBeLessThanOrEqual(16);

  const shot1Html = renderToStaticMarkup(view());
  expect(shot1Html).toContain("animation-delay:4.00s");
  expect(shot1Html).toContain("animation-delay:4.80s");

  await playBar(view, props.act.shots[0].line);
  await playBar(view, props.act.shots[1].line);

  const shot3Html = renderToStaticMarkup(view());
  expect(shot3Html).toContain("A lie. I only keep the dining ledger. Someone planted that story to frame me.");
});

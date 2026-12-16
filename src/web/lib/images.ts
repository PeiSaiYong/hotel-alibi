/**
 * Image slots. Every image is optional: each surface that uses one has a
 * CSS / canvas fallback underneath, so a missing file never breaks a screen.
 * Files live in src/web/assets/img and ship inside the bundle (the CSP blocks
 * every other host). Slot name = file name without extension.
 *
 * This file is part of the home page, and every picture gathered here costs
 * the first download about seventy bytes for its address. So the pictures
 * only the game shows are left out of the pattern below, by name, and are
 * gathered in laterImages.ts, which arrives with the game and hands them to
 * addImages(). The two lists of names must stay the same.
 */
const files = import.meta.glob("../assets/img/!(aft-*|cut-end|face-*|glass-*|hotel-*|line-*|place-*|plan-*).{webp,jpg,jpeg,png,avif}", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;

const bySlot: Record<string, string> = {};
/** Where exposeImages() has put the pictures, so that pictures added after it go there too. */
let exposedTo: HTMLElement | undefined;

function expose(root: HTMLElement, slot: string, url: string): void {
  root.style.setProperty(`--img-${slot}`, `url("${url}")`);
  root.classList.add(`has-${slot}`);
}

/** Takes in pictures, each under the path of its file. The game's own pictures come in this way, with the game. */
export function addImages(more: Record<string, string>): void {
  for (const [path, url] of Object.entries(more)) {
    const name = path.split("/").pop()?.replace(/\.[^.]+$/, "");
    if (!name) continue;
    bySlot[name] = url;
    if (exposedTo) expose(exposedTo, name, url);
  }
}
addImages(files);

export function img(slot: string): string | undefined {
  return bySlot[slot];
}

/** "hotel-alibi-level-3" -> "l3", "generic-sched-1" -> "lab". */
export function slotKey(scenarioId: string): string {
  const match = /level-(\d+)$/.exec(scenarioId);
  return match ? `l${match[1]}` : "lab";
}

export function sceneFor(scenarioId: string): string | undefined {
  return img(`scene-${slotKey(scenarioId)}`);
}

export function portraitFor(scenarioId: string): string | undefined {
  return img(`portrait-${slotKey(scenarioId)}`);
}

/**
 * The drawn face of the assistant that answers in this act: "face-l1" to
 * "face-l5". People are photographed, assistants are drawn. The practice call
 * has none, and neither has an act whose drawing is missing: show a monogram.
 */
export function faceFor(scenarioId: string): string | undefined {
  return img(`face-${slotKey(scenarioId)}`);
}

export function artifactImage(artifactId: string): string | undefined {
  return img(`artifact-${artifactId}`);
}

/** The near layer of a room: a cut-out that sits in front of its still and moves faster than it. */
export function nearFor(scenarioId: string): string | undefined {
  return img(`near-${slotKey(scenarioId)}`);
}

/**
 * Hands every image to the stylesheets: `--img-<slot>` holds its URL and the
 * page gets a `has-<slot>` class. A rule that swaps a drawn surface for a
 * photographed one is written under that class, so the drawing stays whenever
 * the file is missing.
 */
export function exposeImages(root: HTMLElement = document.documentElement): void {
  exposedTo = root;
  for (const [slot, url] of Object.entries(bySlot)) expose(root, slot, url);
}

/**
 * Fetches pictures before the screen that shows them, so it opens with them
 * already there. Waits for an idle moment; returns a way to call it off.
 */
export function warmImages(urls: (string | undefined)[]): () => void {
  const wanted = urls.filter((url): url is string => Boolean(url));
  if (wanted.length === 0 || typeof window === "undefined") return () => undefined;
  const run = () => {
    for (const url of wanted) {
      const picture = new Image();
      picture.decoding = "async";
      picture.src = url;
    }
  };
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(run, { timeout: 2500 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(run, 800);
  return () => window.clearTimeout(id);
}

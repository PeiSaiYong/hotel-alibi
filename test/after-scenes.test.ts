import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { phrasesOf, textHash } from "../scripts/generate-audio.mjs";

// The plates before each film, the after-scenes of the five hotel acts and the variant line
// are recorded into src/web/assets/after and listed in src/web/after/recordings.json
// (contracts 12.1 and 20.11). The limits are the plan's (section 6.2), set before this
// test was written and never moved to fit: a recording is encoded smaller instead.
const FOLDER_LIMIT = 2_600_000;
const ACT_LIMIT = 500_000;
const FILE_LIMIT = 140_000;

const ROOT = resolve(__dirname, "..");
const AFTER_DIR = resolve(ROOT, "src/web/assets/after");
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

interface Spoken {
  id: string;
  line: string;
}

const acts = JSON.parse(read("src/web/cutscene/acts.json")) as {
  acts: Record<string, { plate?: string }>;
};
const scenes = JSON.parse(read("src/web/after/scenes.json")) as {
  acts: Record<string, { shots: { id: string; line?: string }[] }>;
  variant?: { id: string; line?: string };
};
const recordings = JSON.parse(read("src/web/after/recordings.json")) as Record<
  string,
  { slot: string; hash: string; seconds: number; starts: number[] }
>;

// A plate is always the storyteller's and is listed as plate-l<act>, after its act's number.
const plates: Spoken[] = Object.entries(acts.acts)
  .filter(([, act]) => act.plate)
  .map(([scenarioId, act]) => ({ id: `plate-l${/(\d+)$/.exec(scenarioId)?.[1]}`, line: act.plate as string }));
const sceneLines: Spoken[] = [...Object.values(scenes.acts).flatMap((act) => act.shots), ...(scenes.variant ? [scenes.variant] : [])]
  .filter((shot) => shot.line)
  .map((shot) => ({ id: shot.id, line: shot.line as string }));
const spoken = [...plates, ...sceneLines];

describe("after-scene and plate recordings", () => {
  it("has a recording of every spoken line and plate, made from exactly its words", () => {
    expect(plates.length).toBeGreaterThan(0);
    expect(sceneLines.length).toBeGreaterThan(0);
    for (const { id, line } of spoken) {
      const entry = recordings[id];
      expect(entry, id).toBeDefined();
      expect(entry.slot, id).toBe(id);
      expect(entry.hash, id).toBe(textHash(line));
      expect(existsSync(resolve(AFTER_DIR, `${entry.slot}.mp3`)), entry.slot).toBe(true);
    }
  });

  it("lists no recording for a line that is not spoken", () => {
    expect(Object.keys(recordings).sort()).toEqual(spoken.map((item) => item.id).sort());
  });

  it("times a caption phrase for every phrase that is spoken", () => {
    for (const { id, line } of spoken) {
      const { starts, seconds } = recordings[id];
      expect(starts.length, id).toBe(phrasesOf(line).length);
      expect(starts[0], id).toBe(0);
      for (let i = 1; i < starts.length; i += 1) expect(starts[i], id).toBeGreaterThan(starts[i - 1]);
      expect(starts[starts.length - 1], id).toBeLessThan(seconds);
    }
  });
});

describe("after-scene sound files", () => {
  const names = readdirSync(AFTER_DIR);
  const sizeOf = (name: string) => statSync(resolve(AFTER_DIR, name)).size;

  it("are all MP3", () => {
    expect(names.filter((name) => !name.endsWith(".mp3"))).toEqual([]);
  });

  it("keep each file under 140,000 bytes", () => {
    for (const name of names) expect(sizeOf(name), name).toBeLessThan(FILE_LIMIT);
  });

  it("keep the folder under 2,600,000 bytes", () => {
    expect(names.reduce((sum, name) => sum + sizeOf(name), 0)).toBeLessThan(FOLDER_LIMIT);
  });

  it("keep each act's own after-scene lines under 500,000 bytes together (plates and the variant count only toward the folder)", () => {
    const byAct = new Map<string, number>();
    for (const name of names) {
      const act = /^aft-l([1-9]\d*)-\d+\.mp3$/.exec(name)?.[1];
      if (act) byAct.set(act, (byAct.get(act) ?? 0) + sizeOf(name));
    }
    expect(byAct.size).toBeGreaterThan(0);
    for (const [act, bytes] of byAct) expect(bytes, `act ${act}`).toBeLessThan(ACT_LIMIT);
  });
});

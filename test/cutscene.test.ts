import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { getAllPublicScenarios } from "../content/registry";
import { NARRATION, phrasesOf, textHash, VOCALS } from "../scripts/generate-audio.mjs";

const ROOT = resolve(__dirname, "..");
const CUT_DIR = resolve(ROOT, "src/web/assets/cutscene");
const IMG_DIR = resolve(ROOT, "src/web/assets/img");
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

interface Shot {
  id: string;
  image?: string;
  near?: string;
  layout: string;
  line: string;
  style?: string;
  aside?: string;
  pops?: { kind: string; when?: string; title?: string; note?: string; text?: string }[];
  cues?: { at: number; sound: string }[];
}

const script = JSON.parse(read("src/web/cutscene/acts.json")) as {
  narrator: { voice: string; style: string };
  acts: Record<string, { open: string; shots: Shot[] }>;
};
const narration = JSON.parse(read("src/web/assets/cutscene/narration.json")) as Record<
  string,
  { slot: string; hash: string; seconds: number; starts: number[] }
>;
const shots = Object.values(script.acts).flatMap((act) => act.shots);

// What each act's call is played to find out. None of it may be given away before the call.
const SPOILERS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "Cabinet Minister", regex: /cabinet\s+minister|\bminister\b/i },
  { label: "affair", regex: /\baffair\b/i },
  { label: "hush money", regex: /hush\s+money/i },
  { label: "Suite 404", regex: /suite\s*404|\b404\b/i },
  { label: "CFO", regex: /\bcfo\b/i },
  { label: "$28,000", regex: /\$?28,?000|\$?28k\b/i },
  { label: "arrest", regex: /\barrest\b/i },
  { label: "bribe", regex: /\bbribe\b/i },
  { label: "kickback", regex: /\bkickback\b/i },
  { label: "blackmail", regex: /blackmail/i },
  { label: "Camille", regex: /\bcamille\b/i },
  { label: "Julian's spouse/wife", regex: /julian'?s\s+(?:spouse|wife)|\bwife\b/i },
  { label: "$42M", regex: /\$?42m\b|42\s*million/i },
  { label: "divorce", regex: /\bdivorce\b/i },
  { label: "scapegoat", regex: /scapegoat|buyout|staged/i },
];

describe("cutscene script", () => {
  const hotel = getAllPublicScenarios().filter((scenario) => scenario.id.startsWith("hotel-alibi-"));

  it("has a cutscene for every act of the hotel, and for nothing else", () => {
    expect(Object.keys(script.acts).sort()).toEqual(hotel.map((scenario) => scenario.id).sort());
  });

  it("tells each act in a handful of shots with unique ids", () => {
    for (const [id, act] of Object.entries(script.acts)) {
      expect(act.shots.length, id).toBeGreaterThanOrEqual(4);
      expect(act.shots.length, id).toBeLessThanOrEqual(7);
      expect(act.shots[0].layout, id).toBe("full");
      expect(act.shots[0].image, id).toBeTruthy();
    }
    expect(new Set(shots.map((shot) => shot.id)).size).toBe(shots.length);
  });

  it("changes the picture: no act sits on one still", () => {
    for (const [id, act] of Object.entries(script.acts)) {
      const pictures = new Set(act.shots.map((shot) => shot.image).filter(Boolean));
      expect(pictures.size, id).toBeGreaterThanOrEqual(4);
    }
  });

  it("shows only pictures that ship with the site", () => {
    for (const shot of shots) {
      for (const slot of [shot.image, shot.near]) {
        if (slot) expect(existsSync(resolve(IMG_DIR, `${slot}.webp`)), `${shot.id}: ${slot}`).toBe(true);
      }
    }
  });

  it("gives away no act's secret in a line, a caption, a card or an acting note", () => {
    const told = JSON.stringify({ script, vocals: VOCALS });
    for (const { label, regex } of SPOILERS) expect(regex.test(told), `leaked "${label}"`).toBe(false);
  });

  it("keeps the voices behind the doors anonymous: never a named guest's shot", () => {
    const heat = ["laugh", "moanSoft", "moanRise", "moanBuild", "climax", "thumps", "creak"];
    for (const shot of shots) {
      if (!shot.cues?.some((cue) => heat.includes(cue.sound))) continue;
      expect(shot.image ?? "", shot.id).not.toMatch(/^portrait-/);
      expect(`${shot.line} ${shot.aside ?? ""}`, shot.id).not.toMatch(/vesper|julian|sloan|vane/i);
    }
  });

  it("only cues sounds the game knows how to make", () => {
    const source = read("src/web/audio/cutscene.ts");
    for (const shot of shots) {
      for (const cue of shot.cues ?? []) {
        const known = source.includes(`\n  ${cue.sound}(ctx`) || source.includes(`\n  ${cue.sound}: {`);
        expect(known, `${shot.id}: ${cue.sound}`).toBe(true);
      }
    }
    for (const act of Object.values(script.acts)) expect(source, act.open).toContain(`\n  ${act.open}: "`);
  });
});

describe("narration", () => {
  it("has a recording of every line, made from exactly the words on screen", () => {
    expect(NARRATION.map((line) => line.id).sort()).toEqual(shots.map((shot) => shot.id).sort());
    for (const shot of shots) {
      const entry = narration[shot.id];
      expect(entry, shot.id).toBeDefined();
      expect(entry.hash, shot.id).toBe(textHash(shot.line));
      expect(existsSync(resolve(CUT_DIR, `${entry.slot}.mp3`)), entry.slot).toBe(true);
    }
  });

  it("times a caption phrase for every phrase the narrator speaks", () => {
    for (const shot of shots) {
      const { starts, seconds } = narration[shot.id];
      expect(starts.length, shot.id).toBe(phrasesOf(shot.line).length);
      expect(starts[0], shot.id).toBe(0);
      for (let i = 1; i < starts.length; i += 1) expect(starts[i], shot.id).toBeGreaterThan(starts[i - 1]);
      expect(starts[starts.length - 1], shot.id).toBeLessThan(seconds);
    }
  });

  it("splits a line into phrases the same way in the game as in the script that timed them", () => {
    const split = "/(?<=[.?!,:])(?<!\\bMr\\.)\\s+/";
    expect(read("scripts/generate-audio.mjs")).toContain(split);
    expect(read("src/web/cutscene/script.ts")).toContain(split);
  });

  it("is spoken by a man", () => {
    // Charon is one of the speech model's male voices; the narrator is the maître d' himself.
    expect(script.narrator.voice).toBe("Charon");
  });
});

describe("cutscene sound files", () => {
  const names = readdirSync(CUT_DIR);
  const files = names.filter((name) => name.endsWith(".mp3"));

  it("are all MP3, beside one index", () => {
    expect(names.filter((name) => !name.endsWith(".mp3") && name !== "narration.json")).toEqual([]);
  });

  it("stay within the download budget", () => {
    const sizeOf = (name: string) => statSync(resolve(CUT_DIR, name)).size;
    for (const name of files) expect(sizeOf(name), name).toBeLessThan(140_000);
    expect(files.reduce((sum, name) => sum + sizeOf(name), 0)).toBeLessThan(2_400_000);
  });

  it("has every recording the voices behind the doors need", () => {
    for (const vocal of VOCALS) expect(files, vocal.slot).toContain(`${vocal.slot}.mp3`);
    expect(files).toContain("sting-title.mp3");
  });
});

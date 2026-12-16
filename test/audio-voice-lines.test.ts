import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { getAllPublicScenarios } from "../content/registry";
import { textHash, VOICE_LINES } from "../scripts/generate-audio.mjs";

const AUDIO_DIR = resolve(__dirname, "../src/web/assets/audio");
const index = JSON.parse(readFileSync(resolve(AUDIO_DIR, "voice.json"), "utf8")) as Record<
  string,
  { slot: string; hash: string }
>;

describe("recorded opening lines", () => {
  const scenarios = getAllPublicScenarios();

  it("has one line for every call, and only for calls that exist", () => {
    expect(VOICE_LINES.map((line) => line.scenarioId).sort()).toEqual(scenarios.map((scenario) => scenario.id).sort());
  });

  it("speaks exactly the public opening message, word for word", () => {
    for (const line of VOICE_LINES) {
      const scenario = scenarios.find((item) => item.id === line.scenarioId);
      expect(line.text, line.slot).toBe(scenario?.openingMessage);
    }
  });

  it("ships a recording whose stored hash matches the message it was made from", () => {
    for (const scenario of scenarios) {
      const entry = index[scenario.id];
      expect(entry, scenario.id).toBeDefined();
      expect(entry.hash, scenario.id).toBe(textHash(scenario.openingMessage));
      expect(existsSync(resolve(AUDIO_DIR, `${entry.slot}.mp3`)), entry.slot).toBe(true);
    }
  });

  it("gives the actor no direction that names a guest's secret", () => {
    // The acting notes go to an outside speech model and sit in the repository in plain text.
    for (const line of VOICE_LINES) {
      expect(line.style, line.slot).not.toMatch(/affair|hush money|bribe|blackmail|suite 404|camille|minister/i);
    }
  });
});

describe("sound files", () => {
  const files = readdirSync(AUDIO_DIR).filter((name) => name.endsWith(".mp3"));

  it("are all MP3, so every browser the game supports can play them", () => {
    const others = readdirSync(AUDIO_DIR).filter((name) => !name.endsWith(".mp3") && name !== "voice.json");
    expect(others).toEqual([]);
  });

  it("stay within the download budget", () => {
    const sizeOf = (name: string) => statSync(resolve(AUDIO_DIR, name)).size;
    for (const name of files) {
      const limit = name.startsWith("music-") ? 1_600_000 : 200_000;
      expect(sizeOf(name), name).toBeLessThan(limit);
    }
    expect(files.reduce((sum, name) => sum + sizeOf(name), 0)).toBeLessThan(9_000_000);
  });
});

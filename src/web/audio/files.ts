/**
 * Sound files. Every one is optional: an effect without a file is made in code
 * (see synth.ts), and music or a voice line without a file is simply not played.
 * Files live in src/web/assets/audio and ship with the site, because the
 * content security policy allows no other host. Slot name = file name without
 * extension. scripts/generate-audio.mjs writes them.
 */
import type { PublicScenarioView } from "../../shared/contracts";
import voiceIndex from "../assets/audio/voice.json";

// "no-inline" keeps small files as files: the policy does not allow sound from a data: address.
const files = import.meta.glob("../assets/audio/*.mp3", {
  eager: true,
  query: "?url&no-inline",
  import: "default",
}) as Record<string, string>;

const bySlot: Record<string, string> = {};
for (const [path, url] of Object.entries(files)) {
  const name = path.split("/").pop()?.replace(/\.[^.]+$/, "");
  if (name) bySlot[name] = url;
}

export function sound(slot: string): string | undefined {
  return bySlot[slot];
}

/** The same hash scripts/generate-audio.mjs stores for each recorded line. */
export function textHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

const recorded = voiceIndex as Record<string, { slot: string; hash: string } | undefined>;

/**
 * The recording of this call's opening message, if there is one and it says
 * exactly what the message says. If the message is ever reworded, the old
 * recording stops playing rather than speaking different words.
 */
export function openingVoice(scenario: PublicScenarioView): string | undefined {
  const entry = recorded[scenario.id];
  if (!entry || entry.hash !== textHash(scenario.openingMessage)) return undefined;
  return sound(entry.slot);
}

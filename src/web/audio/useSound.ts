import { useSyncExternalStore } from "react";
import { soundSettings, subscribeSound, type SoundSettings } from "./core";

/**
 * The player's sound choices. Re-renders when they change. Kept apart from the
 * rest of the sound system so the home page can show the switch without
 * carrying the mixer.
 */
export function useSound(): SoundSettings {
  return useSyncExternalStore(subscribeSound, soundSettings, soundSettings);
}

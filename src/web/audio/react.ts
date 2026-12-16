/** The sound system, as React sees it. */
import { useEffect, useSyncExternalStore } from "react";
import { setScene, type Scene } from "./score";
import { installUiSounds } from "./ui";
import { openingClockNow, ringingNow, speakingNow, subscribeVoice } from "./voice";

/** The id of the scenario whose opening line is being spoken (from its chime to its last word), or null. */
export function useSpeaking(): string | null {
  return useSyncExternalStore(subscribeVoice, speakingNow, () => null);
}

/**
 * The id of the scenario whose line is ringing: the call has connected and
 * the assistant's chime has not yet sounded. The call frame reads RINGING for
 * as long as this names its scenario. Null with sound off, where nothing rings.
 */
export function useRinging(): string | null {
  return useSyncExternalStore(subscribeVoice, ringingNow, () => null);
}

/** Where the opening line's recording has got to. */
export interface OpeningClock {
  /**
   * Seconds since the opening line's recording began to play. Below zero
   * while the line still rings and chimes: the first word is that far off.
   */
  at: number;
  /** The recording's length. */
  seconds: number;
}

/**
 * The opening line's clock, or null when no opening line is playing (sound
 * off, nothing recorded, not yet loaded, or finished). Not a hook: call it at
 * the start of a reveal, or on a frame.
 */
export function openingClock(): OpeningClock | null {
  return openingClockNow();
}

/** Clicks make their sounds for as long as the calling component is mounted. */
export function useUiSounds(): void {
  useEffect(() => installUiSounds(), []);
}

/** Keeps the music, the room and the line in step with what is on screen. */
export function useScene(scene: Scene): void {
  const { bed, tension, room, muffled, waiting, lastCalls, level } = scene;
  useEffect(() => {
    setScene({ bed, tension, room, muffled, waiting, lastCalls, level });
  }, [bed, tension, room, muffled, waiting, lastCalls, level]);
}

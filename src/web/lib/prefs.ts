import { PREFS_KEY } from "./storage";

/**
 * The player's settings that are not about sound. Today there is one: how a
 * reply from the assistant is shown. They are kept on this device under
 * "alibi.prefs.v1" (PREFS_KEY), and this file is the only code that reads or
 * writes that key. "Start over" keeps them, as it keeps the sound settings.
 *
 * This file is part of the game, not of the home page: nothing the home page
 * loads may import it.
 */

/** A reply's words arrive at speaking pace ("spoken"), or the whole reply is shown at once ("atOnce"). */
export type ReplyPace = "spoken" | "atOnce";

export interface Prefs {
  /** The menu setting "Replies: spoken / at once". */
  replies: ReplyPace;
}

/** What a player who has never changed a setting gets. */
export const DEFAULT_PREFS: Readonly<Prefs> = { replies: "atOnce" };

/** The settings saved on this device. Anything missing or unreadable is the default. */
export function loadPrefs(): Prefs {
  let saved: unknown = null;
  try {
    saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? "null");
  } catch {
    /* private mode, or something else wrote there: the defaults */
  }
  const replies = (saved as Partial<Prefs> | null)?.replies;
  return { replies: replies === "atOnce" || replies === "spoken" ? replies : DEFAULT_PREFS.replies };
}

/** Remembers the settings on this device. If the browser will not store them, nothing is remembered. */
export function savePrefs(prefs: Prefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ replies: prefs.replies }));
  } catch {
    /* private mode or quota: nothing is remembered */
  }
}

export { PREFS_KEY };

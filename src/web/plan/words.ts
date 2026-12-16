/**
 * The house plan's words: script.md, W8 ("Words final"). Every label the plan
 * prints comes from here, numbered as W8's table numbers them. Place names come
 * from `data.ts`; the slate is the header's own line (`headerLine`).
 */
import type { ActLevel } from "./data";

export const PLAN_WORDS = {
  /** 1. Button and frame title. */
  title: "HOUSE PLAN",
  /** 2. Stamp beside the dot, always. */
  here: "YOU ARE HERE",
  /** 10. List heading. */
  calls: "TONIGHT'S CALLS",
  /** 11. An act not yet won, in the list. */
  later: "later tonight",
  /** 16. House stamp by the rail, only if Acts 1, 2 and 3 are all won. */
  threeForThree: "three for three",
  /** 17. Pencilled on the lines that rise to nine, once Act 3 is won. */
  sixPm: "6:00 PM",
  /** 15. On Act 5's summons when won, and on every unstruck card of Acts 1 to 3 once Act 5 is won. */
  void: "VOID · midnight",
  /** 21. On a card that was not struck, at the end of the call: the play screen's, never kept on the plan. */
  stands: "STANDS",
} as const;

/** 3. A level's name. Printed only while it is played or once it is won. */
export function levelName(level: ActLevel): string {
  return `${level.label} · ${level.room.toUpperCase()}`;
}

/** 5. The guest's place, on the level in play. */
const GUEST_NOW: Record<number, string> = {
  1: "VESPER · 8:15 BOOKING",
  2: "JULIAN · TABLE 9 (9:10)",
  3: "SLOAN · BOOTH 1 (10:05)",
  4: "SUITE 909 · supper order",
  5: "MR. VANE · SUITE 909 · will not open",
};

export function guestNow(level: ActLevel): string {
  return GUEST_NOW[level.level] ?? "";
}

/** 6. Act 4, once won: Suite 909's words replace the supper order. */
export const SUPPER_WON = "SUITE 909 · two for supper";

/** 8. The line under the slate: "ACT 2 OF 5 · THE GRILL DESK". The header counts in acts, so the plan does too. */
export function levelLine(level: ActLevel): string {
  return `ACT ${level.level} OF 5 · ${level.mine.toUpperCase()}`;
}

const COUNT = ["no calls won", "one call won", "two calls won", "three calls won", "four calls won", "five calls won"];

/** How many calls are won, in the rail's words: "two calls won". */
export function wonWords(count: number): string {
  return COUNT[Math.max(0, Math.min(5, count))];
}

/** 9. The rail's words: "ACT 3 OF 5 · two calls won". It counts wins, not height. */
export function railWords(level: ActLevel | undefined, count: number): string {
  return level ? `ACT ${level.level} OF 5 · ${wonWords(count)}` : wonWords(count);
}

/** 12. The next unwon act, in the list: "NEXT · 9:10 PM · third floor · the Grill". */
export function nextWords(level: ActLevel, time: string): string {
  return `NEXT · ${time} · ${level.floor} · ${level.room}`;
}

/** 13 to 15. The stamp on a won card: WITHDRAWN on an invitation, ORDER TAKEN on the order, VOID · midnight on the summons. */
export function stampFor(level: ActLevel): string {
  if (level.level === 4) return "ORDER TAKEN";
  if (level.level === 5) return PLAN_WORDS.void;
  return "WITHDRAWN";
}

/** 19. The pencilled note, one per level, once it is won. */
const NOTES: Record<number, string> = {
  1: "misinformed. by whom?",
  2: "a message at six. unsigned.",
  3: "traced. ninth floor.",
  4: "two for supper.",
  5: "void at midnight.",
};

export function noteFor(level: ActLevel): string {
  return NOTES[level.level] ?? "";
}

/** 20. The "cc:" line on his own invitation: the guests of Acts 1 to 3 won. No line if none. */
export function ccLine(names: string[], addressee: string): string | null {
  const others = names.filter((name) => name !== addressee);
  return others.length > 0 ? `cc: ${others.join(" · ")}` : null;
}

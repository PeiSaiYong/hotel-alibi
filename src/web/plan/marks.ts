/**
 * What saved progress earns on the house plan. The game saves only which acts
 * were won, so this reads nothing else: an act is won when its scenario id is
 * a key of `progress`. A lost call leaves no mark.
 */
import type { Progress } from "../lib/storage";
import { ACT_IDS, LEVELS } from "./data";

export interface PlanMarks {
  /** Scenario ids of the acts won, in act order. One struck card each, and no other. */
  struck: string[];
  /** True only when acts 1, 2 and 3 are all won. */
  threeForThree: boolean;
  /** Once Act 5 is won: the scenario ids among acts 1 to 3 that were not won. Each is stamped "VOID · midnight". Empty before that. */
  voided: string[];
  /** The guests' names (`LEVELS[id].who`) of the acts won, in act order, each name once. */
  cc: string[];
}

function isWon(progress: Progress, scenarioId: string): boolean {
  return Object.hasOwn(progress, scenarioId);
}

export function marksFor(progress: Progress): PlanMarks {
  const struck = ACT_IDS.filter((id) => isWon(progress, id));
  const firstThree = ACT_IDS.filter((id) => LEVELS[id].level <= 3);
  const last = ACT_IDS.find((id) => LEVELS[id].level === 5);
  const cc: string[] = [];
  for (const id of struck) {
    const who = LEVELS[id].who;
    if (!cc.includes(who)) cc.push(who);
  }
  return {
    struck,
    threeForThree: firstThree.length === 3 && firstThree.every((id) => isWon(progress, id)),
    voided: last && isWon(progress, last) ? firstThree.filter((id) => !isWon(progress, id)) : [],
    cc,
  };
}

/**
 * What a level of the plan may show. "now": the act on screen. "won": won and
 * not on screen. "plain": neither, a blank band with nothing named. The act on
 * screen that was also won before is "now", and keeps its struck card.
 */
export type LevelState = "now" | "won" | "plain";

export function levelState(scenarioId: string, current: string | null, marks: PlanMarks): LevelState {
  if (scenarioId === current) return "now";
  return marks.struck.includes(scenarioId) ? "won" : "plain";
}

/**
 * The next unwon act: the first one after the act on screen that is not won,
 * and failing that the lowest one not won. Never the act on screen itself.
 */
export function nextAct(marks: PlanMarks, current: string | null): string | undefined {
  const open = ACT_IDS.filter((id) => id !== current && !marks.struck.includes(id));
  const after = current ? LEVELS[current]?.level ?? 0 : 0;
  return open.find((id) => LEVELS[id].level > after) ?? open[0];
}

/** The first sentence of a clue: what is pencilled beside its won card. */
export function firstSentence(text: string): string {
  const trimmed = text.trim();
  // "Mr. Vane" does not end a sentence.
  const match = /^.+?(?<!\b(?:Mr|Mrs|Ms|Dr|St))[.!?](?=\s|$)/s.exec(trimmed);
  return match ? match[0] : trimmed;
}

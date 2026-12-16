import type { ReactNode } from "react";

/**
 * The one switch for the plain "AI" mark on every assistant picture and name
 * label. Turning it off removes the mark everywhere and changes nothing else.
 */
export const AI_MARK_ON: boolean = true;

/**
 * The "AI" mark itself, set beside an assistant's face or handle: two letters
 * struck like a hallmark into metal. Every part that shows the mark uses this
 * one, so the switch above governs them all. It is a mark, not a control: it
 * takes no focus and does nothing under the pointer. A screen reader says
 * "an AI". Its rules live in styles/lineunit.css.
 */
export function AiMark(): ReactNode {
  if (!AI_MARK_ON) return null;
  return (
    <span className="unit-ai" role="img" aria-label="an AI">
      AI
    </span>
  );
}

/**
 * An assistant's name with its mark. A name whose own last word is "AI"
 * ("Suite 909 Room-Service AI") has that word set as the mark, so the mark is
 * never doubled and the name still reads letter for letter.
 */
export function AiName({ name }: { name: string }): ReactNode {
  if (!AI_MARK_ON) return name;
  const own = /^(.*\S)\s+AI$/.exec(name);
  if (!own) {
    return (
      <>
        {name} <AiMark />
      </>
    );
  }
  return (
    <>
      {own[1]} <span className="unit-ai">AI</span>
    </>
  );
}

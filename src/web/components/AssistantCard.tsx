import type { ReactNode } from "react";
import type { PublicScenarioView } from "../../shared/contracts";
import { STATE_WORD } from "../lib/copy";
import { AiName } from "./AiMark";
import { LineFace, useLiveLight } from "./LineUnit";

export interface AssistantCardProps {
  scenario: PublicScenarioView;
  /** The who's-who words. They are written in App.tsx, where the tests look for them. */
  children: ReactNode;
}

/**
 * The shell of the who's-who card: the assistant's drawn face, large, with its
 * hallmark, and its one name with the "AI" mark, above the words App.tsx
 * passes in. Opened from the face on the line, the face keeps that face's
 * light and its state word is shown, live. The guest is on this card in words
 * only: no photograph.
 *
 * The words are rendered once, unchanged. Its rules live in styles/lineunit.css.
 */
export function AssistantCard({ scenario, children }: AssistantCardProps): ReactNode {
  const live = useLiveLight();
  return (
    <div className="unit-card">
      <p className="unit-card__who">
        {/* the mark is said once, after the name */}
        <span className="unit-card__face" aria-hidden="true">
          <LineFace scenario={scenario} light={live?.light ?? "listening"} tier={live?.tier ?? "calm"} width={120} />
        </span>
        <span className="unit-card__words">
          <b className="unit-card__name">
            <AiName name={scenario.guestHandle} />
          </b>
          {live && <span className="unit-card__state">{STATE_WORD[live.light]}</span>}
        </span>
      </p>
      {children}
    </div>
  );
}

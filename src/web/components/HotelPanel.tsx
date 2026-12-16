import type { CSSProperties, ReactNode } from "react";
import type { PublicScenarioView, SuspicionTier } from "../../shared/contracts";
import { isHotel } from "../lib/copy";
import { img } from "../lib/images";
import type { LineState } from "./LineUnit";

export interface HotelPanelProps {
  scenario: PublicScenarioView;
  /** The suspicion tier, or null in an act without suspicion. */
  tier: SuspicionTier | null;
  line: LineState;
}

/** My working place on a level: today's podium on the ground floor, then one picture for each storey up. */
function placeFor(level: number): string | undefined {
  return img(level <= 1 ? "cut-podium" : `place-l${level}`);
}

/**
 * The level's dressing (art 5.9 and 14.2): a strip of my working place on this
 * level behind the header and the top of the call frame, shaded so the words
 * over it stay readable; the surface under the whole screen; and the colour of
 * the level, warm at the street and colder with height. A new level changes the
 * dressing, never the positions.
 *
 * Scenery: nothing in it can be pressed, hovered or focused, and it says
 * nothing to a screen reader. A level whose picture has not landed keeps its
 * surface and its colour, with no strip. Its rules live in styles/hotel.css.
 */
export function HotelPanel({ scenario, line }: HotelPanelProps): ReactNode {
  if (!isHotel(scenario)) return null;
  const level = Math.min(5, Math.max(1, Math.round(scenario.levelNumber)));
  const picture = placeFor(level);
  return (
    <div className="hotel-panel" data-level={level} data-line={line} aria-hidden="true">
      <div className="hotel-surface" />
      {picture && <div className="hotel-strip" style={{ "--hotel-src": `url("${picture}")` } as CSSProperties} />}
      <div className="hotel-grade" />
    </div>
  );
}

import type { CSSProperties, ReactNode } from "react";
import type { PublicScenarioView } from "../../shared/contracts";
import { faceFor } from "../lib/images";

export interface MedallionProps {
  scenario: PublicScenarioView;
  /** Width and height in CSS pixels. 28 when left out. */
  size?: number;
  /** Drawn in dull brass, unlit: an act not yet played, or a line that is dead. */
  dim?: boolean;
}

/** The letter shown where an assistant has no drawing: the first of its name. */
export function monogramOf(scenario: PublicScenarioView): string {
  return (/[A-Za-z0-9]/.exec(scenario.guestHandle)?.[0] ?? "?").toUpperCase();
}

/**
 * The assistant's drawn face as a small round mark, set beside anything the
 * assistant says or is named on. Decoration: it carries no name of its own
 * and takes no focus. An act with no drawn face gets a monogram.
 *
 * The drawing is black line on a clear ground. It is used as a mask, so what
 * is seen is gold light in the shape of the lines. A guest's photograph is
 * never shown here. Its rules live in styles/lineunit.css.
 */
export function Medallion({ scenario, size = 28, dim = false }: MedallionProps): ReactNode {
  const face = faceFor(scenario.id);
  const style = { "--unit-w": `${size}px`, ...(face ? { "--unit-src": `url("${face}")` } : null) } as CSSProperties;
  return (
    <span className={`unit-medal${dim ? " is-dim" : ""}`} style={style} aria-hidden="true">
      {face ? <span className="unit-face" /> : <span className="unit-mono">{monogramOf(scenario)}</span>}
    </span>
  );
}

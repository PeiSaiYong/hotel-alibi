import { memo } from "react";
import { motion } from "motion/react";
import type { DeskArtifactView } from "../../shared/contracts";
import { LABEL, TAG, twoPart } from "../lib/copy";

/* ---------- what is lying on the desk ---------- */

const KIND_WORD: Record<DeskArtifactView["kind"], string> = {
  receipt: "Receipt",
  cctv: "Still frame",
  valet_stub: "Valet stub",
  kitchen_ticket: "Kitchen ticket",
  folio_ledger: "Folio",
  calendar_note: "Note",
};

/** Paper never lies square: each slip rests at its own small tilt. */
const REST_TILT = [-2, 1.6, -1.2];

/** Putting a paper back: 260 ms along the same arc, no bounce. */
const PUT_DOWN = { duration: 0.26, ease: [0.4, 0, 0.2, 1] } as const;

export interface DeskChitsProps {
  artifacts: DeskArtifactView[];
  inspected: string[];
  hotel: boolean;
  onPick: (artifact: DeskArtifactView) => void;
  /** Lifts the first paper not read yet (or the first); the player turns through the rest from there. */
  onOpenDesk: () => void;
}

/** The four-point glint: the one mark a thing not used yet carries. It goes once the paper is read. */
function Glint() {
  return (
    <svg className="prop-glint" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true" focusable="false">
      <path d="M12 0 C12.6 8 16 11.4 24 12 C16 12.6 12.6 16 12 24 C11.4 16 8 12.6 0 12 C8 11.4 11.4 8 12 0 Z" />
    </svg>
  );
}

/**
 * The act's papers, lying loose on the podium. Picking one up lifts that same
 * paper off the desk and brings it to the front (Inspect.tsx shares its
 * `layoutId`, "prop-" and the paper's id), and it goes back into its place.
 * A read paper loses its glint.
 */
function DeskChitsView({ artifacts, inspected, hotel, onPick, onOpenDesk }: DeskChitsProps) {
  return (
    <section className="chits" aria-label={hotel ? twoPart(LABEL.papers) : "Evidence"} data-coach="hints">
      <h3 className="shelf__label">
        {hotel ? (
          <span className="prop-label">
            <b>{LABEL.papers[0]}</b>
            <span>Facts to use in your messages</span>
          </span>
        ) : (
          "Evidence"
        )}
        <button
          type="button"
          className="shelf__more touch-reach"
          onClick={onOpenDesk}
          aria-label="View all clues"
          data-tag="View all clues"
        >
          View all
        </button>
      </h3>
      <ul className="chits__list">
        {artifacts.map((artifact, index) => {
          const seen = inspected.includes(artifact.id);
          return (
            <li key={artifact.id} className="prop-slot">
              <motion.button
                type="button"
                layoutId={`prop-${artifact.id}`}
                data-prop={artifact.id}
                className={`chit chit--${artifact.kind} prop-chit${seen ? " is-seen" : ""}`}
                style={{ rotate: REST_TILT[index % 3] }}
                whileHover={{ y: -4, scale: 1.03 }}
                whileTap={{ y: 1, scale: 0.98 }}
                transition={{ type: "spring", stiffness: 420, damping: 26, layout: PUT_DOWN }}
                onClick={() => onPick(artifact)}
                aria-label={`${seen ? TAG.paperRead : TAG.paper}: ${artifact.title}`}
                data-tag={seen ? TAG.paperRead : TAG.paper}
              >
                {!seen && <Glint />}
                <span className="chit__kind">{KIND_WORD[artifact.kind]}</span>
                <b className="chit__title">{artifact.title}</b>
                {!seen && (
                  <span className="prop-caption" aria-hidden="true">
                    {TAG.paper}
                  </span>
                )}
              </motion.button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Skips its work when nothing it shows has changed, such as while the player is typing. */
export const DeskChits = memo(DeskChitsView);

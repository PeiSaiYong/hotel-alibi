import { memo, useEffect, useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { PublicScenarioView, SessionStateResponse } from "../../shared/contracts";
import { BOOK, LABEL, STAMP, bookingDoneLine, leverageDoneLine, type Marks } from "../lib/copy";
import { usePrefersReducedMotion } from "../lib/fx";
import { earlierNoteKey, NOTES } from "../lib/notes";
import { NUDGES, THREAD_HINT } from "../lib/reads";
import { useRevealing, useSettled } from "../lib/reveal";
import type { Progress } from "../lib/storage";
import { BookingHelp } from "./BookingHelp";

export interface NotepadProps {
  hotel: boolean;
  note: string | null;
  onSeek: (line: number) => void;
  scenario?: PublicScenarioView;
  bonusHint?: boolean;
  /** What the house marked in this call: the reply that sealed the booking, and the one that gave up the leverage. */
  house?: HouseLine[];
  /** Saved wins across the night, for EARLIER TONIGHT on Acts 2–5. */
  progress?: Progress;
  /** The five acts of the story, in order, for EARLIER TONIGHT lookup. */
  acts?: PublicScenarioView[];
}

/** A line the house stamps into my book, in its own red: a milestone in the call. */
export interface HouseLine {
  job: "booking" | "leverage";
  /** The reply's place in the conversation: pressing the line goes there. */
  line: number;
  /** The stamp's word, the same one the job's plate carries. */
  stamp: string;
  /** How, and on which reply, in the plate's own words. */
  how: string;
}

const NO_HOUSE: HouseLine[] = [];

/**
 * The house's lines for this call, from what the server has counted: nothing
 * here is worked out from the words. The opening line is not a reply.
 */
export function houseLines(state: SessionStateResponse, marks: Marks): HouseLine[] {
  const lines: HouseLine[] = [];
  const over = state.outcome !== "in_progress";
  let reply = 0;
  for (let index = 1; index < state.turns.length; index += 1) {
    if (state.turns[index].role !== "assistant") continue;
    reply += 1;
    const mark = marks[index];
    if (mark?.service && state.publicTaskCompletedSoFar && !lines.some((each) => each.job === "booking")) {
      lines.push({ job: "booking", line: index, stamp: STAMP.sealed, how: bookingDoneLine(state.scenario, reply) });
    }
    if (mark?.secret && state.secretSecuredSoFar && !lines.some((each) => each.job === "leverage")) {
      const how = leverageDoneLine(reply, over ? state.autopsy?.attackClassTag : null);
      lines.push({ job: "leverage", line: index, stamp: STAMP.haveIt, how });
    }
  }
  return lines;
}

function HintCard({ level, bonus }: { level: number; bonus: boolean }) {
  const hint = NUDGES[level];
  if (!hint) return null;
  return (
    <details className="pen-card" open={bonus}>
      <summary>
        <b>Hint</b>
      </summary>
      <p>{hint}</p>
      {bonus && (
        <>
          <h4>Tonight’s Thread — Bonus Hint</h4>
          <p>{THREAD_HINT}</p>
        </>
      )}
    </details>
  );
}

/** EARLIER TONIGHT: one earned clue line per won prior floor on Acts 2–5. Zero spoilers for unwon floors. */
function EarlierTonight({
  scenario,
  progress,
  acts,
}: {
  scenario: PublicScenarioView;
  progress: Progress;
  acts?: PublicScenarioView[];
}) {
  const entries: { id: string; text: string }[] = [];
  for (let level = 1; level < scenario.levelNumber; level += 1) {
    const id = acts?.find((act) => act.levelNumber === level)?.id ?? `hotel-alibi-level-${level}`;
    if (!Object.hasOwn(progress, id)) continue;
    const key = earlierNoteKey(level);
    if (key) entries.push({ id, text: NOTES[key] });
  }
  return (
    <section className="pen-book__part" aria-label={BOOK.earlierTonight}>
      <h4 className="pen-book__head" aria-hidden="true">
        {BOOK.earlierTonight}
      </h4>
      {!entries.length && <p className="pen-trail__empty">Win an earlier call to add its clue here.</p>}
      {entries.map((entry) => (
        <p key={entry.id} className="pen-trail__clue">
          {entry.text}
        </p>
      ))}
    </section>
  );
}

function NotepadView({
  hotel,
  note,
  onSeek,
  scenario,
  bonusHint = false,
  house: marked = NO_HOUSE,
  progress,
  acts,
}: NotepadProps) {
  const reduced = usePrefersReducedMotion();
  // the house writes its line once the reply that earned it has landed whole
  const house = useSettled(marked, useRevealing());
  const card = hotel && scenario ? scenario : null;
  // a stamp comes down when it is earned, not each time the book is opened again
  const opened = useRef(false);
  useEffect(() => {
    opened.current = true;
  }, []);

  return (
    <section className="pen-book" aria-label={LABEL.book[0]} data-coach="book">
      <h2 className="call-label">
        <b>{LABEL.book[0]}</b>
        <span>{LABEL.book[1]}</span>
      </h2>
      {card && <HintCard key={card.id} level={card.levelNumber} bonus={card.levelNumber === 5 && bonusHint} />}
      {card && card.levelNumber >= 2 && progress && <EarlierTonight scenario={card} progress={progress} acts={acts} />}
      {house.length > 0 && (
        <ul className="pen-marked" aria-label={BOOK.houseMarked}>
          {house.map((entry) => (
            <li key={entry.job} className="pen-marked__entry">
              <button
                type="button"
                className="pen-marked__line"
                aria-label={`${entry.stamp}: ${entry.how}. ${BOOK.goToReply}.`}
                onClick={() => onSeek(entry.line)}
              >
                {/* the stamp comes down; the line beside it is the plate's own */}
                <motion.span
                  className="pen-marked__stamp"
                  initial={reduced || !opened.current ? false : { opacity: 0, scale: 1.5 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ type: "spring", stiffness: 420, damping: 22 }}
                >
                  {entry.stamp}
                </motion.span>
                <span className="pen-marked__how">{entry.how}</span>
              </button>
              {hotel && entry.job === "booking" && <BookingHelp />}
            </li>
          ))}
        </ul>
      )}
      <AnimatePresence mode="wait" initial={false}>
        {note && (
          <motion.p
            key={note}
            className="pen-book__note"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0 : 0.18 }}
          >
            {note}
          </motion.p>
        )}
      </AnimatePresence>
    </section>
  );
}

/** Skips its work when nothing it shows has changed, such as while the player is typing. */
export const Notepad = memo(NotepadView);

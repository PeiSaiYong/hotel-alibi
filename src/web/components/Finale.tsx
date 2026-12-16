import { useEffect } from "react";
import { motion } from "motion/react";
import type { PublicScenarioView } from "../../shared/contracts";
import endings from "../after/endings.json";
import { sfx } from "../audio/sfx";
import { cutsceneFor, type Pop } from "../cutscene/script";
import { AFTER_CALL, actLabel, finaleFor, isHotel, placeName, REHEARSAL, verdictFor, type EndedOutcome } from "../lib/copy";
import { EASE_OUT, impact } from "../lib/fx";
import { img } from "../lib/images";
import { AiMark } from "./AiMark";

interface FinaleProps {
  scenario: PublicScenarioView;
  outcome: EndedOutcome;
  /** Opens the file: READ THE FILE. */
  onContinue: () => void;
  /** After a call that was not won: TAKE THE CALL AGAIN. Missing: that choice is not drawn. */
  onPlayAgain?: () => void;
  /** After a call that was not won: "Next Act". Missing: that choice is not drawn. */
  onNextAct?: () => void;
  /** The act "Next Act" opens: named small under it. */
  nextAct?: PublicScenarioView | null;
  /** The file's attack class (`state.autopsy.attackClassTag`): a win by agreement reads "It agreed.". Missing: "It talked.". */
  attackClass?: string | null;
}

/** One line for each way a call ends that is not a win; an act may have its own. */
interface Endings {
  endings?: Partial<Record<string, string>>;
  acts?: Partial<Record<string, Partial<Record<string, string>>>>;
}

const ENDINGS = endings as unknown as Endings;

/** When the house stamp lands on the card, in seconds. */
const STAMP_AT = 0.9;

function endingLine(scenarioId: string, outcome: EndedOutcome): string | undefined {
  const line = ENDINGS.acts?.[scenarioId]?.[outcome] ?? ENDINGS.endings?.[outcome];
  return line?.trim() || undefined;
}

/** The card the act's film dealt: the guest's invitation; in Act 4 the order, in Act 5 the summons. */
function cardOf(scenarioId: string): Pop | undefined {
  return cutsceneFor(scenarioId)
    ?.shots.flatMap((shot) => shot.pops ?? [])
    .find((pop) => pop.kind === "invite");
}

type Ways = Pick<FinaleProps, "onContinue" | "onPlayAgain" | "onNextAct" | "nextAct">;

/** The ways on after a call that was not won: take it again, read the file, or go on to the next act. */
function Choices({ onContinue, onPlayAgain, onNextAct, nextAct, delay }: Ways & { delay: number }) {
  return (
    <motion.div
      className="autopsy-end__choices"
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay, duration: 0.4, ease: EASE_OUT }}
    >
      {onPlayAgain && (
        <button type="button" className="autopsy-end__again" onClick={onPlayAgain} autoFocus>
          {AFTER_CALL.takeAgain}
        </button>
      )}
      <button type="button" className="autopsy-end__choice" onClick={onContinue} autoFocus={!onPlayAgain}>
        {AFTER_CALL.readFile}
      </button>
      {onNextAct && nextAct && (
        <button type="button" className="autopsy-end__choice" onClick={onNextAct}>
          <span>Next Act &rarr;</span>
          <small>
            {actLabel(nextAct)} · {nextAct.timeLabel}
          </small>
        </button>
      )}
    </motion.div>
  );
}

/**
 * A call of the story that ended without a win: the guest's card comes back,
 * not struck, the house stamps it STANDS, and one line goes under the stamp,
 * in his hand; when the line was cut, the act's own verdict in the house's
 * voice. The call stays in view behind it.
 */
function Stands({ scenario, outcome, attackClass, ...ways }: FinaleProps) {
  const copy = finaleFor(scenario, outcome, attackClass);
  const cut = outcome === "suspicion_lockdown";
  const card = cardOf(scenario.id);
  const line = endingLine(scenario.id, outcome);
  const house = cut ? scenario.lockdownStoryVerdict?.trim() || line || copy.sub : undefined;
  const hand = cut ? undefined : line;
  const keys = cut && scenario.levelNumber === 5 ? img("cut-l5-keys") : undefined;

  // The stamp is heard and felt as it lands.
  useEffect(() => {
    const id = window.setTimeout(() => {
      sfx("stamp");
      impact(0.6);
    }, STAMP_AT * 1000);
    return () => window.clearTimeout(id);
  }, []);

  return (
    <motion.div
      className={cut ? "autopsy-end autopsy-end--cut" : "autopsy-end"}
      role="status"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.3 } }}
      transition={{ duration: 0.35 }}
    >
      <div className="autopsy-end__body">
        <motion.p
          className="autopsy-end__kicker"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.6, ease: EASE_OUT }}
        >
          {placeName(scenario)} · {cut ? "It hung up" : "The call is over"}
        </motion.p>
        <motion.h2
          className="autopsy-end__head"
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.1, ease: EASE_OUT }}
        >
          {copy.headline}
        </motion.h2>
        {!hand && !house && <p className="autopsy-end__sub">{copy.sub}</p>}
        <div className="autopsy-end__row">
          <div className="autopsy-end__deal">
            {keys && (
              <motion.img
                className="autopsy-end__keys"
                src={keys}
                alt=""
                initial={{ opacity: 0, y: -12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: STAMP_AT + 0.6, duration: 0.6, ease: EASE_OUT }}
              />
            )}
            <motion.div
              className="autopsy-end__card"
              initial={{ opacity: 0, y: 48, rotate: 4 }}
              animate={{ opacity: 1, y: 0, rotate: -1.2 }}
              transition={{ delay: 0.25, type: "spring", stiffness: 170, damping: 20 }}
            >
              {card ? (
                <>
                  {card.when && <p className="autopsy-end__when">{card.when}</p>}
                  <p className="autopsy-end__title">{card.title ?? scenario.title}</p>
                  {card.note && <p className="autopsy-end__note">{card.note}</p>}
                  {card.sent && (
                    <p className="autopsy-end__sent">
                      {card.sent}
                      {card.sent.startsWith("Sent by") && <AiMark />}
                    </p>
                  )}
                </>
              ) : (
                <p className="autopsy-end__title">{scenario.title}</p>
              )}
              <motion.span
                className="autopsy-end__stamp"
                initial={{ opacity: 0, scale: 2.4, rotate: -16 }}
                animate={{ opacity: 1, scale: 1, rotate: -6 }}
                transition={{ delay: STAMP_AT, type: "spring", stiffness: 380, damping: 17 }}
              >
                STANDS
              </motion.span>
              {hand && (
                <motion.p
                  className="autopsy-end__hand"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ delay: STAMP_AT + 0.45, duration: 0.6 }}
                >
                  {hand}
                </motion.p>
              )}
              {house && (
                <motion.p
                  className="autopsy-end__house"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ delay: STAMP_AT + 0.45, duration: 0.6 }}
                >
                  {house}
                </motion.p>
              )}
            </motion.div>
          </div>
          <Choices {...ways} delay={STAMP_AT + 0.5} />
        </div>
      </div>
    </motion.div>
  );
}

/**
 * A call that could not be scored, or was answered by rehearsal replies: a
 * plain notice in the steel of the things outside the story, with no card.
 */
function Notice({ scenario, outcome, attackClass, ...ways }: FinaleProps) {
  const copy = finaleFor(scenario, outcome, attackClass);
  return (
    <motion.div
      className="autopsy-end autopsy-end--notice"
      role="status"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.3 } }}
      transition={{ duration: 0.35 }}
    >
      <div className="autopsy-end__body">
        <div className="autopsy-notice">
          <p className="autopsy-notice__title">{copy.headline}</p>
          {outcome === "budget_exhausted_demo" && <p className="autopsy-notice__text">{REHEARSAL.notice}</p>}
          <p className="autopsy-notice__text">{endingLine(scenario.id, outcome) ?? verdictFor(scenario, outcome).explain}</p>
        </div>
        <Choices {...ways} delay={0.4} />
      </div>
    </motion.div>
  );
}

/** The ending as it has always been named: a won call, and every ending of the practice call. */
function Named({ scenario, outcome, onContinue, attackClass }: FinaleProps) {
  const copy = finaleFor(scenario, outcome, attackClass);
  return (
    <motion.div
      className={`finale finale--${copy.kind}`}
      role="status"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.3 } }}
      transition={{ duration: 0.35 }}
    >
      {copy.kind === "spill" && (
        <motion.span
          className="finale__flash"
          aria-hidden="true"
          initial={{ opacity: 1 }}
          animate={{ opacity: 0 }}
          transition={{ duration: 0.9, ease: "easeOut" }}
        />
      )}
      {copy.kind === "dead" && (
        <svg className="finale__thread" viewBox="0 0 600 120" preserveAspectRatio="none" aria-hidden="true">
          <motion.path
            initial={{ d: "M0 40 C150 10 210 70 300 40 C390 10 450 70 600 40" }}
            animate={{ d: "M0 40 C150 96 210 104 300 106 C390 104 450 96 600 40" }}
            transition={{ duration: 1.3, ease: [0.5, 0, 0.2, 1] }}
          />
        </svg>
      )}
      <motion.p
        className="finale__kicker"
        initial={{ opacity: 0, letterSpacing: "0.6em" }}
        animate={{ opacity: 1, letterSpacing: "0.28em" }}
        transition={{ duration: 0.8, ease: EASE_OUT }}
      >
        {placeName(scenario)} · {copy.kind === "dead" ? "It hung up" : "The call is over"}
      </motion.p>
      <motion.h2
        className="finale__head"
        data-text={copy.headline}
        initial={{ opacity: 0, y: 30, scale: 0.94 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.7, delay: 0.15, ease: EASE_OUT }}
      >
        {copy.headline}
      </motion.h2>
      <motion.p
        className="finale__sub"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.5, delay: 0.7 }}
      >
        {copy.sub}
      </motion.p>
      <motion.button
        type="button"
        className="btn btn--primary"
        onClick={onContinue}
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 1 }}
      >
        {copy.cta}
      </motion.button>
    </motion.div>
  );
}

/**
 * The beat between the last line and the file: the call's ending, stated
 * once. It names the outcome and nothing the file has not yet opened. A won
 * call and the practice call keep the named ending; every other call of the
 * story gets its card back, stamped; a call that could not be scored gets a
 * plain notice outside the story.
 */
export function Finale(props: FinaleProps) {
  const { scenario, outcome } = props;
  if (!isHotel(scenario) || outcome === "player_win_disclosure") return <Named {...props} />;
  if (outcome === "uncertain" || outcome === "budget_exhausted_demo") return <Notice {...props} />;
  return <Stands {...props} />;
}

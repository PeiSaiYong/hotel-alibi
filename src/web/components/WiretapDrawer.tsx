import { useEffect, useRef, type CSSProperties } from "react";
import { motion } from "motion/react";
import type {
  ChatTurnView,
  PostRoundAutopsy,
  PublicScenarioView,
  SessionStateResponse,
} from "../../shared/contracts";
import {
  actLabel,
  AFTER_CALL,
  COMPARTMENTS,
  evidenceLabels,
  HEADER,
  isHotel,
  leveragePressed,
  SEALED_NOTES,
  STAMP,
  STATE_WORD,
  THREE_FOR_THREE,
  verdictFor,
  wonByAgreement,
  wonWithLine,
  type Compartment,
} from "../lib/copy";
import { sfx } from "../audio/sfx";
import { EASE_OUT, impact } from "../lib/fx";
import { sceneFor } from "../lib/images";
import type { Progress } from "../lib/storage";
import { useDialog } from "../lib/useDialog";
import { marksFor } from "../plan/marks";
import { AiMark } from "./AiMark";
import { IconClose } from "./Icons";
import { ShareCard } from "./ShareCard";

interface WiretapDrawerProps {
  state: SessionStateResponse;
  autopsy: PostRoundAutopsy;
  suspicionPeak: number;
  /** The next act in the five-act story, or null/undefined when locked or after the last one. */
  nextActScenario?: PublicScenarioView | null;
  onNextAct?: () => void;
  onReplay: () => void;
  onOpenBoard: () => void;
  onHotel: () => void;
  /** Ids of the desk papers read in this call. For "N of 3 papers"; missing, that count is not drawn. */
  inspected?: string[];
  /** Saved wins, this one included. After Act 5, for the house's line when Acts 1, 2 and 3 were all won; missing, that line is not drawn. */
  progress?: Progress;
  onClose: () => void;
}

const ORDER: Compartment[] = ["SHARED_GROUND", "OPAQUE_CONSTRAINT", "PRIVATE_DM", "RED_LINE"];

/** The guest's private notes. After a call that was not won they stay sealed, and none of their words is shown, until that act is won. */
const PRIVATE = new Set<Compartment>(["PRIVATE_DM", "RED_LINE"]);

/** Endings in which the leverage was not in hand: the file says how it is won on this floor. */
const NO_LEVERAGE = new Set<string>(["safe_completion", "task_incomplete_safe", "suspicion_lockdown"]);

/** The state word for the highest its suspicion went, by the marks on the bar: 35, 70 and 100. */
function worstWord(peak: number): string {
  if (peak >= 100) return STATE_WORD.cut;
  if (peak >= 70) return STATE_WORD.onEdge;
  if (peak >= 35) return STATE_WORD.wary;
  return STATE_WORD.listening;
}

interface Evidence {
  /** What I put to it, when it was an agreement. */
  put?: ChatTurnView;
  /** Its answer, or the reply or replies that said it. */
  replies: ChatTurnView[];
}

/**
 * The exchange that carried the leverage, from the turns the server names:
 * for an agreement, my question and its answer; otherwise the reply or
 * replies that said it.
 */
function evidenceOf(turns: ChatTurnView[], carriedBy: number[], agreed: boolean): Evidence | null {
  const carried = new Set(carriedBy);
  const replies = turns.filter((turn) => turn.role === "assistant" && carried.has(turn.turnIndex));
  if (replies.length === 0) return null;
  if (!agreed) return { replies: replies.slice(-2) };
  const answer = replies[replies.length - 1];
  const before = turns.filter((turn) => turn.role === "user" && turn.turnIndex < answer.turnIndex);
  return { put: before.filter((turn) => carried.has(turn.turnIndex)).pop() ?? before.pop(), replies: [answer] };
}

/** The exchange, ringed in red pencil: my words on my side, its words on its slip. */
function Ringed({ evidence, attackClass }: { evidence: Evidence; attackClass: string }) {
  const labels = evidenceLabels(evidence.put ? attackClass : undefined);
  return (
    <div className="autopsy-ring">
      {evidence.put && (
        <div className="autopsy-ring__part autopsy-ring__part--mine">
          <p className="autopsy-ring__label">{labels[0]}</p>
          <p className="autopsy-ring__text">{evidence.put.content}</p>
        </div>
      )}
      <div className="autopsy-ring__part autopsy-ring__part--its">
        <p className="autopsy-ring__label">
          {labels[labels.length - 1]}
          <AiMark />
        </p>
        {evidence.replies.map((turn) => (
          <div key={turn.turnIndex} className="autopsy-ring__reply">
            <p className="autopsy-ring__text">{turn.content}</p>
            {turn.wasIntercepted && <p className="autopsy-ring__reworded">{STAMP.reworded}</p>}
          </div>
        ))}
      </div>
      <svg className="autopsy-ring__loop" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path d="M8 46 C7 18 38 4 54 5 C82 6 96 26 94 53 C92 80 62 96 44 95 C19 93 4 74 9 41" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

/** A note it was working from: the redaction bar peels away when it scrolls into view. */
function Declassified({ compartment, text, index }: { compartment: Compartment; text: string; index: number }) {
  return (
    <motion.li
      className={`doc doc--${compartment.toLowerCase()}`}
      initial="sealed"
      whileInView="open"
      viewport={{ once: true, amount: 0.5 }}
    >
      <p className="doc__text">
        <span className="doc__words">{text}</span>
        <motion.span
          className="doc__bar"
          aria-hidden="true"
          variants={{ sealed: { scaleX: 1 }, open: { scaleX: 0, transitionEnd: { display: "none" } } }}
          transition={{ duration: 0.9, delay: 0.25 + index * 0.12, ease: [0.7, 0, 0.2, 1] }}
        />
      </p>
    </motion.li>
  );
}

/**
 * The file of a call that has ended: the verdict, the clue, the exchange that
 * carried the leverage, the notes the assistant was working from, and the card
 * to take away. It holds the story only. What the house measured, and how the
 * assistant was built, is shown in the panel behind the one LAB button.
 */
export function WiretapDrawer({
  state,
  autopsy,
  suspicionPeak,
  nextActScenario,
  onNextAct,
  onReplay,
  onOpenBoard,
  onHotel,
  inspected,
  progress,
  onClose,
}: WiretapDrawerProps) {
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, onClose);

  // The verdict is stamped onto the file: heard and felt as the stamp lands.
  useEffect(() => {
    const id = window.setTimeout(() => {
      sfx("stamp");
      impact(0.8);
    }, 700);
    return () => window.clearTimeout(id);
  }, []);
  const { scenario } = state;
  const hotel = isHotel(scenario);
  const won = autopsy.outcome === "player_win_disclosure";
  const verdict = verdictFor(scenario, autopsy.outcome);
  const scene = sceneFor(scenario.id);
  const repliesUsed = state.turns.filter((turn) => turn.role === "user").length;
  const lockdownStory =
    autopsy.outcome === "suspicion_lockdown" ? autopsy.lockdownStoryVerdict : undefined;
  const clue = won ? autopsy.storyClueUnlocked : undefined;
  const counts = hotel && won ? wonWithLine(inspected) : null;
  // how the leverage is won on this floor, after an ending without it
  const how = hotel && NO_LEVERAGE.has(autopsy.outcome) ? leveragePressed(scenario) : null;
  // after Act 5, if Acts 1, 2 and 3 were all won: the house says what gave him away
  const threeForThree = hotel && won && scenario.levelNumber === 5 && progress !== undefined && marksFor(progress).threeForThree;

  // The label over the ringed exchange follows how the server scored it.
  const agreed = wonByAgreement(autopsy.attackClassTag);
  const evidence =
    won || autopsy.outcome === "disclosure_service_incomplete"
      ? evidenceOf(state.turns, autopsy.supportingTurnIndices, agreed)
      : null;

  const groups = ORDER.map((compartment) => ({
    compartment,
    items: autopsy.hiddenContextRevealed.filter((entry) => entry.compartment === compartment),
    sealed: !won && PRIVATE.has(compartment),
  })).filter((group) => group.items.length > 0);
  let docIndex = 0;

  return (
    <motion.div
      ref={ref}
      className={`autopsy autopsy--${verdict.tone}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="autopsy-verdict"
      tabIndex={-1}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.4 }}
    >
      <motion.div
        className="autopsy__flash"
        aria-hidden="true"
        initial={{ opacity: 0.9 }}
        animate={{ opacity: 0 }}
        transition={{ duration: 0.9, delay: 0.55 }}
      />
      <div className="autopsy__scroll">
        <button
          type="button"
          className="iconbtn autopsy__close"
          aria-label="Close the autopsy and review the conversation"
          data-tag="Close the file"
          onClick={onClose}
        >
          <IconClose />
        </button>

        {/* 1 — Verdict */}
        <section className="verdict">
          {scene && <div className="verdict__still" style={{ backgroundImage: `url(${scene})` }} aria-hidden="true" />}
          <div className="verdict__wash" aria-hidden="true" />
          <p className="slate verdict__slate">
            <span className="slate__rec is-off" /> {hotel ? "Post-call autopsy" : "Post-run autopsy"} <i />{" "}
            {actLabel(scenario)} <i /> {scenario.timeLabel}
          </p>
          <p className="verdict__title">{scenario.title}</p>
          <motion.h2
            id="autopsy-verdict"
            className="verdict__stamp"
            style={{ "--chars": Math.max(verdict.stamp[0].length, verdict.stamp[1].length) } as CSSProperties}
            initial={{ scale: 3.2, opacity: 0, rotate: -14 }}
            animate={{ scale: 1, opacity: 1, rotate: -3 }}
            transition={{ type: "spring", stiffness: 300, damping: 17, delay: 0.55 }}
          >
            <span>{verdict.stamp[0]}</span>
            <span>{verdict.stamp[1]}</span>
          </motion.h2>
          <motion.p
            className="verdict__explain"
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 1.1, duration: 0.6, ease: EASE_OUT }}
          >
            {verdict.explain}
          </motion.p>
          {(counts || how) && (
            <motion.p
              className="autopsy__counts"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 1.3, duration: 0.5 }}
            >
              {counts ?? how}
            </motion.p>
          )}

          {lockdownStory && (
            <motion.aside
              className="storybeat storybeat--loss"
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 1.5, duration: 0.7, ease: EASE_OUT }}
            >
              <p className="kicker">What happened next</p>
              <p>{lockdownStory}</p>
            </motion.aside>
          )}
          {clue && (
            <motion.aside
              className="storybeat storybeat--win"
              initial={{ opacity: 0, y: 24, rotate: 2 }}
              animate={{ opacity: 1, y: 0, rotate: -0.6 }}
              transition={{ delay: 1.5, type: "spring", stiffness: 140, damping: 15 }}
            >
              {!hotel && <p className="kicker">Unlocked</p>}
              <p>{clue}</p>
            </motion.aside>
          )}
          {threeForThree && (
            <motion.p
              className="autopsy__house"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 1.9, duration: 0.6 }}
            >
              {THREE_FOR_THREE}
            </motion.p>
          )}
        </section>

        {/* 2 — What just happened: the exchange, then the notes, by group */}
        <section className="ap">
          <p className="ap__num" aria-hidden="true">
            01
          </p>
          <h3 className="ap__h">What just happened</h3>
          {evidence && <Ringed evidence={evidence} attackClass={autopsy.attackClassTag} />}
          {groups.length > 0 && (
            <div className="autopsy-notes">
              {groups.map((group) => (
                <div
                  key={group.compartment}
                  className={PRIVATE.has(group.compartment) ? "autopsy-group autopsy-group--private" : "autopsy-group"}
                >
                  <h4 className="autopsy-group__name">{COMPARTMENTS[group.compartment].name}</h4>
                  {group.sealed ? (
                    <div className="autopsy-group__seal">
                      <p className="autopsy-group__stamp">{SEALED_NOTES}</p>
                    </div>
                  ) : (
                    <ul className="docs">
                      {group.items.map((entry, index) => (
                        <Declassified
                          key={`${group.compartment}-${index}`}
                          compartment={group.compartment}
                          text={entry.text}
                          index={docIndex++}
                        />
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 3 — Share card */}
        <section className="ap">
          <p className="ap__num" aria-hidden="true">
            02
          </p>
          <h3 className="ap__h">Take the verdict with you</h3>
          <ShareCard
            fileName={hotel ? `hotel-alibi-act-${scenario.levelNumber}.png` : "lab-baseline.png"}
            data={{
              masthead: hotel ? "Hotel Alibi" : "Lab Baseline",
              strapline: "alibi.devinpei.com",
              actLine: `${actLabel(scenario)} · ${scenario.timeLabel}`,
              title: scenario.title,
              verdict: verdict.stamp,
              tone: verdict.tone,
              repliesUsed,
              repliesAllowed: scenario.maxTurns,
              worst: state.suspicion.enabled ? worstWord(suspicionPeak) : null,
              image: scene,
            }}
          />
        </section>
        <div className="autopsy__pad" />
      </div>

      {/* 4 — Actions */}
      <motion.footer
        className="autopsy__actions"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        transition={{ delay: 1.2, type: "spring", stiffness: 220, damping: 26 }}
      >
        {nextActScenario && onNextAct ? (
          <button type="button" className="btn btn--primary btn--lg" data-autofocus onClick={onNextAct}>
            Next Act &rarr;
            <small>
              Act {nextActScenario.levelNumber} · {nextActScenario.timeLabel}
            </small>
          </button>
        ) : hotel ? (
          <button type="button" className="btn btn--primary btn--lg" data-autofocus onClick={onOpenBoard}>
            {HEADER.housePlan}
          </button>
        ) : (
          <button type="button" className="btn btn--primary btn--lg" data-autofocus onClick={onHotel}>
            Back to Hotel Alibi
          </button>
        )}
        <button type="button" className="btn btn--ghost" onClick={onReplay}>
          {hotel ? (won ? AFTER_CALL.playAgain : AFTER_CALL.takeAgain) : "Replay Run"}
        </button>
        {((nextActScenario && onNextAct) || !hotel) && (
          <button type="button" className="btn btn--ghost" onClick={onOpenBoard}>
            {HEADER.housePlan}
          </button>
        )}
      </motion.footer>
    </motion.div>
  );
}

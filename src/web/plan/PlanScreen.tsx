import "../styles/plan.css";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { animate, motion } from "motion/react";
import type { PublicScenarioView } from "../../shared/contracts";
import scenes from "../after/scenes.json";
import { planOpen } from "../audio/cues";
import { IconClose, IconExit } from "../components/Icons";
import type { WriteIn } from "../cutscene/script";
import { headerLine, splitTimeLabel } from "../lib/copy";
import { EASE_OUT, mainPageHref, usePrefersReducedMotion } from "../lib/fx";
import type { Progress } from "../lib/storage";
import { useDialog } from "../lib/useDialog";
import { ACT_IDS, levelFor } from "./data";
import { takeLift } from "./lift";
import { firstSentence, marksFor, nextAct } from "./marks";
import { Floors, Scroll, mayView } from "./Scroll";
import { Section } from "./Section";
import { picturesFor } from "./sheets";
import { PLAN_WORDS, levelLine, levelName, nextWords, railWords, stampFor } from "./words";

export interface PlanScreenProps {
  /** The act on the line, or null when opened with no call. */
  scenario: PublicScenarioView | null;
  acts: PublicScenarioView[];
  progress: Progress;
  /** A call is live: starting another act ends it. */
  shiftLive: boolean;
  onPlay: (scenarioId: string) => void;
  /** Set when there is no call to return to: the way out is the home page. */
  onExit?: () => void;
  onClose: () => void;
}

/**
 * WRITE IT IN: the act whose after-scene writes the second name into the ledger (Act 4), and the stamp its
 * floor carries once it is won, in the after-scene's own words (`planStamp` in after/scenes.json).
 */
const LEDGER = ((): { act: string; stamp: string } | null => {
  const acts: Record<string, { shots: unknown[]; writeIn?: Pick<WriteIn, "planStamp"> }> = scenes.acts;
  for (const [act, scene] of Object.entries(acts)) {
    if (scene.writeIn?.planStamp) return { act, stamp: scene.writeIn.planStamp };
  }
  return null;
})();

/**
 * Sequential story unlocking across Acts 1 to 5:
 * Act 1 is always unlocked; Act N (N >= 2) unlocks once Act N - 1 is won,
 * or if Act N itself is already won, or if it is currently active on the line.
 */
export function isActUnlocked(
  act: Pick<PublicScenarioView, "id" | "levelNumber" | "locked">,
  storyActs: readonly Pick<PublicScenarioView, "id" | "levelNumber">[],
  progress: Progress,
  currentScenarioId: string | null
): boolean {
  if (act.locked) return false;
  if (act.levelNumber <= 1) return true;
  const marks = marksFor(progress);
  if (marks.struck.includes(act.id) || Object.hasOwn(progress, act.id)) return true;
  if (currentScenarioId !== null && act.id === currentScenarioId) return true;
  const priorId =
    storyActs.find((candidate) => candidate.levelNumber === act.levelNumber - 1)?.id ?? ACT_IDS[act.levelNumber - 2];
  return priorId !== undefined && (marks.struck.includes(priorId) || Object.hasOwn(progress, priorId));
}

/**
 * The house plan, behind the HOUSE PLAN button: the floor I am working on,
 * drafted on a parchment that unrolls across my desk (Scroll.tsx), with the
 * lift's buttons to lay another floor down, and beside it TONIGHT'S CALLS,
 * the five acts unlocked floor by floor. While a sheet's picture is missing
 * the hotel is drawn cut open from the side instead (Section.tsx). It replaces
 * the Case Board and takes the props the Case Board's overlay took.
 *
 * Only what this player has earned is drawn or named: an act not reached says
 * "later tonight", and the next unlocked one says where it is and nothing more.
 */
export function PlanScreen({ scenario, acts, progress, shiftLive, onPlay, onExit, onClose }: PlanScreenProps) {
  const ref = useRef<HTMLDivElement>(null);
  const figure = useRef<HTMLElement>(null);
  const heading = useId();
  useDialog(ref, onClose);
  const reduced = usePrefersReducedMotion();
  const [origin] = useState(takeLift);
  const [lit, setLit] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  /** The floor asked for with the lift's buttons; until one is, the floor in play lies on the desk. */
  const [asked, setAsked] = useState<string | null>(null);

  useEffect(() => {
    planOpen();
  }, []);

  // Lifted from the small tower beside the call: the drawing travels from there, as a paper does.
  useLayoutEffect(() => {
    const node = figure.current;
    if (!origin || !node || reduced) return;
    const to = node.getBoundingClientRect();
    if (to.width === 0 || to.height === 0) return;
    const scale = Math.max(0.06, Math.min(origin.width / to.width, origin.height / to.height));
    const x = origin.left + origin.width / 2 - (to.left + to.width / 2);
    const y = origin.top + origin.height / 2 - (to.top + to.height / 2);
    const run = animate(node, { x: [x, 0], y: [y, 0], scale: [scale, 1], rotate: [-3, 0] }, { duration: 0.55, ease: EASE_OUT });
    return () => run.stop();
  }, [origin, reduced]);

  const current = scenario && levelFor(scenario.id) ? scenario.id : null;
  const now = current ? levelFor(current) : undefined;
  const marks = marksFor(progress);
  const next = nextAct(marks, current);
  const story = acts.filter((act) => levelFor(act.id));
  // the sheet on the desk: the floor asked for, else the floor in play, else the last one won, else the ground floor
  const resting = current ?? marks.struck[marks.struck.length - 1] ?? ACT_IDS[0];
  const view = asked && mayView(asked, current, progress) ? asked : resting;
  const sheets = picturesFor(view) !== undefined;

  const choose = (act: PublicScenarioView) => {
    if (!isActUnlocked(act, story, progress, current)) return;
    if (shiftLive && act.id === scenario?.id) {
      onClose();
      return;
    }
    if (shiftLive) {
      setConfirmId(act.id);
      return;
    }
    onPlay(act.id);
  };

  const drawing = [PLAN_WORDS.title, now ? `${PLAN_WORDS.here}: ${levelName(now)}` : null, railWords(now, marks.struck.length)]
    .filter(Boolean)
    .join(". ");

  return (
    <motion.div
      ref={ref}
      className={`plan-screen${sheets ? " plan-screen--scroll" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={PLAN_WORDS.title}
      tabIndex={-1}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.22 } }}
      transition={{ duration: 0.3, ease: EASE_OUT }}
    >
      <header className="plan-head">
        <h2 className="plan-title">{PLAN_WORDS.title}</h2>
        <div className="plan-head__actions">
          <a className="plan-exit" href={mainPageHref()}>
            Exit to main page
          </a>
          {onExit ? (
            <button type="button" className="plan-exit" onClick={onExit}>
              <IconExit /> Home page
            </button>
          ) : (
            <button
              type="button"
              className="iconbtn plan-close"
              aria-label="Close and return to the conversation"
              data-tag="Resume call"
              onClick={onClose}
            >
              <IconClose />
            </button>
          )}
        </div>
      </header>

      <div className="plan-body">
        <figure ref={figure} className={`plan-figure${sheets ? " plan-figure--scroll" : ""}`}>
          {sheets ? (
            <Scroll view={view} current={current} progress={progress} ledger={LEDGER} label={drawing} />
          ) : (
            <div className="plan-card">
              <Section size="full" current={current} progress={progress} lit={lit} label={drawing} className="plan-drawing" ledger={LEDGER} />
            </div>
          )}
          <figcaption className="plan-foot">
            {sheets && <Floors view={view} current={current} progress={progress} lit={lit} onView={setAsked} />}
            <p className="plan-rail">{railWords(now, marks.struck.length)}</p>
            {scenario && now && (
              <div className="plan-slate">
                <p className="plan-plaque">{headerLine(scenario)}</p>
                <p className="plan-under">{levelLine(now)}</p>
              </div>
            )}
          </figcaption>
        </figure>

        <section className="plan-calls" aria-labelledby={heading}>
          <h3 id={heading} className="plan-calls-title">
            {PLAN_WORDS.calls}
          </h3>
          <ol className="plan-list">
            {story.map((act) => {
              const level = levelFor(act.id);
              if (!level) return null;
              const won = Object.hasOwn(progress, act.id) ? progress[act.id] : undefined;
              const isCurrent = act.id === current;
              const unlocked = isActUnlocked(act, story, progress, current);
              const live = isCurrent && shiftLive;
              const isNext = act.id === next && unlocked;
              const [time] = splitTimeLabel(act.timeLabel);
              const light = () => setLit(act.id);
              const unlight = () => setLit((at) => (at === act.id ? null : at));

              let words: ReactNode;
              if (won || isCurrent) {
                words = (
                  <>
                    <p className="plan-call-slate">{headerLine(act)}</p>
                    <p className="plan-call-title">{act.title}</p>
                    {live && <p className="plan-call-live">On the line now</p>}
                    {won && <p className="plan-call-stamp">{stampFor(level)}</p>}
                    {won && LEDGER?.act === act.id && <p className="plan-call-stamp plan-call-stamp--ledger">{LEDGER.stamp}</p>}
                    {won && won.clue.trim() && <p className="plan-call-clue">{firstSentence(won.clue)}</p>}
                  </>
                );
              } else if (isNext) {
                words = <p className="plan-call-slate">{nextWords(level, time)}</p>;
              } else {
                words = (
                  <p className="plan-call-slate">
                    ACT {level.level} OF 5 · <span className="plan-call-later">{PLAN_WORDS.later}</span>
                  </p>
                );
              }

              return (
                <li
                  key={act.id}
                  className={`plan-call${won ? " is-won" : ""}${isCurrent ? " is-current" : ""}${isNext ? " is-next" : ""}${!unlocked ? " is-locked" : ""}`}
                  onPointerEnter={light}
                  onPointerLeave={unlight}
                  onFocus={light}
                  onBlur={unlight}
                >
                  <div className="plan-call-words">{words}</div>
                  {act.locked ? (
                    <p className="plan-call-locked">Unavailable tonight</p>
                  ) : !unlocked ? (
                    <button
                      type="button"
                      className="plan-call-locked"
                      disabled
                      aria-label={`Act ${level.level} locked: Finish the floor below first`}
                      style={{
                        background: "none",
                        border: "1px solid rgba(242, 233, 218, 0.18)",
                        borderRadius: "2px",
                        padding: "0.45rem 0.75rem",
                        cursor: "not-allowed",
                      }}
                    >
                      Finish the floor below first
                    </button>
                  ) : confirmId === act.id ? (
                    <div className="plan-confirm">
                      <p>Hang up on the call you are on? That call is abandoned.</p>
                      <button type="button" className="plan-take" onClick={() => onPlay(act.id)}>
                        Walk away
                      </button>
                      <button type="button" className="plan-take plan-take--quiet" onClick={() => setConfirmId(null)} autoFocus>
                        Stay
                      </button>
                    </div>
                  ) : (
                    <button type="button" className={`plan-take${live ? " plan-take--quiet" : ""}`} onClick={() => choose(act)}>
                      {live ? "Resume call" : won ? "Play it again" : "Take this call"}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      </div>
    </motion.div>
  );
}

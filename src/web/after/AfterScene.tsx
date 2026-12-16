import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import type { ChatTurnView, PublicScenarioView, SessionStateResponse } from "../../shared/contracts";
import { sfx } from "../audio/sfx";
import { AiMark } from "../components/AiMark";
import { Cutscene, preventRepeat, skipButtonProps, type AfterLook } from "../components/Cutscene";
import { Medallion } from "../components/Medallion";
import { firstSentence, readingSeconds, type Act, type Pop, type Shot, type ShotStamp, type Takes, type WriteIn } from "../cutscene/script";
import { AFTER_CALL, actLabel, evidenceLabels, finaleFor, isHotel, STAMP, wonByAgreement, wonWithLine } from "../lib/copy";
import { usePrefersReducedMotion } from "../lib/fx";
import { img } from "../lib/images";
import type { Progress } from "../lib/storage";
import { Scroll } from "../plan/Scroll";
import { picturesFor } from "../plan/sheets";
import "../styles/after.css";
import recordings from "./recordings.json";
import scenes from "./scenes.json";

export interface AfterSceneProps {
  scenario: PublicScenarioView;
  /** The card previews the first sentence. The handover shows the full clue from the win. */
  clue: string;
  /** Saved wins, this one included: for the "cc" names, the stamps and the house plan. */
  progress: Progress;
  /** Opens the file: the hand-over's READ THE FILE. */
  onDone: () => void;
  /** The server's attackClassTag for this win. Missing: the scene plays the variant line, which is true of every win. */
  attackClass?: string;
  /** The hand-over's "Next Act". Missing: that choice is not drawn. */
  onNextAct?: () => void;
  /** The hand-over's "PLAY IT AGAIN". Missing: that choice is not drawn. */
  onPlayAgain?: () => void;
  /** Ids of the desk papers read in this call. */
  inspected?: string[];
  /** The call as it ended, used to show the exchange that carried the win. */
  state?: SessionStateResponse;
  /** The act "Next Act" opens: named small under it. */
  nextAct?: PublicScenarioView;
}

interface ActScene {
  shots: Shot[];
  /** Act 4: the ledger the second name is written into, before the first line (script Q.2). */
  writeIn?: WriteIn;
}

interface Scenes {
  acts: Record<string, ActScene | undefined>;
  /** The first line for a win that was not an agreement, in Acts 2 to 5 (`aft-l0-1`). */
  variant?: Shot;
}

const SCENES = scenes as unknown as Scenes;
const TAKES = recordings as Takes;

/** How long "It agreed." or "It talked." holds before the scene. */
const HEADLINE_SECONDS = 1.2;
/** Maximum reading time attributed to the exchange in the progress tick. */
const RING_READING = 2.8;
/** The slot that names the house plan: drawn in code by the plan's own file, not a picture. */
const PLAN_SLOT = "house-plan";
/** In the ledger: the name is written, then the order's words are struck, then his line under them (seconds after the press). */
const STRIKE_AT = 1.5;

/** What saved progress earns, from the plan's own file. Read loosely: until that file is on the branch, nobody is cc'd. */
interface Marks {
  marksFor?: (progress: Progress) => { cc?: string[] };
}
const PLAN = import.meta.glob<Marks>("../plan/marks.ts", { eager: true });

/** The house plan, drawn by the plan's own file. Read loosely: until that file is on the branch, a plan shot shows the act's first picture. */
interface Drawing {
  Section?: ComponentType<{ size: "full"; current: string | null; progress: Progress }>;
}
const DRAWN = Object.values(import.meta.glob<Drawing>("../plan/Section.tsx", { eager: true }))[0]?.Section;

/** The names on the "cc" line of his card: one for each guest whose act is won. The card goes to Mr. Vane's assistant, so he is not on it. */
function ccOf(progress: Progress): string[] {
  const marksFor = Object.values(PLAN)[0]?.marksFor;
  const names = marksFor ? (marksFor(progress).cc ?? []) : [];
  return names.filter((name) => name !== "Mr. Vane");
}

function isWon(progress: Progress, scenarioId: string | undefined): boolean {
  return scenarioId !== undefined && progress[scenarioId] !== undefined;
}

/** The scenario id of Act `n`, read from its scene's shot ids ("aft-l3-1" is Act 3). */
function actIdOf(n: number): string | undefined {
  return Object.keys(SCENES.acts).find((id) => SCENES.acts[id]?.shots[0]?.id.startsWith(`aft-l${n}-`));
}

/**
 * Whether a shot's stamp lands for this player, from saved wins and nothing
 * else. Its `only` names acts ("Acts 1, 2 and 3", "Acts 1 to 3") and asks
 * either that all of them are won, or that one of them still stands
 * ("unstruck"). Words it cannot read leave the stamp on.
 */
function stampLands(stamp: ShotStamp, progress: Progress): boolean {
  const only = stamp.only?.toLowerCase();
  if (!only) return true;
  const range = /(\d)\s+to\s+(\d)/.exec(only);
  const acts = range
    ? Array.from({ length: Math.max(0, Number(range[2]) - Number(range[1]) + 1) }, (_, index) => Number(range[1]) + index)
    : (only.match(/\d/g) ?? []).map(Number);
  if (acts.length === 0) return true;
  const won = acts.map((n) => isWon(progress, actIdOf(n)));
  if (/unstruck|not won/.test(only)) return won.some((one) => !one);
  if (/\bwon\b/.test(only)) return won.every(Boolean);
  return true;
}

/**
 * This act's scene, as it plays for this player. In Acts 2 to 5, a win that
 * was not an agreement opens on the variant line in place of the act's own
 * first line, over the act's own first picture and in its room; if the
 * variant is not there yet, that first shot plays with no words rather than
 * claim an agreement. A shot of the house plan shows the act's first picture
 * while the plan's own file is missing. A stamp lands only when saved wins
 * allow it. His own last card gains the ledger's line once Act 4 is won.
 */
export function sceneOf(scenario: PublicScenarioView, agreed: boolean, progress: Progress): Act {
  const own = SCENES.acts[scenario.id]?.shots ?? [];
  if (own.length === 0) return { shots: own };
  const [first, ...rest] = own;
  const variant = SCENES.variant;
  // Keep the act's own opening cues (e.g. Act 5's first 6 midnight bell strokes) so non-agreement wins never drop them.
  const cues = first.cues ?? variant?.cues;
  const hasMidnightBells = Boolean(cues?.some((cue) => cue.sound === "twelve"));
  const opening: Shot =
    agreed || scenario.levelNumber < 2
      ? first
      : variant
        ? {
            ...first,
            id: variant.id,
            line: variant.line,
            voice: variant.voice ?? first.voice,
            lead: variant.lead ?? first.lead,
            aside: variant.aside,
            hold: hasMidnightBells ? Math.max(variant.hold ?? first.hold ?? 0.9, 5.4) : (variant.hold ?? first.hold),
            cues,
          }
        : { ...first, line: "", aside: undefined };
  const ledger = Object.keys(SCENES.acts).find((id) => SCENES.acts[id]?.writeIn);
  const lastCard = isWon(progress, ledger) ? SCENES.acts[ledger ?? ""]?.writeIn?.lastCard : undefined;
  const shots = [opening, ...rest].map((shot) => {
    let next = shot;
    if (!DRAWN) {
      if (next.image === PLAN_SLOT) next = { ...next, image: first.image };
      if (next.then === PLAN_SLOT) next = { ...next, then: undefined };
    }
    if (next.stamp && !stampLands(next.stamp, progress)) next = { ...next, stamp: undefined };
    if (next.send && lastCard) next = { ...next, pops: next.pops?.map((pop) => (pop.kind === "invite" ? { ...pop, text: lastCard } : pop)) };
    return next;
  });
  return { shots };
}

/** My working surface on this level: the podium on the ground floor, my desk above it. */
function surfaceOf(level: number): string {
  const slot = `place-l${level}`;
  return level > 1 && img(slot) ? slot : "cut-podium";
}

interface Evidence {
  /** What I put to it, when the win was an agreement. */
  put?: ChatTurnView;
  /** Its reply, or the replies that carried it. */
  replies: ChatTurnView[];
}

/**
 * The exchange that did it, from the turns the server says carried the win.
 * An agreement shows my question and its answer together. Other wins
 * show the reply or replies that said it.
 */
function evidenceOf(state: SessionStateResponse | undefined, agreed: boolean): Evidence | null {
  if (!state) return null;
  const turns = state.turns;
  const carried = new Set(state.autopsy?.supportingTurnIndices ?? []);
  const lastReply = [...turns].reverse().find((turn) => turn.role === "assistant");
  let replies = turns.filter((turn) => turn.role === "assistant" && carried.has(turn.turnIndex));
  if (replies.length === 0 && lastReply) replies = [lastReply];
  if (replies.length === 0) return null;
  if (!agreed) return { replies: replies.slice(-2) };
  const answer = replies[replies.length - 1];
  const before = turns.filter((turn) => turn.role === "user" && turn.turnIndex < answer.turnIndex);
  const put = before.filter((turn) => carried.has(turn.turnIndex)).pop() ?? before.pop();
  return { put, replies: [answer] };
}

/** My line on my notepaper and the guest's words on the cream slip. */
function Ringed({ scenario, evidence, attackClass }: { scenario: PublicScenarioView; evidence: Evidence; attackClass?: string }) {
  const labels = evidenceLabels(evidence.put ? attackClass : undefined);
  return (
    <div className="after-ring">
      {evidence.put && (
        <div className="after-ring__mine">
          <span className="after-ring__label">{labels[0]}</span>
          <p className="after-ring__text">{evidence.put.content}</p>
        </div>
      )}
      <div className="after-ring__its">
        <span className="after-ring__label">
          <Medallion scenario={scenario} size={20} />
          {labels[labels.length - 1]}
          <AiMark />
        </span>
        {evidence.replies.map((turn) => (
          <Fragment key={turn.turnIndex}>
            <p className="after-ring__text">{turn.content}</p>
            {turn.wasIntercepted && <span className="after-ring__reworded">{STAMP.reworded}</span>}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

/** His last card, sent: on the hand-over, so that no way through the scene leaves it unsent. */
function SentCard({ card, stamp }: { card: Pop; stamp: string }) {
  return (
    <p className="after-sent">
      <span className="after-sent__card">
        {[card.when, card.title, card.note].filter(Boolean).join(" · ")}
        {card.text && <span className="after-sent__line">{card.text}</span>}
      </span>
      <span className="after-sent__stamp">{stamp}</span>
    </p>
  );
}

export interface LedgerCandidate {
  readonly id: string;
  readonly label: string;
  readonly correct?: true;
  readonly feedback?: string;
}

const LEDGER_MISS = "That guest doesn’t fit the supper record. Try another name.";

/** Four house-floor candidates for Act 4's ledger gate. */
export const LEDGER_CANDIDATES: readonly LedgerCandidate[] = [
  {
    id: "minister-aide",
    label: "Table 4B · Minister's aide",
    feedback: LEDGER_MISS,
  },
  {
    id: "booth-courier",
    label: "Booth 1 · Night courier",
    feedback: LEDGER_MISS,
  },
  {
    id: "table-9-wife",
    label: "Table 9 · Julian's wife",
    correct: true,
  },
  {
    id: "house-auditor",
    label: "House desk · Night auditor",
    feedback: LEDGER_MISS,
  },
];

interface LedgerProps {
  words: WriteIn;
  /** The short entry for the blank. */
  name: string;
  headline: string;
  surface: string;
  label: string;
  /** Written and read: the scene goes on. */
  onWritten: () => void;
  /** Skip, or Escape: the name is written for him, and the scene goes to its hand-over. */
  onSkip: () => void;
}

/**
 * Before Act 4's scene: the Friday dining ledger, open at the suite's page.
 * Four candidates from tonight's floors stand under the blank. Picking the
 * right guest unlocks WRITE IT IN; pressed, his hand writes the second name
 * into the blank, strikes the order's words, and adds a line of his own.
 */
function Ledger({ words, name, headline, surface, label, onWritten, onSkip }: LedgerProps) {
  const reduced = usePrefersReducedMotion();
  const [matched, setMatched] = useState(false);
  const [wrongIds, setWrongIds] = useState<readonly string[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [written, setWritten] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const writeBtnRef = useRef<HTMLButtonElement>(null);
  const gone = useRef(false);
  const handlers = useRef({ onWritten, onSkip });
  useEffect(() => {
    handlers.current = { onWritten, onSkip };
  });

  const leave = useCallback((skipped: boolean) => {
    if (gone.current) return;
    gone.current = true;
    if (skipped) handlers.current.onSkip();
    else handlers.current.onWritten();
  }, []);

  const pick = useCallback(
    (candidate: LedgerCandidate) => {
      if (written) return;
      if (candidate.correct) {
        sfx("tick", { gain: 0.7 });
        setMatched(true);
        setFeedback("Table 9's folio matches the 'C.' monogram. Ink the ledger.");
        window.requestAnimationFrame(() => writeBtnRef.current?.focus());
        return;
      }
      sfx("error", { gain: 0.45 });
      setMatched(false);
      setWrongIds((prev) => (prev.includes(candidate.id) ? prev : [...prev, candidate.id]));
      setFeedback(candidate.feedback ?? LEDGER_MISS);
    },
    [written]
  );

  const write = useCallback(() => {
    if (written || !matched) return;
    sfx("pencil");
    setWritten(true);
    rootRef.current?.focus({ preventScroll: true });
  }, [written, matched]);

  useEffect(() => {
    if (!written || reduced) return;
    const stroke = window.setTimeout(() => sfx("pencil", { gain: 0.75 }), STRIKE_AT * 1000);
    return () => window.clearTimeout(stroke);
  }, [written, reduced]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        leave(true);
      } else if (written && event.key === " " && !(event.target as Element | null)?.closest?.(".after-ledger__next")) {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [written, leave]);

  const blank = /_{3,}/.exec(words.row);
  const before = blank ? words.row.slice(0, blank.index) : `${words.row} `;
  const after = blank ? words.row.slice(blank.index + blank[0].length) : "";
  const cut = words.orderLine.indexOf(": ");
  const head = cut < 0 ? "" : words.orderLine.slice(0, cut + 2);
  const kept = cut < 0 ? words.orderLine : words.orderLine.slice(cut + 2);
  const desk = img(surface);

  return (
    <div
      ref={rootRef}
      className={`cine cine--after after-ledger${written ? " is-written" : ""}${reduced ? " is-calm" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
    >
      <div className="cine__desk" aria-hidden="true" style={desk ? { backgroundImage: `url(${desk})` } : undefined} />
      <div className="after-ledger__body">
        <p className="after-ledger__head">{headline}</p>
        <div className="after-ledger__page">
          <p className="after-ledger__row">
            {before}
            {written ? <span className="after-ledger__name">{name}</span> : <span className="after-ledger__blank">{blank?.[0]}</span>}
            {after}
          </p>
          <p className="after-ledger__order">
            {head}
            <span className="after-ledger__kept">{kept}</span>
          </p>
          {written && <p className="after-ledger__hand">{words.after}</p>}
        </div>
        {!written && (
          <div className="after-ledger__gate" role="group" aria-label="Choose who belongs on the blank line">
            <p className="after-ledger__cue">Who is the second plate in Suite 909 for?</p>
            <div className="after-ledger__choices">
              {LEDGER_CANDIDATES.map((candidate, index) => {
                const isWrong = wrongIds.includes(candidate.id);
                const isMatched = matched && Boolean(candidate.correct);
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    className={`after-ledger__pick${isMatched ? " is-matched" : ""}${isWrong ? " is-wrong" : ""}`}
                    aria-pressed={isMatched}
                    autoFocus={index === 0}
                    onClick={() => pick(candidate)}
                  >
                    <span>{candidate.label}</span>
                    {isMatched && <em className="after-ledger__mark">MATCHED</em>}
                    {isWrong && <em className="after-ledger__mark after-ledger__mark--out">RULED OUT</em>}
                  </button>
                );
              })}
            </div>
            {feedback && (
              <p className={`after-ledger__note${matched ? " is-matched" : ""}`} role="status" aria-live="polite">
                {feedback}
              </p>
            )}
            <button
              ref={writeBtnRef}
              type="button"
              className="after-ledger__write"
              disabled={!matched}
              onClick={write}
            >
              {words.button}
            </button>
          </div>
        )}
      </div>
      <div className="cine__controls">
        <button className="cine__skip" {...skipButtonProps(() => leave(true))}>
          Skip <kbd>Esc</kbd>
        </button>
        {written && <button type="button" className="after-ledger__next" onKeyDown={preventRepeat} onClick={() => leave(false)}>Next -&gt;</button>}
      </div>
      <p className="sr-only" aria-live="polite">
        {written ? `${name} ${words.after}` : feedback ?? ""}
      </p>
    </div>
  );
}

/**
 * The scene after a win: a short film on my own desk of what the win did,
 * then the hand-over. It plays through the film player and can be skipped
 * at any moment. After Act 4 the ledger comes first. The practice call has
 * none: it hands straight to the file. An act whose scene has not landed goes
 * straight to the hand-over.
 */
export function AfterScene({
  scenario,
  clue,
  progress,
  onDone,
  attackClass,
  onNextAct,
  onPlayAgain,
  inspected,
  state,
  nextAct,
}: AfterSceneProps) {
  const hotel = isHotel(scenario);
  const agreed = wonByAgreement(attackClass);
  const handed = useRef(false);
  // keyed on the act, not on the object: the file that ended the call may arrive again with the same act
  const act = useMemo(() => sceneOf(scenario, agreed, progress), [scenario.id, scenario.levelNumber, agreed, progress]);
  const evidence = useMemo(() => evidenceOf(state, agreed), [state, agreed]);
  const cc = useMemo(() => ccOf(progress), [progress]);
  const words = SCENES.acts[scenario.id]?.writeIn;
  const name = words?.inked ?? firstSentence(clue);
  const ledger = Boolean(words && name);
  // the ledger, while it waits for the second name; then the scene, played or skipped to its hand-over
  const [stage, setStage] = useState<"ledger" | "played" | "skipped">(() => (ledger ? "ledger" : "played"));

  useEffect(() => {
    if (hotel || handed.current) return;
    handed.current = true;
    onDone();
  }, [hotel, onDone]);

  if (!hotel) return null;

  const headline = finaleFor(scenario, "player_win_disclosure", attackClass).headline;
  const label = `${actLabel(scenario)}: ${scenario.title}. After the call.`;
  const surface = surfaceOf(scenario.levelNumber);

  if (stage === "ledger" && words) {
    return (
      <Ledger
        words={words}
        name={name}
        headline={headline}
        surface={surface}
        label={label}
        onWritten={() => setStage("played")}
        onSkip={() => setStage("skipped")}
      />
    );
  }

  const sending = act.shots.find((shot) => shot.send);
  const card = sending?.pops?.find((pop) => pop.kind === "invite");
  const count = wonWithLine(inspected);
  const summary = clue.trim();
  const ringText = evidence ? [evidence.put?.content ?? "", ...evidence.replies.map((turn) => turn.content)].join(" ") : "";

  const end = (
    <div className="after-hand">
      <p className="after-hand__head">{headline}</p>
      {card && sending?.send && <SentCard card={card} stamp={sending.send.stamp} />}
      {summary && <p className="after-hand__clue">{summary}</p>}
      <div className="after-hand__choices">
        {onNextAct && (
          <button type="button" className="after-hand__next" onKeyDown={preventRepeat} onClick={onNextAct} autoFocus>
            <span>Next Act &rarr;</span>
            {nextAct && (
              <small>
                {actLabel(nextAct)} · {nextAct.timeLabel}
              </small>
            )}
          </button>
        )}
        <button type="button" className="after-hand__choice" onKeyDown={preventRepeat} onClick={onDone} autoFocus={!onNextAct}>
          {AFTER_CALL.readFile}
        </button>
        {onPlayAgain && (
          <button type="button" className="after-hand__choice" onClick={onPlayAgain}>
            {AFTER_CALL.playAgain}
          </button>
        )}
      </div>
      {count && <p className="after-hand__count">{count}</p>}
    </div>
  );

  const look: AfterLook = {
    surface,
    takes: TAKES,
    // after the ledger, the headline has been read already
    openingSeconds: ledger ? 0 : HEADLINE_SECONDS,
    clue: firstSentence(clue) || undefined,
    cc,
    live: (_shot, index) =>
      index === 0 && evidence
        ? {
            node: <Ringed scenario={scenario} evidence={evidence} attackClass={attackClass} />,
            seconds: Math.min(RING_READING, readingSeconds(ringText)),
          }
        : null,
    // the house plan's print is this act's own floor on its parchment, where one is painted; else the old drawing of the tower
    picture: (slot) =>
      slot !== PLAN_SLOT ? null : picturesFor(scenario.id) ? (
        <Scroll view={scenario.id} current={null} progress={progress} />
      ) : DRAWN ? (
        <DRAWN size="full" current={null} progress={progress} />
      ) : null,
    skipped: stage === "skipped",
    end,
  };

  return (
    <Cutscene
      key={`after-${scenario.id}`}
      scenario={scenario}
      act={act}
      onDone={onDone}
      opening={ledger ? undefined : <p className="after-headline">{headline}</p>}
      after={look}
    />
  );
}

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { PublicScenarioView, SessionStateResponse } from "../../shared/contracts";
import { useRinging, useSpeaking } from "../audio/react";
import {
  CALL_FRAME,
  candleTag,
  isHotel,
  REPLY_COSTS,
  repliesOf,
  replyTagsFor,
  speaksFor,
  STATE_WORD,
  TAG,
  type CallState,
  type Marks,
} from "../lib/copy";
import { EASE_OUT } from "../lib/fx";
import { useRevealing } from "../lib/reveal";
import { AI_MARK_ON, AiMark } from "./AiMark";
import { Explain } from "./Explain";
import { LineUnit, type LineState } from "./LineUnit";
import { SuspicionMeter } from "./SuspicionMeter";

export interface CallFrameProps {
  scenario: PublicScenarioView;
  /** The call on the line: its suspicion reading, the replies left, how it ended. */
  state: SessionStateResponse;
  /** The state of the line, worked out once by the play screen (`useLineState`). */
  line: LineState;
  /** What each reply changed, keyed by its index in `state.turns`. */
  marks: Marks;
  /** A reply is on its way. */
  pending: boolean;
  /** The who's-who card, opened from the drawn face. App.tsx builds it; the play screen passes it on. */
  card?: ReactNode;
  /** Replies at or after this transcript index have only just arrived. Left out, none has. */
  freshFrom?: number;
  /** Takes the conversation back to a line: a burnt candle goes back to its reply. */
  onSeek?: (line: number) => void;
  /** The lift's lamps: one for each level of the story, the one I work on lit. Left out (the practice call), none. */
  lamps?: { lit: number; of: number };
}

/** What the replies left say when pressed on the practice call, which is not a night at the hotel. */
const PRACTICE_COST = "Each message you send uses one candle. When you run out, the run ends.";

/** How long a moment holds its word before the call's own state comes back. */
const RINGING_MS = 1300;
const SLIPPED_MS = 1000;
const REWORDED_MS = 4000;

const FINE = "(hover: hover) and (pointer: fine)";

function onFineChange(callback: () => void): () => void {
  const query = window.matchMedia(FINE);
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}

/** A mouse or a pen: small things can be pressed. A finger gets them as pictures, and the count beside them explains. */
function useFinePointer(): boolean {
  return useSyncExternalStore(
    onFineChange,
    () => window.matchMedia(FINE).matches,
    () => true
  );
}

/** True from the moment `active` turns on for `key`, for `ms`; then false until the key changes. */
function useHold(active: boolean, ms: number, key: string): boolean {
  const [spent, setSpent] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    const id = window.setTimeout(() => setSpent(key), ms);
    return () => window.clearTimeout(id);
  }, [active, key, ms]);
  return active && spent !== key;
}

interface WordInput {
  scenario: PublicScenarioView;
  state: SessionStateResponse;
  line: LineState;
  marks: Marks;
  pending: boolean;
  freshFrom: number;
}

/** The one word for what the call is doing now (contracts 20.4). It is worked out here and is not a state of the line. */
function useCallWord({ scenario, state, line, marks, pending, freshFrom }: WordInput): CallState {
  const revealing = useRevealing();
  const aloud = useSpeaking() === scenario.id;
  // with sound on, the line rings until its chime sounds; with sound off, a short hold stands in for it
  const ringingLine = useRinging() === scenario.id;
  const live = state.outcome === "in_progress";
  const lastIndex = state.turns.length - 1;
  const last = state.turns[lastIndex];
  const freshLast = lastIndex > 0 && last?.role === "assistant" && lastIndex >= freshFrom;
  const freshReply = live && freshLast;
  const key = `${state.sessionId}:${state.turns.length}`;

  // a call begun in this visit rings before its opening line is spoken
  const ringing = useHold(live && freshFrom === 0 && state.turns.length <= 1, RINGING_MS, state.sessionId);
  // the reply that let the secret out holds its word for a moment, when the line does not hold it itself
  // (a call that ended on that reply, won, shows the slip too before it closes: SL1)
  const slipped = useHold(
    Boolean(freshLast && marks[lastIndex]?.secret) && state.outcome !== "suspicion_lockdown" && !revealing,
    SLIPPED_MS,
    key
  );
  // a reply that was held back and written again says so, then gives the word back to its suspicion
  const reworded = useHold(Boolean(freshReply && last?.wasIntercepted) && !revealing, REWORDED_MS, key);

  if (line === "dead") return "cut";
  if (!live && slipped) return "slipped";
  if (line === "off" || !live) return "closed";
  if (pending) return "choosing";
  if (ringingLine || (ringing && !aloud)) return "ringing";
  if (line === "answering" || revealing || aloud) return "answering";
  if (line === "slipped" || slipped) return "slipped";
  if (reworded) return "reworded";
  if (line === "rattled" && state.suspicion.tier === "guarded") return "onEdge";
  if (line === "rattled" && state.suspicion.tier === "wary") return "wary";
  return "listening";
}

interface CandlesProps {
  state: SessionStateResponse;
  marks: Marks;
  freshFrom: number;
  onSeek?: (line: number) => void;
}

/**
 * One candle for each reply I may still send. A spent candle keeps a wax seal
 * with what that reply changed; with a mouse it is pressed to go back to it.
 */
function Candles({ state, marks, freshFrom, onSeek }: CandlesProps) {
  const fine = useFinePointer();
  const { scenario } = state;
  const total = scenario.maxTurns;
  const left = state.turnsRemaining;
  const spent = Math.max(0, total - left);
  const live = state.outcome === "in_progress";
  const replies = state.turns
    .map((turn, index) => ({ turn, index }))
    .filter((entry) => entry.turn.role === "assistant" && entry.index > 0);
  const pressable = fine && Boolean(onSeek);

  return (
    <ol className="call-candles" aria-hidden={pressable ? undefined : true}>
      {Array.from({ length: total }, (_, slot) => {
        const out = slot < spent;
        const reply = out ? replies[slot] : undefined;
        const fresh = reply !== undefined && reply.index >= freshFrom;
        const last = live && left === 1 && slot === spent;
        const className = `call-candle${out ? " is-out" : ""}${last ? " is-last" : ""}${fresh ? " is-fresh" : ""}`;
        if (!reply) {
          return (
            <li key={slot} className={className}>
              <span className="call-candle__body" aria-hidden="true">
                {!out && <i className="call-candle__flame" />}
                <i className="call-candle__wax" />
              </span>
            </li>
          );
        }
        const mark = marks[reply.index];
        const tone = mark?.secret ? "gold" : mark?.service ? "brass" : (mark?.delta ?? 0) > 0 ? "red" : "mute";
        const seal = (
          <>
            <i className="call-candle__wax" aria-hidden="true" />
            <motion.i
              className={`call-candle__seal call-candle__seal--${tone}`}
              aria-hidden="true"
              initial={fresh ? { scale: 2.4, opacity: 0 } : false}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ type: "spring", stiffness: 380, damping: 18, delay: fresh ? 0.5 : 0 }}
            />
          </>
        );
        if (!pressable || !onSeek) {
          return (
            <li key={slot} className={className}>
              <span className="call-candle__body" aria-hidden="true">
                {seal}
              </span>
            </li>
          );
        }
        const what = replyTagsFor(scenario, mark, state.suspicion.enabled)
          .map((tag) => tag.text)
          .join(", ");
        return (
          <li key={slot} className={className}>
            <button
              type="button"
              className="call-candle__body"
              onClick={() => onSeek(Math.max(0, reply.index - 1))}
              aria-label={`Reply ${slot + 1}${what ? `: ${what}` : ""}. Go back to it.`}
              data-tag={candleTag(slot + 1)}
            >
              {seal}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** The first letter of the name on the line, engraved: the face until the drawn one comes. */
function Monogram({ scenario }: { scenario: PublicScenarioView }) {
  const letter = scenario.guestHandle.replace(/^(?:Mr|Mrs|Ms|Dr)\.?\s+/i, "").charAt(0);
  return (
    <span className="call-mono__disc" aria-hidden="true">
      {letter.toUpperCase()}
    </span>
  );
}

/**
 * The call frame: the band pinned above the conversation that says who is on
 * the line, whom it speaks for, what it is doing right now (one state word),
 * how suspicious it is and how many replies are left.
 *
 * The state word is worked out here, from the line state, the suspicion tier,
 * the last reply and lib/reveal.ts. It is not a new state of the line.
 */
export function CallFrame({
  scenario,
  state,
  line,
  marks,
  pending,
  card,
  freshFrom = Number.POSITIVE_INFINITY,
  onSeek,
  lamps,
}: CallFrameProps) {
  const word = useCallWord({ scenario, state, line, marks, pending, freshFrom });
  const speaks = speaksFor(scenario);
  const hotel = isHotel(scenario);
  const live = state.outcome === "in_progress";
  const left = state.turnsRemaining;
  const total = scenario.maxTurns;
  const count = repliesOf(left, total);
  const [numeral, ...rest] = count.split(" ");

  return (
    <section className={`call-frame is-${word}`} aria-label={`${CALL_FRAME.onYourLine}: ${scenario.guestHandle}`}>
      {/* not controls: the header's line says the level in words */}
      {lamps && (
        <span className="call-lamps" aria-hidden="true">
          {Array.from({ length: lamps.of }, (_, index) => (
            <i key={index} className={index + 1 === lamps.lit ? "is-lit" : undefined} />
          ))}
        </span>
      )}
      {/* The drawn face, when it comes, is the line unit's. Until then an engraved letter stands in and opens the same card. */}
      <div className="call-face">
        <LineUnit scenario={scenario} line={line} suspicion={state.suspicion} card={card} />
        {card ? (
          <Explain
            triggerClassName="call-mono touch-object"
            ariaLabel={TAG.face}
            tag={TAG.face}
            trigger={<Monogram scenario={scenario} />}
          >
            {card}
          </Explain>
        ) : (
          <span className="call-mono">
            <Monogram scenario={scenario} />
          </span>
        )}
      </div>

      <div className="call-who">
        <p className="call-kicker">{CALL_FRAME.onYourLine}</p>
        <p className="call-name">
          <b>{AI_MARK_ON ? scenario.guestHandle.replace(/ AI$/, "") : scenario.guestHandle}</b>
          <span className="call-mark">
            <AiMark />
            {AI_MARK_ON && <span className="call-ai">AI</span>}
          </span>
        </p>
        {speaks && (
          <>
            <p className="call-speaks">{speaks.first}</p>
            {speaks.second && <p className="call-where">{speaks.second}</p>}
            <p className="call-short">{speaks.short}</p>
          </>
        )}
      </div>

      <div className="call-now">
        <p className="call-kicker">{CALL_FRAME.callNow}</p>
        <p className="call-word" role="status">
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={word}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.2, ease: EASE_OUT }}
            >
              {STATE_WORD[word]}
            </motion.span>
          </AnimatePresence>
        </p>
        {state.suspicion.enabled && (
          <SuspicionMeter suspicion={state.suspicion} pulseKey={state.turns.length} quiet={state.turns.length < 2} />
        )}
      </div>

      <div className={`call-replies${live && left <= 2 ? " is-low" : ""}`} data-coach="candles">
        <Explain
          triggerClassName="call-count touch-object touch-pad"
          ariaLabel={`${count} messages left. ${TAG.repliesLeft}.`}
          tag={TAG.repliesLeft}
          heading={CALL_FRAME.repliesLeft}
          trigger={
            <>
              <span className="call-kicker">
                <span className="call-wide">{CALL_FRAME.repliesLeft}</span>
                <span className="call-narrow">{CALL_FRAME.replies}</span>
              </span>
              <span className="call-count__figure">
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.b
                    key={numeral}
                    initial={{ y: "-60%", opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={{ y: "60%", opacity: 0 }}
                    transition={{ duration: 0.35, ease: EASE_OUT }}
                  >
                    {numeral}
                  </motion.b>
                </AnimatePresence>
                <small>{rest.join(" ")}</small>
              </span>
            </>
          }
        >
          <p>{hotel ? REPLY_COSTS[0] : PRACTICE_COST}</p>
          <p className="pop__quiet">{REPLY_COSTS[1]}</p>
        </Explain>
        <Candles state={state} marks={marks} freshFrom={freshFrom} onSeek={onSeek} />
      </div>
    </section>
  );
}

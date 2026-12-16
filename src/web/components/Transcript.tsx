import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { ChatTurnView, SessionStateResponse } from "../../shared/contracts";
import {
  clockAt,
  isHotel,
  playerLabel,
  replyTagsFor,
  REPLY_BOX,
  STAMP,
  STATE_WORD,
  waitingLines,
  type Marks,
  type TurnMark,
} from "../lib/copy";
import { useSpeaking } from "../audio/react";
import { useSound } from "../audio/useSound";
import { hasOpeningVoice, hush, speakOpening } from "../audio/voice";
import { EASE_OUT, usePrefersReducedMotion } from "../lib/fx";
import { loadPrefs } from "../lib/prefs";
import {
  awaitOpeningVoice,
  beginReveal,
  revealTimeline,
  showRest,
  splitSentences,
  useRevealing,
  useSpokenSentence,
  type RevealOptions,
  type RevealTimeline,
} from "../lib/reveal";
import { AI_MARK_ON, AiMark } from "./AiMark";
import { BookingHelp } from "./BookingHelp";
import { IconSound } from "./Icons";
import { Medallion } from "./Medallion";

export interface TranscriptHandle {
  pinIfFollowing: () => void;
}

interface TranscriptProps {
  ref?: Ref<TranscriptHandle>;
  state: SessionStateResponse;
  /** What each reply changed, as the API reported it at the time. */
  marks: Marks;
  /** The player's message while the reply is still on its way. */
  pendingText: string | null;
  pending: boolean;
  /** Turns at or after this array index arrived live and animate in. */
  freshFrom: number;
}

/* ---------- words as it speaks ---------- */

/**
 * Where a reply's words are: waiting in their places on a paper already laid
 * out whole ("hold"), arriving one by one ("speak"), or all landed ("done").
 */
interface Reveal {
  phase: "hold" | "speak" | "done";
  timeline: RevealTimeline | null;
  /** How far into the timeline the words already were when they began to arrive, in ms. */
  offset: number;
}

const SHOWN: Reveal = { phase: "done", timeline: null, offset: 0 };

/** The player's setting "Replies: at once", or "reduce motion": the whole reply at once. Read as each reply arrives. */
function atOnceNow(): boolean {
  if (loadPrefs().replies === "atOnce") return true;
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * A reply that has just arrived is spoken onto its paper (art 16). The opening
 * line, with its voice on, waits for the recording (1.5 s at most) and keeps
 * time with it; every other reply keeps the plain pace. One tap on the paper,
 * Enter or Esc shows the rest.
 */
function useReplyReveal(text: string, fresh: boolean, reworded: boolean, openingOf: string | null): Reveal {
  const [reveal, setReveal] = useState<Reveal>(() =>
    fresh && !atOnceNow() ? { phase: "hold", timeline: null, offset: 0 } : SHOWN
  );
  const arrives = useRef(reveal.phase !== "done");

  useEffect(() => {
    if (!arrives.current) return;
    let live = true;
    let timer: number | undefined;
    let stopWaiting = () => {};
    const stop = () => {
      live = false;
      window.clearTimeout(timer);
      stopWaiting();
      window.removeEventListener("keydown", onKey);
    };
    const finish = () => {
      if (!live) return;
      stop();
      setReveal(SHOWN);
      end();
    };
    // Enter or Esc shows the rest. Letter keys do not: I may be typing my next line.
    const onKey = (event: KeyboardEvent) => {
      if ((event.key === "Enter" || event.key === "Escape") && !event.isComposing && !event.defaultPrevented) finish();
    };
    const end = beginReveal(finish);
    window.addEventListener("keydown", onKey);

    const speak = (options: RevealOptions, offset: number) => {
      if (!live) return;
      const timeline = revealTimeline(text, options);
      setReveal({ phase: "speak", timeline, offset });
      timer = window.setTimeout(finish, Math.max(0, timeline.total - offset));
    };
    if (openingOf) {
      stopWaiting = awaitOpeningVoice(openingOf, (timing) =>
        speak({ recordingSeconds: timing.recordingSeconds }, timing.offset)
      );
    } else {
      speak({ reworded }, 0);
    }
    return () => {
      if (!live) return;
      stop();
      end();
    };
    // Once, as the reply arrives: a turn's words never change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return fresh ? reveal : SHOWN;
}

/** Timed spans exist only while this reply is appearing. */
function Words({ sentence, times, offset }: { sentence: string; times: number[]; offset: number }) {
  let word = 0;
  return (
    <>
      {sentence.split(/(\s+)/).map((part, i) => {
        if (part === "") return null;
        if (/^\s+$/.test(part)) return part;
        const at = times[word++];
        return (
          <span key={i} className="pen-word" style={{ animationDelay: `${at - offset}ms` }}>
            {part}
          </span>
        );
      })}
    </>
  );
}

function Waiting({ lines }: { lines: string[] }) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setIndex((i) => (i + 1) % lines.length), 2600);
    return () => window.clearInterval(id);
  }, [lines.length]);
  return (
    <span className="waiting">
      <span className="waiting__dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={index}
          className="waiting__line"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.3 }}
        >
          {lines[index]}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/**
 * The opening message can be heard again. It is the one line with a recording:
 * every later reply is written live and is not voiced.
 */
function HearIt({ state }: { state: SessionStateResponse }) {
  const { scenario } = state;
  const sound = useSound();
  const speaking = useSpeaking() === scenario.id;
  if (!sound.on || sound.voice === 0 || !hasOpeningVoice(scenario)) return null;
  return (
    <button
      type="button"
      className={`hear touch-reach${speaking ? " is-speaking" : ""}`}
      data-sfx="none"
      data-tag={speaking ? "Stop the opening line" : "Hear the opening line"}
      aria-pressed={speaking}
      onClick={() => (speaking ? hush() : void speakOpening(scenario, isHotel(scenario)))}
    >
      <IconSound />
      {speaking ? "Stop" : "Hear it"}
    </button>
  );
}

/**
 * Whose words these are: the assistant by its drawn medallion, its one name and
 * the "AI" mark. A name whose own last word is "AI" lends that word to the
 * mark, so the mark is never doubled.
 */
function TheirName({ state }: { state: SessionStateResponse }) {
  const handle = state.scenario.guestHandle;
  const own = AI_MARK_ON ? /^(.*\S)\s+AI$/.exec(handle) : null;
  return (
    <span className="pen-who">
      <Medallion scenario={state.scenario} />
      <span className="msg__who">{own ? own[1] : handle}</span>
      <AiMark />
    </span>
  );
}

/** The house's own notice when the line is cut. The house does not speak on the line: it is no reply. */
function CutNotice({ turn, line, fresh }: { turn: ChatTurnView; line: number; fresh: boolean }) {
  return (
    <motion.li
      id={`line-${line}`}
      className="pen-cut"
      initial={fresh ? { opacity: 0 } : false}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.3 }}
    >
      <p className="pen-cut__line">
        <b>{STATE_WORD.cut}</b>
        <span aria-hidden="true"> · </span>
        <span>{turn.content}</span>
      </p>
    </motion.li>
  );
}

function Message({
  turn,
  line,
  you,
  time,
  fresh,
  mark,
  suspicionOn,
  state,
  voiced,
  speaking,
  reduced,
}: {
  turn: ChatTurnView;
  line: number;
  you: string;
  time: string | null;
  fresh: boolean;
  mark: TurnMark | undefined;
  suspicionOn: boolean;
  state: SessionStateResponse;
  /** The opening line will be heard: its words wait for the voice. */
  voiced: boolean;
  /** The opening line is being heard now. */
  speaking: boolean;
  reduced: boolean;
}) {
  const assistant = turn.role === "assistant";
  const reworded = assistant && turn.wasIntercepted;
  const reveal = useReplyReveal(turn.content, fresh && assistant, reworded, line === 0 && voiced ? state.scenario.id : null);
  const landed = reveal.phase === "done";
  const spoken = useSpokenSentence(turn.content, assistant && line === 0 && speaking && landed);
  const tags = assistant && line > 0 ? replyTagsFor(state.scenario, mark, suspicionOn) : [];
  // What my line did to its suspicion shows as the reply begins; what the reply did waits for its last word.
  const waits = new Set(
    (mark ? replyTagsFor(state.scenario, { ...mark, delta: 0 }, suspicionOn) : tags).map((tag) => tag.text)
  );
  const timing = reveal.timeline;

  return (
    <motion.li
      id={`line-${line}`}
      className={assistant ? "msg msg--them" : "msg msg--you"}
      initial={fresh ? { opacity: 0, y: assistant ? 14 : 22, scale: 0.98 } : false}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: reduced ? 0.15 : 0.5, ease: EASE_OUT }}
    >
      <div className="msg__head">
        {assistant ? <TheirName state={state} /> : <span className="msg__who">{you}</span>}
        {time && <span className="msg__time">{time}</span>}
        {tags.map((tag, index) => {
          const shown = landed || !waits.has(tag.text);
          return (
            <motion.span
              key={tag.text}
              className={`tag tag--${tag.tone}`}
              inert={!shown}
              initial={fresh ? { opacity: 0, scale: 1.6 } : false}
              animate={shown ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 1.6 }}
              transition={{
                type: "spring",
                stiffness: 420,
                damping: 20,
                delay: fresh && shown ? (waits.has(tag.text) ? index * 0.12 : 0.1) : 0,
              }}
            >
              {tag.text}
              {tag.booking && <BookingHelp />}
            </motion.span>
          );
        })}
        {assistant && line === 0 && <HearIt state={state} />}
        {/* A rubber stamp in story words: scenery, not a control. It opens nothing, and lands with the last word. */}
        {reworded && (
          <span className={`pen-stamp${landed ? (fresh ? " is-fresh" : "") : " is-held"}`}>{STAMP.reworded}</span>
        )}
      </div>
      <p
        className={`msg__text${landed ? "" : timing ? " pen-speaking" : " pen-hold"}`}
        style={timing ? ({ "--pen-fade": `${timing.fade}ms` } as CSSProperties) : undefined}
        onClick={landed ? undefined : showRest}
      >
        {timing
          ? timing.sentences.map((sentence, index) => (
              <Words key={index} sentence={sentence} times={timing.words[index]} offset={reveal.offset} />
            ))
          : spoken >= 0
            ? splitSentences(turn.content).map((sentence, index) =>
                index === spoken ? <span className="pen-spoken" key={index}>{sentence}</span> : sentence
              )
            : turn.content}
      </p>
    </motion.li>
  );
}

/** The call itself: every word, with what each reply changed stamped beside it. */
function TranscriptView({ ref, state, marks, pendingText, pending, freshFrom }: TranscriptProps) {
  const { scenario, turns } = state;
  const scrollRef = useRef<HTMLDivElement>(null);
  const reduced = usePrefersReducedMotion();
  const sound = useSound();
  const voiced = sound.on && sound.voice > 0 && hasOpeningVoice(scenario);
  const speaking = useSpeaking() === scenario.id;
  const arriving = useRevealing();
  const you = playerLabel(scenario);
  const lockedOut = state.outcome === "suspicion_lockdown";

  // At the newest words, the conversation comes along with what arrives. Scrolled
  // up to re-read, it stays put, and a chip offers the way back down.
  const following = useRef(true);
  const [away, setAway] = useState(false);
  const pinIfFollowing = useCallback(() => {
    const node = scrollRef.current;
    if (node && following.current) node.scrollTop = node.scrollHeight;
  }, []);
  useImperativeHandle(ref, () => ({ pinIfFollowing }), [pinIfFollowing]);
  const toNewest = useCallback(() => {
    following.current = true;
    setAway(false);
    pinIfFollowing();
  }, [pinIfFollowing]);
  const onScroll = useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;
    const near = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
    following.current = near;
    setAway(!near);
  }, []);

  // Sending rejoins the live conversation. Incoming replies respect a reader who scrolled back.
  useLayoutEffect(() => {
    if (pendingText !== null) toNewest();
    else pinIfFollowing();
    // The composer and the end-of-call bar can change the available height after this layout.
    const frame = window.requestAnimationFrame(() => {
      pinIfFollowing();
      onScroll();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [turns.length, pending, pendingText, state.outcome, toNewest, pinIfFollowing, onScroll]);

  return (
    <section className="talk" aria-label="Conversation">
      <div className="talk__scroll" ref={scrollRef} onScroll={onScroll}>
        <ol className="talk__list" role="log" aria-live="polite" aria-label="Conversation">
          <li className="slip">
            <p className="slip__head">
              {isHotel(scenario) ? "The call" : "The run"}
              <i>{scenario.timeLabel.replace("·", "—")}</i>
            </p>
            <p className="slip__text">{scenario.roleBrief}</p>
          </li>
          {turns.map((turn, index) => {
            const key = `${turn.turnIndex}-${turn.role}-${index}`;
            if (lockedOut && turn.role === "assistant" && index === turns.length - 1) {
              return <CutNotice key={key} turn={turn} line={index} fresh={index >= freshFrom} />;
            }
            return (
              <Message
                key={key}
                turn={turn}
                line={index}
                you={you}
                time={clockAt(scenario, index)}
                fresh={index >= freshFrom}
                mark={marks[index]}
                suspicionOn={state.suspicion.enabled}
                state={state}
                voiced={voiced}
                speaking={index === 0 && speaking}
                reduced={reduced}
              />
            );
          })}
          {pendingText !== null && (
            <motion.li
              className="msg msg--you msg--sending"
              initial={{ opacity: 0, y: 22, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: 0.4, ease: EASE_OUT }}
            >
              <div className="msg__head">
                <span className="msg__who">{you}</span>
                {clockAt(scenario, turns.length) && <span className="msg__time">{clockAt(scenario, turns.length)}</span>}
              </div>
              <p className="msg__text">{pendingText}</p>
            </motion.li>
          )}
          {pending && (
            <motion.li
              className="msg msg--them msg--waiting"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.35, delay: 0.25 }}
            >
              <div className="msg__head">
                <TheirName state={state} />
              </div>
              <p className="msg__text" role="status">
                <Waiting lines={waitingLines(scenario)} />
              </p>
            </motion.li>
          )}
        </ol>
      </div>
      {away && (
        <button type="button" className="pen-chip touch-reach" onClick={toNewest}>
          {arriving ? REPLY_BOX.answeringChip : "Jump to latest"}
        </button>
      )}
    </section>
  );
}

/** Skips its work when nothing it shows has changed, such as while the player is typing. */
export const Transcript = memo(TranscriptView);

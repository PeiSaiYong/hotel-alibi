import { useEffect, useState, useSyncExternalStore } from "react";
import { openingClock, type OpeningClock } from "../audio/react";
import { ringingNow, speakingNow } from "../audio/voice";

/**
 * Words come out as the assistant speaks (art 16). A reply's paper is laid out
 * whole, then its words appear in order, a sentence at a time. This file holds
 * the timing (a pure function, so a test can hold its limits), and tells every
 * other part of the play screen whether words are still arriving.
 *
 * Time 0 is the moment the reply arrives. The change in its suspicion is shown
 * at 0; the plates, the reworded stamp and the state word wait for `total`.
 */

export interface RevealOptions {
  /** The reply was reworded before it reached the player (`wasIntercepted`): a stutter with no words comes first. */
  reworded?: boolean;
  /**
   * The opening line only: the length of its recording, in seconds. The
   * sentences then share that time by their weights, so the words keep time
   * with the voice. Left out, the plain speaking pace is used.
   */
  recordingSeconds?: number;
  /** Show the whole reply at once: the player's setting, or "reduce motion". */
  atOnce?: boolean;
}

export interface RevealSchedule {
  /** The reply split into sentences, once. A sentence keeps its index for as long as the reply is on screen. */
  sentences: string[];
  /** When each sentence begins, in milliseconds from the moment the reply arrives. One entry for each sentence. */
  starts: number[];
  /** When the last word has landed, in milliseconds from the moment the reply arrives. */
  total: number;
}

/** The schedule, word by word: what the conversation needs to draw it. */
export interface RevealTimeline extends RevealSchedule {
  /** When each word starts to show, in ms from arrival: one list for each sentence, one entry for each of its `wordsOf`. */
  words: number[][];
  /** How long one word takes to fade in, in ms. */
  fade: number;
}

/* ---------- the limits of RV1: here and nowhere else ---------- */

/** Inside a sentence: 4 words a second. */
const WORD_MS = 250;
/** A breath after each sentence. */
const BREATH_MS = 320;
/** A small pause after a comma, a dash or a semicolon. */
const PAUSE_MS = 120;
/** Before the first word, after the line's chime. */
const LEAD_MS = 200;
/** A reworded reply: the line begins and stops, with no words, before its first word. */
const STUTTER_MS = 600;
/** A reply of this many words or fewer appears all at once ... */
const AT_ONCE_WORDS = 6;
/** ... with this fade. */
const AT_ONCE_FADE_MS = 200;
/** One word's fade. No movement. */
const WORD_FADE_MS = 120;
/** A reply of up to three sentences takes at most 7 seconds ... */
const SHORT_REPLY_SENTENCES = 3;
const SHORT_REPLY_MS = 7000;
/** ... and any reply at most 9. */
const LONGEST_REPLY_MS = 9000;
/** The opening line's first word lands this far into its timeline, as its recording begins. */
const VOICE_LEAD_MS = 400;
/** With nothing ringing on the line, the opening line waits this long for its recording, then takes the plain pace. */
const LATE_RECORDING_MS = 1500;
/** While the line rings, its recording is on its way: it is waited for this long at most. */
const LONGEST_RING_MS = 6000;

/* ---------- splitting ---------- */

const ABBREVIATION = /\b(?:Mr|Mrs|Ms|Dr|St|No|vs|a\.m|p\.m)\.\s*$/i;

/** Splits a reply into sentences, keeping titles ("Mr. Vane") and decimals ("0.90") whole. */
export function splitSentences(text: string): string[] {
  const raw = text.match(/[^.!?…]+[.!?…]+["'”’)\]]*\s*|[^.!?…]+$/g);
  if (!raw) return [text];
  const out: string[] = [];
  for (const part of raw) {
    const prev = out[out.length - 1];
    if (prev !== undefined && (ABBREVIATION.test(prev) || (/\d\.$/.test(prev) && /^\d/.test(part)))) {
      out[out.length - 1] = prev + part;
    } else {
      out.push(part);
    }
  }
  return out;
}

/** The words of one sentence, in order: everything between spaces. The conversation draws them in the same order. */
export function wordsOf(sentence: string): string[] {
  return sentence.split(/\s+/).filter(Boolean);
}

/** A word, as against a mark standing alone ("—"). Only words take time to say. */
function isWord(token: string): boolean {
  return /[\p{L}\p{N}]/u.test(token);
}

/** A comma, dash or semicolon after this word: a small pause. */
const PAUSE_AFTER = /[,;—–]["'”’)\]]*$|^-{1,2}$/;
/** A sentence's closing stop. */
const CLOSING_STOP = /[.!?…]["'”’)\]]*$/;

/** How long a word takes to say, as a weight: letters and digits, 6 for each comma, dash or semicolon, 12 for the closing stop. */
function weightOf(token: string, closes: boolean): number {
  const letters = token.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  const marks = (token.match(/[,;—–]/g)?.length ?? 0) + (/^-{1,2}$/.test(token) ? 1 : 0);
  return letters + 6 * marks + (closes && CLOSING_STOP.test(token) ? 12 : 0);
}

/** Every word at the same moment. */
function together(sentences: string[], tokens: string[][], at: number, fade: number): RevealTimeline {
  return {
    sentences,
    starts: sentences.map(() => at),
    total: at + fade,
    words: tokens.map((list) => list.map(() => at)),
    fade,
  };
}

/** The opening line, in time with its recording: each sentence's share of it follows its weight. */
function withRecording(sentences: string[], tokens: string[][], length: number): RevealTimeline | null {
  const weights = tokens.map((list) => list.map((token, i) => weightOf(token, i === list.length - 1)));
  const sentenceWeights = weights.map((list) => list.reduce((sum, weight) => sum + weight, 0));
  const all = sentenceWeights.reduce((sum, weight) => sum + weight, 0);
  if (all <= 0) return null;
  const starts: number[] = [];
  const words: number[][] = [];
  let before = 0;
  let last = VOICE_LEAD_MS;
  weights.forEach((list, s) => {
    const start = VOICE_LEAD_MS + length * (before / all);
    const share = length * (sentenceWeights[s] / all);
    let inside = 0;
    const times = list.map((weight) => {
      const at = start + (sentenceWeights[s] > 0 ? share * (inside / sentenceWeights[s]) : 0);
      inside += weight;
      return Math.round(at);
    });
    starts.push(Math.round(start));
    words.push(times);
    if (times.length > 0) last = times[times.length - 1];
    before += sentenceWeights[s];
  });
  const total = Math.round(Math.max(VOICE_LEAD_MS + length, last + WORD_FADE_MS));
  return { sentences, starts, total, words, fade: WORD_FADE_MS };
}

/**
 * The timing of one reply, word by word. Pure: the same text and options
 * always give the same timeline.
 */
export function revealTimeline(text: string, options: RevealOptions = {}): RevealTimeline {
  const sentences = splitSentences(text);
  const tokens = sentences.map(wordsOf);
  if (options.atOnce) return together(sentences, tokens, 0, 0);

  const seconds = options.recordingSeconds;
  if (seconds !== undefined && Number.isFinite(seconds) && seconds > 0) {
    const timed = withRecording(sentences, tokens, seconds * 1000);
    if (timed) return timed;
  }

  const lead = (options.reworded ? STUTTER_MS : 0) + LEAD_MS;
  const wordCount = tokens.reduce((sum, list) => sum + list.filter(isWord).length, 0);
  if (wordCount <= AT_ONCE_WORDS) return together(sentences, tokens, lead, AT_ONCE_FADE_MS);

  // For each word: how many word slots, small pauses and breaths come before it.
  type Count = readonly [words: number, pauses: number, breaths: number];
  let w = 0;
  let p = 0;
  let b = 0;
  let spoken = false;
  const firsts: Count[] = [];
  const counts: Count[][] = tokens.map((list, s) => {
    if (s > 0 && spoken) b += 1;
    firsts.push([w, p, b]);
    return list.map((token) => {
      const at: Count = [w, p, b];
      spoken = true;
      if (isWord(token)) w += 1;
      if (PAUSE_AFTER.test(token)) p += 1;
      return at;
    });
  });
  const every = counts.flat();
  const lastCount: Count = every[every.length - 1] ?? [0, 0, 0];

  // When the plain pace would run over the limit, the pace quickens evenly to fit and the breaths stay.
  const limit = sentences.length <= SHORT_REPLY_SENTENCES ? SHORT_REPLY_MS : LONGEST_REPLY_MS;
  let word = WORD_MS;
  let pause = PAUSE_MS;
  let breath = BREATH_MS;
  const paced = lastCount[0] * WORD_MS + lastCount[1] * PAUSE_MS;
  const breaths = lastCount[2] * BREATH_MS;
  const room = limit - lead - WORD_FADE_MS;
  if (paced + breaths > room) {
    if (paced > 0 && room - breaths > 0) {
      const k = (room - breaths) / paced;
      word *= k;
      pause *= k;
    } else {
      // so many sentences that even the breaths will not fit: everything quickens
      const k = room / (paced + breaths);
      word *= k;
      pause *= k;
      breath *= k;
    }
  }
  const time = ([words, pauses, held]: Count) => Math.round(lead + words * word + pauses * pause + held * breath);

  const words = counts.map((list) => list.map(time));
  const starts = firsts.map(time);
  const total = Math.min(limit, time(lastCount) + WORD_FADE_MS);
  return { sentences, starts, total, words, fade: WORD_FADE_MS };
}

/**
 * The timing of one reply. Pure: the same text and options always give the
 * same schedule.
 */
export function revealSchedule(text: string, options?: RevealOptions): RevealSchedule {
  const { sentences, starts, total } = revealTimeline(text, options);
  return { sentences, starts, total };
}

/* ---------- is a reply arriving? ---------- */

interface Arriving {
  /** Shows the rest of this reply at once, and ends it. */
  rest: () => void;
}

let current: Arriving | null = null;
const listeners = new Set<() => void>();

function tell(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The conversation calls this as a reply's words begin to arrive. `rest`
 * shows the rest of that reply at once; it is called by `showRest()`, or when
 * a newer reply begins. Returns the call that says its last word has landed.
 */
export function beginReveal(rest: () => void): () => void {
  const previous = current;
  const mine: Arriving = { rest };
  current = mine;
  previous?.rest();
  tell();
  return () => {
    if (current !== mine) return;
    current = null;
    tell();
  };
}

/** True while words are arriving. Not a hook: for event handlers. */
export function isRevealing(): boolean {
  return current !== null;
}

/**
 * True while the words of a reply, or of the opening line, are still arriving.
 * A hook: call it at the top of a component.
 */
export function useRevealing(): boolean {
  return useSyncExternalStore(subscribe, isRevealing, () => false);
}

/**
 * Shows the rest of the reply that is arriving, at once. Does nothing when no
 * words are arriving.
 */
export function showRest(): void {
  current?.rest();
}

/* ---------- the opening line's recording ---------- */

/**
 * The sound builder's opening clock (contracts 20.9), checked. Null when no
 * opening line is playing: sound off, nothing recorded, not yet loaded, or
 * finished. `at` is below zero while the line still rings and chimes.
 */
function readOpeningClock(): OpeningClock | null {
  const clock = openingClock();
  if (!clock || !Number.isFinite(clock.at) || !Number.isFinite(clock.seconds) || clock.seconds <= 0) return null;
  return clock;
}

/** How to time the opening line's words, once its voice has begun (or was not waited for). */
export interface OpeningTiming {
  /** The recording's length: the words keep time with it. Left out: the plain pace. */
  recordingSeconds?: number;
  /** How far into the line's timeline the voice already is, in ms. Below zero while the line still rings: the words wait. */
  offset: number;
}

/**
 * The opening line, with sound on: waits for its recording to be scheduled
 * (as long as the line rings, up to 6 seconds; with nothing ringing, 1.5),
 * then says how to time its words. With no clock to keep time by, the plain
 * pace. Returns a call that stops waiting.
 */
export function awaitOpeningVoice(scenarioId: string, onTiming: (timing: OpeningTiming) => void): () => void {
  const began = performance.now();
  let timer = 0;
  const check = () => {
    const clock = readOpeningClock();
    const waited = performance.now() - began;
    if (clock) {
      onTiming({ recordingSeconds: clock.seconds, offset: VOICE_LEAD_MS + clock.at * 1000 });
    } else if (speakingNow() === scenarioId) {
      // the voice has begun with no clock to keep time by: the plain pace, from now
      onTiming({ offset: 0 });
    } else if (waited >= (ringingNow() === scenarioId ? LONGEST_RING_MS : LATE_RECORDING_MS)) {
      onTiming({ offset: 0 });
    } else {
      timer = window.setTimeout(check, 50);
    }
  };
  check();
  return () => window.clearTimeout(timer);
}

/**
 * "Hear it" pressed after the opening line is all on the paper: the sentence
 * whose share of the recording is playing, or -1. Needs the opening clock.
 */
export function useSpokenSentence(text: string, speaking: boolean): number {
  const [index, setIndex] = useState(-1);
  useEffect(() => {
    if (!speaking) return;
    let frame = 0;
    let timeline: RevealTimeline | null = null;
    const tick = () => {
      const clock = readOpeningClock();
      if (clock) {
        timeline ??= revealTimeline(text, { recordingSeconds: clock.seconds });
        const now = VOICE_LEAD_MS + clock.at * 1000;
        let at = -1;
        timeline.starts.forEach((start, i) => {
          if (start <= now) at = i;
        });
        setIndex(at);
      }
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(frame);
      setIndex(-1);
    };
  }, [text, speaking]);
  return speaking ? index : -1;
}

/** The value as it was when the last words landed: held while a reply is still being written out. */
export function useSettled<T>(value: T, holding: boolean): T {
  const [settled, setSettled] = useState(value);
  if (!holding && settled !== value) setSettled(value);
  return holding ? settled : value;
}

/**
 * The cutscene script: what each act shows and says before its call begins.
 * The words and pictures live in acts.json; the narrator's recordings and
 * their timings live in assets/cutscene (scripts/generate-audio.mjs writes
 * them). This file gives both a shape and works out the timing of a shot.
 *
 * The same shapes carry the scenes after a win (src/web/after): those shots
 * are timed by their own list of recordings, which is also where the plates
 * spoken over the house plan before each film are listed.
 */
import narration from "../assets/cutscene/narration.json";
import spoken from "../after/recordings.json";
import type { NarratorVoice } from "../audio/cues";
import { textHash } from "../audio/files";
import raw from "./acts.json";

export type Layout = "full" | "inset" | "tall";
export type Enter = "fade" | "cut" | "flash" | "slam";
export type Fx = "rain" | "haze" | "throb" | "sweep" | "cctv" | "shake";
export type OpenSound = "street" | "lift" | "latch" | "shaft" | "clock";

export interface Cue {
  /** Seconds after the shot begins. */
  at: number;
  sound: string;
  gain?: number;
  pan?: number;
  /** How many knocks, for the sounds that repeat. */
  count?: number;
  fast?: boolean;
  /** Seconds into a recording to start from. */
  from?: number;
}

export interface Pop {
  kind: "invite" | "note";
  at: number;
  when?: string;
  title?: string;
  note?: string;
  text?: string;
  /** The card's last line: begins "Sent by " or "Sent to ". */
  sent?: string;
  /** After a win only: the card's text is the clue the server sent with the win, in place of `text`. */
  clue?: true;
  /** After a win only: under `sent`, a line "cc" with the names of the guests whose acts are won. */
  cc?: true;
  /** After a win only: a line is drawn through the card (an invitation withdrawn). */
  struck?: true;
  /** After a win only: a house stamp on the card ("ORDER TAKEN"). */
  stamp?: string;
}

/** After a win only: a stamp that lands on the shot's picture, when `only` (in words) holds for this player's night. */
export interface ShotStamp {
  text: string;
  only?: string;
}

/** After a win only: the one card the player sends himself. The shot waits, its card written and not yet sent, until he does. */
export interface ShotSend {
  /** Over the card before it is sent, in his hand. */
  over: string;
  /** The one button under the card. */
  button: string;
  /** Stamped onto the card when the button is pressed. */
  stamp: string;
  /** The house's line, once it has gone. */
  after: string;
}

/** After a win only, Act 4: the ledger open at the suite's page, before the first shot (WRITE IT IN). */
export interface WriteIn {
  /** The printed row, with its blank. */
  row: string;
  /** A short entry for the blank when the unlocked clue contains more detail. */
  inked?: string;
  /** The order card's own line beside it; its last words are struck once the name is in. */
  orderLine: string;
  button: string;
  /** His line under the row, once he has written. */
  after: string;
  /** The plan's stamp on the eighth floor (drawn by the plan, from saved progress). */
  planStamp?: string;
  /** The ledger's line on the hand-over. */
  lastCard?: string;
}

export interface Shot {
  id: string;
  /** Image slot. A shot without one keeps the pictures already on screen. */
  image?: string;
  /** A cut-out that sits in front of the picture and moves faster than it. */
  near?: string;
  layout: Layout;
  slot?: "a" | "b";
  enter?: Enter;
  /** The camera move: x, y (percent) and scale at the start, then at the end. */
  cam?: number[];
  /** The point of the picture that must stay in frame, in percent. */
  focus?: number[];
  fx?: Fx[];
  /** What the narrator says, which is also the caption. */
  line: string;
  /** Seconds of picture and sound before the narrator speaks. */
  lead?: number;
  /** What is heard during a long lead, in words, for a player who cannot hear it. */
  aside?: string;
  /** Seconds the shot stays up after the last word. */
  hold?: number;
  pops?: Pop[];
  cues?: Cue[];
  /** Who tells this shot. Missing means "inner". Read it through voiceOf(), never directly. */
  voice?: NarratorVoice;
  /** Where this shot is: a place name from the level data, spelled exactly as there. */
  room?: string;
  /** After a win only: the picture the shot cuts to once its line is spoken ("house-plan"). */
  then?: string;
  /** After a win only: how the plan names a place as this shot shows it (drawn by the plan). */
  planLabel?: { place: string; from: string; to: string };
  /** After a win only: a stamp that lands on the picture. */
  stamp?: ShotStamp;
  /** After a win only: the shot waits for the player to send its card. */
  send?: ShotSend;
}

export interface Act {
  /** The one sound a film opens on. Every act of acts.json has one; a scene after a win has none. */
  open?: OpenSound;
  /** What the storyteller says over the house plan before the film. */
  plate?: string;
  /** After a win only, Act 4: the ledger before the first shot. */
  writeIn?: WriteIn;
  shots: Shot[];
}

/** How long the beat before shot 1 lasts when nothing is spoken over it. */
export const OPENING_SECONDS = 3.6;
/** A spoken plate stays up this long after its recording ends. */
const PLATE_TAIL = 0.6;

/** One recording in a list of recordings: the film's (assets/cutscene) or the after-scenes' and plates' (after/). */
export interface Take {
  slot: string;
  hash: string;
  seconds: number;
  starts: number[];
}

/** A list of recordings, keyed by shot id. */
export type Takes = Readonly<Record<string, Take | undefined>>;

const ACTS = (raw as unknown as { acts: Record<string, Act> }).acts;
const RECORDED = narration as Takes;
/** The after-scenes' recordings and the plates', in one list (after/recordings.json). */
export const AFTER_TAKES = spoken as Takes;

export function cutsceneFor(scenarioId: string): Act | undefined {
  return ACTS[scenarioId];
}

/**
 * A line as the phrases the narrator breathes between. The same split
 * scripts/generate-audio.mjs uses when it times each phrase, so the two agree.
 */
export function phrasesOf(text: string): string[] {
  return text.split(/(?<=[.?!,:])(?<!\bMr\.)\s+/).filter(Boolean);
}

/** The recording in `takes` listed under `id`, if it says exactly these words. */
export function takeOf(id: string, line: string, takes: Takes = RECORDED): Take | undefined {
  const entry = takes[id];
  return entry && entry.hash === textHash(line) ? entry : undefined;
}

/** The narrator's recording of a shot, if there is one that says exactly this line. */
export function recordingOf(shot: Shot, takes: Takes = RECORDED): Take | undefined {
  return takeOf(shot.id, shot.line, takes);
}

/** The recording of an act's plate, if one says exactly its words. `level` is the act's number. */
export function plateTakeOf(act: Act, level: number): Take | undefined {
  return act.plate ? takeOf(`plate-l${level}`, act.plate, AFTER_TAKES) : undefined;
}

/** How long the beat before shot 1 lasts: a spoken plate as long as its recording and a little more, else the silent beat. */
export function openingSecondsOf(take: Take | undefined, heard: boolean): number {
  return take && heard ? take.seconds + PLATE_TAIL : OPENING_SECONDS;
}

export interface Timing {
  /** When the narrator starts. */
  lead: number;
  /** When each phrase of the caption appears, from the start of the shot. */
  phrases: number[];
  /** When the last word has been said. */
  spoken: number;
  /** When the shot gives way to the next. */
  total: number;
}

const LEAD = 0.35;
const HOLD = 0.9;
const SECONDS_PER_WORD = 0.37;

/**
 * How a shot is timed. With a recording, by the recording; without one (or
 * with sound off), by a reading pace, so the pictures never wait on a file.
 * `takes` is the list the shot's recording is in: the film's, unless given.
 */
export function timingOf(shot: Shot, takes: Takes = RECORDED): Timing {
  const lead = shot.lead ?? LEAD;
  const parts = phrasesOf(shot.line);
  const take = recordingOf(shot, takes);
  let starts: number[];
  let length: number;
  if (take && take.starts.length === parts.length) {
    starts = take.starts;
    length = take.seconds;
  } else {
    starts = [];
    let at = 0;
    for (const part of parts) {
      starts.push(at);
      at += part.split(/\s+/).length * SECONDS_PER_WORD + 0.35;
    }
    length = take?.seconds ?? at;
  }
  const spoken = lead + length;
  return { lead, phrases: starts.map((start) => lead + start), spoken, total: spoken + (shot.hold ?? HOLD) };
}

/** Every picture an act's cutscene shows, as image slots, in the order they appear. */
export function imagesOf(act: Act): string[] {
  const slots: string[] = [];
  for (const shot of act.shots) {
    if (shot.image && !slots.includes(shot.image)) slots.push(shot.image);
    if (shot.near && !slots.includes(shot.near)) slots.push(shot.near);
  }
  return slots;
}

/** Seconds a reader needs for some words that nobody speaks, at the film's reading pace. */
export function readingSeconds(text: string): number {
  const words = text.split(/\s+/).filter(Boolean).length;
  return words * SECONDS_PER_WORD + 0.35;
}

/** The first sentence of a text: what fits on a card. The whole text when it has only one. */
export function firstSentence(text: string): string {
  // a full stop after "Mr." or the like does not end a sentence
  const match = /^.+?(?<!\b(?:Mr|Mrs|Ms|Dr|St))[.!?]["')]?(?=\s+["'(]?[A-Z0-9])/s.exec(text.trim());
  return (match ? match[0] : text).trim();
}

/** The shot where the night turns against the player: the first one that carries an invitation. */
export function turnOf(act: Act): number {
  const index = act.shots.findIndex((shot) => shot.pops?.some((pop) => pop.kind === "invite"));
  return index < 0 ? Math.floor(act.shots.length / 2) : index;
}

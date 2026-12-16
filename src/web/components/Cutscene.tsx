import { useCallback, useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type KeyboardEventHandler, type ReactNode } from "react";
import type { PublicScenarioView } from "../../shared/contracts";
import { soundSettings } from "../audio/core";
import { voiceOf, type NarratorVoice } from "../audio/cues";
import { narrate, playCue, playOpening, playTitleSting, underNarrator, warmCutsceneSound, warmNarration } from "../audio/cutscene";
import { live, type Voice } from "../audio/engine";
import { setMood } from "../audio/score";
import { sfx } from "../audio/sfx";
import {
  imagesOf,
  openingSecondsOf,
  plateTakeOf,
  recordingOf,
  timingOf,
  turnOf,
  type Act,
  type Pop,
  type Shot,
  type Takes,
  type Timing,
} from "../cutscene/script";
import { actLabel } from "../lib/copy";
import { haptic, impact, usePrefersReducedMotion } from "../lib/fx";
import { img } from "../lib/images";
import { AiMark } from "./AiMark";

/** Words from this call, drawn on a shot once its voice has finished, and the seconds a reader needs for them. */
export interface LiveWords {
  node: ReactNode;
  seconds: number;
}

/**
 * How a scene after a win uses the player. Its shots are prints dealt onto
 * my working surface, not a film behind black bars; it ends on a hand-over
 * that stays until the player chooses, and Skip goes straight to it. A shot
 * with `send` waits, its card written and not yet sent, until he sends it.
 */
export interface AfterLook {
  /** My working surface on this level, as an image slot. */
  surface?: string;
  /** The list the shots' recordings are in. */
  takes: Takes;
  /** How long the opening (the headline) stays up, in seconds. */
  openingSeconds: number;
  /** The words of the card marked `clue`. Missing: that card is not drawn. */
  clue?: string;
  /** The names on the card marked `cc`. Missing or empty: no "cc" line. */
  cc?: string[];
  /** Words from this call for a shot. */
  live?: (shot: Shot, index: number) => LiveWords | null;
  /** A picture drawn in code for a slot that is not a file ("house-plan"). Null: the slot is a file, or nothing. */
  picture?: (slot: string) => ReactNode | null;
  /** Open on the hand-over: the scene was skipped before it began. */
  skipped?: boolean;
  /** The hand-over, drawn at the end and kept. */
  end: ReactNode;
}

export interface CutsceneProps {
  scenario: PublicScenarioView;
  act: Act;
  onDone: () => void;
  /** The opening beat: drawn before shot 1 for OPENING_SECONDS (a spoken plate: its recording and 0.6 s more), in place of the time stamp. */
  opening?: ReactNode;
  /** A small part kept in a corner during the shots. Called with the current shot's `room`. */
  corner?: (room: string | undefined) => ReactNode;
  /** Set for a scene after a win (src/web/after). A film leaves it out. */
  after?: AfterLook;
}

/** How long the time stamp sits on black before the first picture. */
const STAMP_SECONDS = 2.7;
const TYPE_MS = 46;
/** How long the title stays up after it lands. */
const TITLE_HOLD = 2.5;
/** With "reduce motion", the opening beat is a still for this long. */
const STILL_OPENING = 2;
/** After a win, words from this call wait for the voice to finish and appear in this much silence. */
const GAP = 1.2;
/** After a win, a shot carrying cards from this call holds this long past its voice. */
const AFTER_CARD_HOLD = 4.0;
/** From pressing SEND to the line: the stamp, the latch, the house's line. */
const SEND_BEAT = 2.6;
/** The storyteller starts the plate's line as the plan begins to move; the plate holds 0.6 s past the recording, so it still ends inside. */
const PLATE_LEAD = 0.25;
/** A shot that cuts to a second picture once its line is said (`then`) holds on that picture this long. */
const THEN_HOLD = 2.4;
/** A print's tilt on the surface, in degrees, by its place in the scene. */
const TILTS = [-2.2, 1.7, -1.1, 2.4, -1.8, 1.2];

/** The label on every shot, and how a screen reader says it. */
const LABEL: Record<NarratorVoice, string> = { storyteller: "STORYTELLER", inner: "YOU" };
const SAID_AS: Record<NarratorVoice, string> = { storyteller: "Storyteller", inner: "You" };

/**
 * Speaks a shot's line `lead` seconds from now, in the shot's own voice, from
 * the recording that says exactly its words: a film's from its own list, a
 * scene after a win's from `takes`. No such recording: nothing is heard, and
 * the words keep their reading pace.
 */
function say(shot: Shot, lead: number, takes: Takes | undefined): Voice | null {
  const take = shot.line ? recordingOf(shot, takes) : undefined;
  return take ? narrate(take.slot, { voice: voiceOf(shot), lead }) : null;
}

/**
 * Fetches an act's pictures, sounds and recordings now, so its cutscene opens
 * with them already there. A scene after a win passes its own list of
 * recordings.
 */
export function warmCutscene(act: Act, takes?: Takes): void {
  for (const slot of imagesOf(act)) {
    const url = img(slot);
    if (!url) continue;
    const picture = new Image();
    picture.decoding = "async";
    picture.src = url;
  }
  warmCutsceneSound(act);
  for (const shot of act.shots) {
    const take = shot.line ? recordingOf(shot, takes) : undefined;
    if (take) warmNarration(take.slot);
  }
  // the plate's recording is the one whose words are this act's plate
  for (let level = 1; level <= 5; level += 1) {
    const take = plateTakeOf(act, level);
    if (take) warmNarration(take.slot);
  }
}

interface Page {
  /** The picture that fills the screen, and the one it replaced (still underneath while this one fades in). */
  plate: Shot | null;
  under: Shot | null;
  /** Panels pinned over the plate, oldest first. */
  panels: Shot[];
}

/** What is on screen at a given shot: a full shot turns the page, a panel is pinned onto it. */
function pageAt(shots: Shot[], upTo: number): Page {
  const page: Page = { plate: null, under: null, panels: [] };
  for (let i = 0; i <= upTo && i < shots.length; i += 1) {
    const shot = shots[i];
    if (!shot.image) continue;
    if (shot.layout === "full" || !page.plate) {
      page.under = page.plate;
      page.plate = shot;
      page.panels = [];
    } else {
      page.panels.push(shot);
    }
  }
  return page;
}

/** A still with a camera move across it, and whatever weather sits on top. */
function Picture({ shot, seconds }: { shot: Shot; seconds: number }) {
  const cam = shot.cam ?? [0, 0, 1.04, 0, 0, 1.1];
  const [fx, fy] = shot.focus ?? [50, 50];
  const url = shot.image ? img(shot.image) : undefined;
  const near = shot.near ? img(shot.near) : undefined;
  const move = (depth: number): CSSProperties =>
    ({
      "--x0": `${cam[0] * depth}%`,
      "--y0": `${cam[1] * depth}%`,
      "--s0": 1 + (cam[2] - 1) * depth,
      "--x1": `${cam[3] * depth}%`,
      "--y1": `${cam[4] * depth}%`,
      "--s1": 1 + (cam[5] - 1) * depth,
      "--dur": `${seconds.toFixed(2)}s`,
      "--fx": `${fx}%`,
      "--fy": `${fy}%`,
    }) as CSSProperties;
  return (
    <div className="cine__view">
      {url && <div className="cine__cam" style={{ ...move(1), backgroundImage: `url(${url})` }} />}
      {near && <div className="cine__cam cine__cam--near" style={{ ...move(1.9), backgroundImage: `url(${near})` }} />}
      {shot.fx?.map((name) => <span key={name} className={`cine__fx cine__fx--${name}`} />)}
      {shot.fx?.includes("cctv") && <span className="cine__cam-tag">CAM 03 · REC</span>}
    </div>
  );
}

/** The words a card shows that depend on this player: the clue, and the names on its "cc" line. */
interface CardWords {
  clue?: string;
  cc?: string[];
}

/** The card's words, or nothing when it is a card of this player's own night and the night gave it none. */
function cardText(pop: Pop, words: CardWords): string | undefined {
  return pop.clue ? words.clue || undefined : pop.text;
}

/**
 * A card slid across the table. An invitation is a calendar card; a note
 * with a sender is an assistant's slip; a note without one is in his hand.
 * After a win a card may be struck through, or stamped by the house.
 */
function PopCard({ pop, words, delay, stamp }: { pop: Pop; words: CardWords; delay: number; stamp?: string }) {
  const style = {
    animationDelay: `${delay.toFixed(2)}s`,
    "--mark-at": `${(delay + (stamp ? 0.3 : 0.8)).toFixed(2)}s`,
  } as CSSProperties;
  const text = cardText(pop, words);
  const struck = pop.struck ? " is-struck" : "";
  const names = pop.cc ? (words.cc ?? []) : [];
  const footer = (pop.sent || names.length > 0) && (
    <span className="cine__pop-foot">
      {pop.sent && (
        <span className="cine__pop-sent">
          {pop.sent}
          {pop.sent.startsWith("Sent by") && <AiMark />}
        </span>
      )}
      {names.length > 0 && <span className="cine__pop-cc">cc: {names.join(" · ")}</span>}
    </span>
  );
  const mark = stamp ?? pop.stamp;
  const seal = mark && <span className="cine__pop-stamp">{mark}</span>;
  if (pop.kind === "invite") {
    return (
      <div className={`cine__pop cine__pop--invite${struck}`} style={style}>
        {pop.when && (
          <span className="cine__pop-head">
            <i aria-hidden="true" /> {pop.when}
          </span>
        )}
        {pop.title && <strong>{pop.title}</strong>}
        {pop.note && <span className="cine__pop-note">{pop.note}</span>}
        {text && <span className="cine__pop-note">{text}</span>}
        {footer}
        {seal}
      </div>
    );
  }
  if (!text) return null;
  return (
    <div className={`cine__pop ${pop.sent ? "cine__pop--slip" : "cine__pop--note"}${struck}`} style={style}>
      {(pop.title || pop.when) && (
        <span className="cine__pop-head cine__pop-head--slip">
          {pop.title && <b>{pop.title}</b>}
          {pop.when && <span>{pop.when}</span>}
        </span>
      )}
      <span className="cine__pop-text">{text}</span>
      {footer}
      {seal}
    </div>
  );
}

/** The label at the head of a caption, and what a screen reader says in its place. */
function Label({ voice }: { voice: NarratorVoice }) {
  return (
    <>
      <span className={`cine__speaker cine__speaker--${voice}`} aria-hidden="true">
        {LABEL[voice]}
      </span>
      <span className="sr-only">{SAID_AS[voice]}: </span>
    </>
  );
}

/** Both voices show the full line when speech starts. An aside can appear earlier. */
function Caption({ shot, timing, offset }: { shot: Shot; timing: Timing; offset: number }) {
  const voice = voiceOf(shot);
  const storyteller = voice === "storyteller";
  return (
    <div
      className={`cine__caption cine__caption--${voice}`}
      aria-hidden="true"
      // a long lead belongs to the picture and its sound: the box waits for the voice, unless it has the sound to describe
      style={shot.aside ? undefined : { animationDelay: `${Math.max(0, offset + timing.lead - 0.35).toFixed(2)}s` }}
    >
      <span className={`cine__speaker cine__speaker--${voice}`}>{LABEL[voice]}</span>
      {shot.aside && <span className="cine__aside">{shot.aside}</span>}
      <p className="cine__line" style={{ animationDelay: `${(offset + timing.lead).toFixed(2)}s` }}>
        {shot.line}
      </p>
      {!storyteller && (
        <span
          className="cine__underline"
          style={{
            animationDelay: `${(offset + timing.lead).toFixed(2)}s`,
            animationDuration: `${Math.max(0.6, timing.spoken - timing.lead).toFixed(2)}s`,
          }}
        />
      )}
    </div>
  );
}

/** What a screen reader hears for a shot. */
function spokenText(shot: Shot): string {
  if (!shot.line && !shot.aside) return "";
  return `${SAID_AS[voiceOf(shot)]}: ${shot.aside ? `${shot.aside} ` : ""}${shot.line}`;
}

/** One print on the surface: a shot's picture, or the picture it cuts to (`then`). */
interface Dealt {
  key: string;
  shot: Shot;
  place: number;
  slot: string;
  /** The current print, whose stamp lands in time with its sound. */
  current: boolean;
  /** Seconds into the shot before it is dealt; missing: it is there already. */
  enter?: number;
}

/** A photograph or the house plan, with any stamp the shot calls for. */
function Print({
  shot,
  slot,
  place,
  depth,
  drawn,
  enter,
  stampAt,
}: {
  shot: Shot;
  slot: string;
  place: number;
  depth: number;
  drawn?: ReactNode;
  /** Seconds until it is dealt; missing: it is dealt as it appears, or is there already. */
  enter?: number;
  /** When the shot's stamp lands, in seconds; missing: it is already on. */
  stampAt?: number;
}) {
  const url = drawn ? undefined : img(slot);
  const near = !drawn && slot === shot.image && shot.near ? img(shot.near) : undefined;
  const [fx, fy] = shot.focus ?? [50, 50];
  const style = {
    "--tilt": `${TILTS[place % TILTS.length]}deg`,
    "--depth": depth,
    ...(enter !== undefined ? { animationDelay: `${enter.toFixed(2)}s` } : {}),
  } as CSSProperties;
  return (
    <figure className={`cine__print${depth === 0 ? " is-top" : ""}${enter !== undefined ? " is-later" : ""}`} style={style}>
      {drawn ? (
        <span className="cine__print-pic cine__print-pic--drawn">{drawn}</span>
      ) : (
        <span className="cine__print-pic" style={url ? { backgroundImage: `url(${url})`, backgroundPosition: `${fx}% ${fy}%` } : undefined} />
      )}
      {near && <span className="cine__print-pic cine__print-pic--near" style={{ backgroundImage: `url(${near})` }} />}
      {!url && !drawn && shot.room && <span className="cine__print-blank">{shot.room}</span>}
      {shot.stamp && slot === shot.image && (
        <span
          className={`cine__print-stamp${stampAt === undefined ? " is-on" : ""}`}
          style={stampAt !== undefined ? { animationDelay: `${stampAt.toFixed(2)}s` } : undefined}
        >
          {shot.stamp.text}
        </span>
      )}
    </figure>
  );
}

const preventSkipKey: KeyboardEventHandler<HTMLButtonElement> = (event) => {
  if (event.key === " " || event.key === "Enter") event.preventDefault();
};

/** A held key can follow focus from Next to a different action, including SEND. */
export const preventRepeat: KeyboardEventHandler<HTMLButtonElement> = (event) => {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
};

/** Skip accepts taps only on coarse pointers. Escape belongs to the scene. */
export function skipButtonProps(skip: () => void): ButtonHTMLAttributes<HTMLButtonElement> {
  return {
    type: "button",
    tabIndex: -1,
    onKeyDown: preventSkipKey,
    onKeyUp: preventSkipKey,
    onClick(event) {
      event.stopPropagation();
      if (window.matchMedia?.("(pointer: coarse)").matches) skip();
    },
  };
}

/**
 * The scene before a call, and the scene after a win. A film: the opening
 * beat (the house plan, handed in by the lead) or a time stamp on black with
 * one sound; then a handful of shots, each a still with a camera move, panels
 * pinned over it, each line captioned under its label (STORYTELLER or YOU)
 * in time with the voice; then the act's title. After a win: the same shots
 * dealt as prints onto my working surface, the words of this call in the
 * silence after each voice, then the hand-over. Shots advance on their own.
 * Escape or a tap on Skip ends the film or goes straight to the hand-over.
 */
export function Cutscene({ scenario, act, onDone, opening, corner, after }: CutsceneProps) {
  const reduced = usePrefersReducedMotion();
  const isAfter = after !== undefined;
  // the film, with "reduce motion": a list of stills; a scene after a win keeps its shots and only stops moving
  const still = reduced && !isAfter;
  const calm = reduced && isAfter;
  const shots = act.shots;
  const end = shots.length;
  const takes = after?.takes;
  // -1 is the opening, then one step per shot, then the title (a film) or the hand-over (after a win);
  // a scene after a win skipped before it began opens on its hand-over
  const [step, setStep] = useState(() => (after?.skipped ? shots.length : -1));
  const [typed, setTyped] = useState(0);
  const [landed, setLanded] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [stillOpening, setStillOpening] = useState(still && opening !== undefined);
  const done = useRef(false);
  const ambience = useRef<Voice | null>(null);
  const titleSting = useRef<ReturnType<typeof playTitleSting> | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef(onDone);
  const afterRef = useRef(after);
  const turn = useMemo(() => turnOf(act), [act]);
  const low = /level-[45]$/.test(scenario.id);
  // after a win, the shot whose card waits for the player to send it
  const waitsAt = isAfter ? shots.findIndex((s) => Boolean(s.send)) : -1;
  // fixed when the scene opens: a spoken plate lasts as long as its recording, if it is heard
  const [{ openingFor, plate }] = useState(() => {
    if (after) return { openingFor: after.openingSeconds, plate: undefined };
    if (opening === undefined) return { openingFor: STAMP_SECONDS, plate: undefined };
    const take = plateTakeOf(act, scenario.levelNumber);
    const heard = live() !== null && soundSettings().on && soundSettings().voice > 0;
    return { openingFor: openingSecondsOf(take, heard), plate: heard ? take : undefined };
  });

  useEffect(() => {
    doneRef.current = onDone;
    afterRef.current = after;
  });

  const finish = useCallback(() => {
    if (done.current) return;
    done.current = true;
    titleSting.current?.stop();
    doneRef.current();
  }, []);

  /** Skip: a film ends; a scene after a win goes to its hand-over, or, from there, to the file. */
  const skip = useCallback(() => {
    if (isAfter && step < end) setStep(end);
    else finish();
  }, [isAfter, step, end, finish]);

  useEffect(() => {
    warmCutscene(act, afterRef.current?.takes);
    if (afterRef.current?.surface) {
      const url = img(afterRef.current.surface);
      if (url) new Image().src = url;
    }
    if (!afterRef.current?.skipped) rootRef.current?.focus({ preventScroll: true });
    return () => {
      ambience.current?.stop(0.4);
      underNarrator(false);
      setMood(null);
    };
  }, [act]);

  // with "reduce motion" the opening beat is a still for two seconds
  useEffect(() => {
    if (!stillOpening) return;
    const id = window.setTimeout(() => setStillOpening(false), STILL_OPENING * 1000);
    return () => window.clearTimeout(id);
  }, [stillOpening]);

  // the time stamp types itself out
  useEffect(() => {
    if (still || isAfter || opening !== undefined || step >= 0) return;
    const start = window.setTimeout(() => {
      const id = window.setInterval(() => {
        setTyped((count) => {
          if (count >= scenario.timeLabel.length) {
            window.clearInterval(id);
            return count;
          }
          if (scenario.timeLabel[count] !== " ") sfx("tap", { gain: 0.6 });
          return count + 1;
        });
      }, TYPE_MS);
      stop = () => window.clearInterval(id);
    }, 450);
    let stop = () => window.clearTimeout(start);
    return () => {
      window.clearTimeout(start);
      stop();
    };
    // whether there is an opening slot is read as the film opens: it does not change while the film plays
  }, [still, isAfter, step, scenario.timeLabel]);

  // each step's sound, and the clock that moves it on
  useEffect(() => {
    if (still) return;
    const look = afterRef.current;
    const timers: number[] = [];
    const voices: (Voice | null)[] = [];
    const later = (run: () => void, seconds: number) => timers.push(window.setTimeout(run, seconds * 1000));
    const stopAll = () => {
      titleSting.current?.stop();
      titleSting.current = null;
      for (const timer of timers) window.clearTimeout(timer);
      voices[0]?.stop(0.18);
      for (const voice of voices.slice(1)) voice?.stop(0.5);
    };

    if (step < 0) {
      // sound before picture: the act is heard before it is seen
      if (act.open) ambience.current = playOpening(act.open);
      // over the plate, the storyteller says where I am
      if (plate) voices.push(narrate(plate.slot, { voice: "storyteller", lead: PLATE_LEAD }));
      later(() => setStep((at) => (at < 0 ? 0 : at)), openingFor);
    } else if (step < end) {
      const shot = shots[step];
      // a print lands on the surface (once: not again when the card on it is sent)
      if (look && shot.image && !(step === waitsAt && pressed)) sfx("paperDown", { gain: 0.8 });
      if (step === waitsAt && !pressed) {
        // the last card of the night waits, written and not yet sent: nothing moves on until he sends it
        setMood(null);
        return stopAll;
      }
      const sending = step === waitsAt;
      const beat = sending ? SEND_BEAT : 0;
      const timing = timingOf(shot, takes);
      underNarrator(true);
      setMood(look ? null : step >= turn ? "dread" : null);
      voices.push(say(shot, beat + timing.lead, takes));
      for (const cue of shot.cues ?? []) later(() => voices.push(playCue(cue)), cue.at);
      if (sending) {
        // going out, not coming in; the stamp lands; nine floors up, a latch lifts
        if (!shot.cues?.some((cue) => cue.sound === "ping")) voices.push(playCue({ at: 0, sound: "ping" }));
        later(() => {
          sfx("stamp");
          impact(0.5);
          haptic(30);
        }, 0.3);
        later(() => voices.push(playCue({ at: 0, sound: "latch" })), 1.1);
      }
      // the picture the shot cuts to lands once its line is said
      if (look && shot.then) later(() => sfx("paperDown", { gain: 0.8 }), beat + timing.spoken);
      if (shot.enter === "slam" && !look) impact(0.4);
      later(() => setStep((at) => (at === step ? at + 1 : at)), beat + shotLength(shot, step, timing, look));
    } else if (!look) {
      // the music stops dead, a breath is held in the silence, and the title lands on the hit
      ambience.current?.stop(0.3);
      underNarrator(false);
      setMood("silence");
      titleSting.current = playTitleSting(low);
      const { hit } = titleSting.current;
      later(() => {
        setLanded(true);
        impact(1);
        haptic([30, 40, 70]);
      }, hit);
      later(finish, hit + TITLE_HOLD);
    } else {
      // the hand-over: the voices are done, and it waits for the player
      underNarrator(false);
      setMood(null);
    }
    return stopAll;
  }, [step, pressed, still, act, shots, end, takes, turn, low, finish, openingFor, plate, waitsAt]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        skip();
      } else if (event.key === " ") {
        const target = event.target as Element | null;
        if (!target?.closest?.(".cine__send, .cine__begin, .after-hand button")) event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [skip]);

  const label = `${actLabel(scenario)}: ${scenario.title}. ${isAfter ? "After the call." : "Opening scene."}`;
  const skipButton = (
    <button className="cine__skip" {...skipButtonProps(skip)}>
      Skip <kbd>Esc</kbd>
    </button>
  );

  if (still) {
    return (
      <div ref={rootRef} className="cine cine--still" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        {skipButton}
        {stillOpening ? (
          <div className="cine__opening cine__opening--still">{opening}</div>
        ) : (
          <div className="cine__static">
            <p className="cine__title-act">{actLabel(scenario)}</p>
            <h1 className="cine__title-name">{scenario.title}</h1>
            {shots.map((shot) => {
              const voice = voiceOf(shot);
              const url = shot.image ? img(shot.image) : undefined;
              return (
                <figure key={shot.id} className={`cine__static-shot cine__static-shot--${voice}`}>
                  {url && <span className="cine__static-still" style={{ backgroundImage: `url(${url})` }} aria-hidden="true" />}
                  <figcaption className="cine__static-line">
                    <Label voice={voice} />
                    {shot.aside && <span className="cine__aside">{shot.aside}</span>}
                    {shot.line}
                  </figcaption>
                  {shot.pops?.map((pop, index) => <PopCard key={index} pop={pop} words={{}} delay={0} />)}
                </figure>
              );
            })}
            <button type="button" className="cine__begin" onKeyDown={preventRepeat} onClick={finish}>
              Take the call
            </button>
          </div>
        )}
      </div>
    );
  }

  const inShots = step >= 0 && step < end;
  const shot = inShots ? shots[step] : null;
  const waiting = shot !== null && step === waitsAt && !pressed;
  const sending = shot !== null && step === waitsAt && pressed;
  const offset = sending ? SEND_BEAT : 0;
  const timing = shot ? timingOf(shot, takes) : null;
  const phase = step < 0 ? (opening !== undefined ? "opening" : "stamp") : inShots ? "shots" : isAfter ? "end" : "title";
  const announce = (
    <p className="sr-only" aria-live="polite">
      {shot && !waiting ? spokenText(shot) : ""}
    </p>
  );
  const ticks = (
    <div className="cine__ticks" aria-hidden="true">
      {shots.map((item, index) => (
        <span key={item.id} className="cine__tick">
          {index < step && <span className="cine__tick-fill cine__tick-fill--full" />}
          {index === step && timing && !waiting && (
            <span
              className="cine__tick-fill cine__tick-fill--run"
              style={{ animationDuration: `${offset + shotLength(item, index, timing, after)}s`, animationDelay: "0s" }}
            />
          )}
        </span>
      ))}
    </div>
  );

  if (after) {
    const words: CardWords = { clue: after.clue, cc: after.cc };
    // the prints on the surface: each shot's picture, and the picture a shot cuts to once its line is said
    const dealt: Dealt[] = [];
    if (step >= 0) {
      shots.forEach((item, place) => {
        if (place > Math.min(step, end - 1)) return;
        const current = place === step;
        if (item.image) dealt.push({ key: item.id, shot: item, place, slot: item.image, current });
        if (item.then) {
          const enter = current ? (timing && !waiting ? offset + timing.spoken : -1) : undefined;
          // not yet dealt while the card waits to be sent
          if (enter !== -1) dealt.push({ key: `${item.id}-then`, shot: item, place: place + 1, slot: item.then, current: false, enter });
        }
      });
    }
    const shown = dealt.slice(-3);
    // a print still to be dealt lands on top, and pushes nothing down before it does
    const lying = shown.filter((print) => print.enter === undefined);
    const depthOf = (print: Dealt) => (print.enter === undefined ? lying.length - 1 - lying.indexOf(print) : 0);
    // the shot's stamp lands with its "stamp" sound, else as the voice begins
    const stampCue = shot?.cues?.find((cue) => cue.sound === "stamp");
    const stampAt = shot && timing ? (stampCue ? offset + stampCue.at : offset + timing.lead) : 0;
    const fromCall = shot && timing ? after.live?.(shot, step) : null;
    const liveAt = shot && timing ? offset + Math.min(4.8, timing.spoken) : 0;
    const send = shot?.send;
    const isSendCard = (pop: Pop) => Boolean(send) && pop.kind === "invite";
    return (
      <div
        ref={rootRef}
        className={`cine cine--after cine--${phase}${calm ? " cine--calm" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
      >
        <div
          className="cine__desk"
          aria-hidden="true"
          style={after.surface && img(after.surface) ? { backgroundImage: `url(${img(after.surface)})` } : undefined}
        />
        {phase === "opening" && <div className="cine__opening">{opening}</div>}
        <div className="cine__stage">
          <div className="cine__deal" aria-hidden="true">
            {shown.map((print) => {
              const drawn = after.picture?.(print.slot) ?? null;
              return (
                <Print
                  key={print.key}
                  shot={print.shot}
                  slot={print.slot}
                  place={print.place}
                  depth={depthOf(print)}
                  drawn={drawn}
                  enter={print.enter}
                  stampAt={print.current ? stampAt : undefined}
                />
              );
            })}
          </div>
          {shot && timing && (
            <div key={shot.id} className="cine__side" tabIndex={shot.pops?.some((pop) => pop.clue) ? 0 : undefined}>
              {waiting && send && <p className="cine__hand">{send.over}</p>}
              {shot.pops?.map((pop, index) => (
                <PopCard
                  key={index}
                  pop={pop}
                  words={words}
                  // The card to send is there from the start. Other cards land on their authored cue.
                  delay={isSendCard(pop) ? 0 : offset + pop.at}
                  stamp={sending && isSendCard(pop) ? send?.stamp : undefined}
                />
              ))}
              {waiting && send && (
                <button
                  type="button"
                  className="cine__send"
                  autoFocus
                  onKeyDown={preventRepeat}
                  onClick={(event) => {
                    event.stopPropagation();
                    setPressed(true);
                  }}
                >
                  {send.button}
                </button>
              )}
              {sending && send && <p className="cine__house">{send.after}</p>}
              {fromCall && (
                <div className="cine__live" style={{ animationDelay: `${liveAt.toFixed(2)}s` }}>
                  {fromCall.node}
                </div>
              )}
            </div>
          )}
          {shot && timing && !waiting && (shot.line || shot.aside) && (
            <div key={`${shot.id}-words`} className={`cine__lower cine__lower--after cine__lower--${voiceOf(shot)}`}>
              <Caption shot={shot} timing={timing} offset={offset} />
            </div>
          )}
        </div>
        {phase === "end" && <div className="cine__end">{after.end}</div>}
        <header className="cine__hud">{ticks}</header>
        {phase !== "end" && skipButton}
        {announce}
      </div>
    );
  }

  const page = pageAt(shots, Math.min(step, end - 1));
  const voice = shot ? voiceOf(shot) : "inner";

  return (
    <div
      ref={rootRef}
      className={`cine cine--${phase}`}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
    >
      <div className="cine__screen" aria-hidden="true">
        {step >= 0 && page.under && (
          <div key={page.under.id} className="cine__plate">
            <Picture shot={page.under} seconds={timingOf(page.under).total} />
          </div>
        )}
        {step >= 0 && page.plate && (
          <div key={page.plate.id} className={`cine__plate cine__enter--${page.plate.enter ?? "cut"}`}>
            <Picture shot={page.plate} seconds={timingOf(page.plate).total} />
          </div>
        )}
        <div className="cine__shade" />
        {step >= 0 &&
          page.panels.map((panel) => (
            <div
              key={panel.id}
              className={`cine__panel cine__panel--${panel.layout === "tall" ? "tall" : (panel.slot ?? "a")} cine__enter--${panel.enter ?? "cut"}${
                panel.fx?.includes("shake") ? " cine__panel--shake" : ""
              }${shot && panel.id !== shot.id && shot.image ? " is-old" : ""}`}
            >
              <div className="cine__frame">
                <Picture shot={panel} seconds={timingOf(panel).total} />
              </div>
            </div>
          ))}
        <div className="cine__grain" />
        <div className="cine__bar cine__bar--top" />
        <div className="cine__bar cine__bar--bottom" />
      </div>

      {phase === "opening" && <div className="cine__opening">{opening}</div>}

      {phase === "stamp" && (
        <div className="cine__stamp" aria-hidden="true">
          <span className="cine__stamp-place">Hotel Alibi · {actLabel(scenario)}</span>
          <span className="cine__stamp-time">
            {scenario.timeLabel.slice(0, typed)}
            <i className="cine__caret" />
          </span>
        </div>
      )}

      {phase === "title" && (
        <div className={`cine__title${landed ? " is-landed" : ""}`}>
          {landed && (
            <>
              <p className="cine__title-act">{actLabel(scenario)}</p>
              <h1 className="cine__title-name">{scenario.title}</h1>
              <span className="cine__title-rule" aria-hidden="true" />
            </>
          )}
        </div>
      )}

      {phase === "shots" && corner && (
        <div className="cine__corner" aria-hidden="true">
          {corner(shot?.room)}
        </div>
      )}

      <header className="cine__hud">
        {ticks}
        <span className="slate">
          <span className="slate__rec" /> REC <i /> {scenario.timeLabel}
        </span>
      </header>
      {skipButton}

      {shot && timing && (
        <div key={shot.id} className={`cine__lower cine__lower--${voice}`}>
          {shot.pops?.map((pop, index) => <PopCard key={index} pop={pop} words={{}} delay={pop.at} />)}
          {(shot.line || shot.aside) && <Caption shot={shot} timing={timing} offset={0} />}
        </div>
      )}
      {announce}
    </div>
  );
}

/**
 * How long a shot stays up. A film's shot: its timing. After a win, a shot
 * that carries words from this call holds on after its voice: the silence,
 * then long enough to read them; a shot that cuts to a second picture holds
 * on that one too.
 */
function shotLength(shot: Shot, index: number, timing: Timing, look: AfterLook | undefined): number {
  if (!look) return timing.total;
  const hasCards = Boolean(
    look.live?.(shot, index) ||
    shot.pops?.some((pop) => (pop.clue && Boolean(look.clue)) || (!shot.send && pop.cc && Boolean(look.cc?.length))),
  );
  const hold = Math.max(
    hasCards ? AFTER_CARD_HOLD : 0,
    shot.then ? GAP + THEN_HOLD : 0,
  );
  return hold > 0 ? Math.max(timing.total, timing.spoken + hold) : timing.total;
}

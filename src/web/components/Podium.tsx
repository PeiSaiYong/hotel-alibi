import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import type { DeskArtifactView, PublicScenarioView, SessionStateResponse } from "../../shared/contracts";
import {
  CHIP,
  HEADER,
  headerLine,
  isHotel,
  marginNote,
  READ_LABEL,
  TAG,
  type Marks,
} from "../lib/copy";
import { setSound } from "../audio/core";
import { useSpeaking } from "../audio/react";
import { useSound } from "../audio/useSound";
import { usePrefersReducedMotion } from "../lib/fx";
import type { Progress } from "../lib/storage";
import { CallFrame } from "./CallFrame";
import { Coach } from "./Coach";
import { preventRepeat } from "./Cutscene";
import { DeskChits } from "./DeskChits";
import { HotelPanel } from "./HotelPanel";
import { IconClose, IconExit, IconMore, IconMute, IconSound } from "./Icons";
import { Inspect } from "./Inspect";
import { JobPlates } from "./JobPlates";
import { useLineState } from "./LineUnit";
import { houseLines, Notepad } from "./Notepad";
import { Transcript, type TranscriptHandle } from "./Transcript";

/** What lies around the call, opened as a sheet where there is no room to lay it beside the call. */
type Sheet = "papers" | "book";

/** One act's level, as the house plan's data has it (contracts 13.1 and 20.10). */
interface ActLevel {
  level: number;
  /** My working place on this level. */
  mine: string;
  /** The storey's printed name. */
  label?: string;
}

interface PlanData {
  LEVELS?: Readonly<Record<string, ActLevel>>;
  levelFor?: (scenarioId: string) => ActLevel | undefined;
}

/**
 * The house plan's data, when the plan is in the build. Until it is, the header keeps today's line and
 * today's ACTS button, and the frame has no lamps: nothing claims a plan that is not there.
 */
const PLAN: PlanData | undefined = Object.values(import.meta.glob<PlanData>("../plan/data.ts", { eager: true }))[0];

/** The level line's two forms: whole ("ACT 3 OF 5 · storey · my place · time") and, for a phone, act and storey. */
function levelLine(scenario: PublicScenarioView, level: ActLevel | undefined): { full: string; short: string } {
  const line = headerLine(scenario);
  if (!level?.label) return { full: line, short: line };
  // the act's own words, then the storey and my place as the plan names them, then the time and the guest's place
  const at = line.indexOf(" · ");
  const act = at < 0 ? line : line.slice(0, at);
  const rest = at < 0 ? "" : line.slice(at + 3);
  return {
    // the time label already names the storey ("10:05 PM · SIXTH FLOOR · BOOTH 1"), so it is not said twice
    full: [act, level.mine, rest].filter(Boolean).join(" · "),
    short: `${act} · ${level.label}`,
  };
}

/** A floor plan, small: the house plan's button. Drawn here, as only this screen uses it. */
function IconPlan() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3.5" y="4.5" width="17" height="15" rx="1" />
      <path d="M3.5 11h7v8.5M10.5 4.5V8M14 11h6.5M14 11v3.5" />
    </svg>
  );
}

interface PodiumProps {
  state: SessionStateResponse;
  /** What each reply changed, as the API reported it at the time. */
  marks: Marks;
  inspected: string[];
  /** The five acts of the story, for the trail. */
  acts?: PublicScenarioView[];
  /** Saved wins, for the trail. */
  progress?: Progress;
  pending: boolean;
  pendingText: string | null;
  freshFrom: number;
  /** The who's-who card on its own, opened from the face in the call frame. */
  card?: ReactNode;
  foot: (onHeightDelta: (delta: number) => void) => ReactNode;
  onContinueEndedCall: () => void;
  onInspect: (artifactId: string) => void;
  onOpenBoard: () => void;
  onOpenMenu: () => void;
  bonusHint: boolean;
  /** Back out to the home page. The call is kept. */
  onExit: () => void;
}

const NO_ARTIFACTS: DeskArtifactView[] = [];

/** The room on show is always the live call's now: there is no other room to come back from. */
/** What the room is doing, for the play screen's own data-voice. */
type Voice = "idle" | "speaking" | "thinking" | "dead";

/** Pressing Send keeps the keyboard where it is, so nothing on a phone moves under the finger. */
const keepFocus = (event: MouseEvent) => {
  if ((event.target as Element).closest(".composer__send")) event.preventDefault();
};

/**
 * Sound on or off, in the header. The same switch as SoundSwitch.tsx, which the home page and the menu keep:
 * this one carries a name tag and a caption, and is a filled brass plate while the sound is on.
 */
function RailSound() {
  const { on } = useSound();
  return (
    <button
      type="button"
      className={`iconbtn iconbtn--sound touch-control touch-switch${on ? " is-on" : ""}`}
      aria-pressed={on}
      aria-label={on ? "Sound is on. Turn it off." : "Sound is off. Turn it on."}
      data-tag={on ? TAG.soundOff : TAG.soundOn}
      data-sfx="none"
      onClick={() => {
        setSound({ on: !on });
        // sound coming back on is heard: one touch of the service bell
        if (!on) void import("../audio/sfx").then(({ sfx }) => sfx("bell", { gain: 0.8 })).catch(() => undefined);
      }}
    >
      {on ? <IconSound /> : <IconMute />}
      <span className="touch-cap">{HEADER.captions.sound}</span>
    </button>
  );
}

export function Podium({
  state,
  marks,
  inspected,
  acts,
  progress,
  pending,
  pendingText,
  freshFrom,
  card,
  foot,
  onContinueEndedCall,
  onInspect,
  onOpenBoard,
  onOpenMenu,
  onExit,
  bonusHint,
}: PodiumProps) {
  const { scenario } = state;
  const reduced = usePrefersReducedMotion();
  const hotel = isHotel(scenario);
  const live = state.outcome === "in_progress";
  const lockedOut = state.outcome === "suspicion_lockdown";
  const artifacts = scenario.deskArtifacts ?? NO_ARTIFACTS;
  const house = useMemo(() => houseLines(state, marks), [state, marks]);
  const line = useLineState({ state, marks, pending, freshFrom });
  // the practice call has no level: no storey in its line and no lamps, but the plan's button all the same
  const planBuilt = Boolean(PLAN?.levelFor);
  const level = PLAN?.levelFor?.(scenario.id);
  const levels = PLAN?.LEVELS ? Object.keys(PLAN.LEVELS).length : 5;
  const words = levelLine(scenario, level);

  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [heldId, setHeldId] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [keys, setKeys] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const transcript = useRef<TranscriptHandle>(null);
  const onHeightDelta = useCallback(() => transcript.current?.pinIfFollowing(), []);
  const opener = useRef<HTMLElement | null>(null);
  const sheetOpener = useRef<HTMLElement | null>(null);

  // The far end "speaks" for a moment whenever a new reply lands.
  const lastTurn = state.turns[state.turns.length - 1];
  useEffect(() => {
    if (state.turns.length <= freshFrom || lastTurn?.role !== "assistant") return;
    setSpeaking(true);
    const id = window.setTimeout(() => setSpeaking(false), 2600);
    return () => window.clearTimeout(id);
  }, [state.turns.length, freshFrom, lastTurn?.role]);

  useEffect(() => {
    setHeldId(null);
    setSheet(null);
  }, [state.sessionId]);

  // The room also hums for as long as the recorded opening line is actually being spoken.
  const aloud = useSpeaking() === scenario.id;
  const voice: Voice = lockedOut ? "dead" : pending ? "thinking" : speaking || aloud ? "speaking" : "idle";

  const note = marginNote(scenario, {
    live,
    bookingDone: state.publicTaskCompletedSoFar,
    secretDone: state.secretSecuredSoFar,
    turnsRemaining: state.turnsRemaining,
    tier: state.suspicion.enabled ? state.suspicion.tier : null,
  });

  const closeSheet = useCallback(() => {
    setSheet(null);
    const back = sheetOpener.current;
    sheetOpener.current = null;
    if (back?.isConnected) back.focus({ preventScroll: true });
  }, []);

  const toggleSheet = (which: Sheet, from: HTMLElement) => {
    if (sheet === which) {
      closeSheet();
      return;
    }
    sheetOpener.current = from;
    setSheet(which);
    // the keyboard goes with it, to the sheet's own way out
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>("#call-right .call-close")?.focus({ preventScroll: true });
    });
  };

  useEffect(() => {
    if (!sheet) return;
    const desktop = window.matchMedia("(min-width: 960px)");
    desktop.addEventListener("change", closeSheet);
    return () => desktop.removeEventListener("change", closeSheet);
  }, [sheet, closeSheet]);

  // Escape puts a sheet away, unless a paper is held up over it: the paper goes first.
  useEffect(() => {
    if (!sheet || heldId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closeSheet();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sheet, heldId, closeSheet]);

  // On a phone, while the keyboard is up: the plates and chips fold away, and the screen
  // takes the height the keyboard leaves, so the frame stays at the top and the box just over the keys.
  // Restore the rows as the composer unmounts. Waiting for focusout can shrink the transcript after it pins.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const finger = window.matchMedia("(pointer: coarse)");
    const viewport = window.visualViewport;
    let up = false;
    const fit = () => {
      if (up && viewport) {
        root.style.setProperty("--call-vh", `${Math.round(viewport.height)}px`);
        root.style.setProperty("--call-vy", `${Math.round(viewport.offsetTop)}px`);
      } else {
        root.style.removeProperty("--call-vh");
        root.style.removeProperty("--call-vy");
      }
    };
    const set = (next: boolean) => {
      if (next === up) return;
      up = next;
      setKeys(next);
      fit();
    };
    const onFocusIn = (event: FocusEvent) => set(event.target instanceof HTMLTextAreaElement && finger.matches);
    const onFocusOut = (event: FocusEvent) => {
      if (event.target instanceof HTMLTextAreaElement) set(false);
    };
    root.addEventListener("focusin", onFocusIn);
    root.addEventListener("focusout", onFocusOut);
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    return () => {
      root.removeEventListener("focusin", onFocusIn);
      root.removeEventListener("focusout", onFocusOut);
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
    };
  }, []);

  const seek = useCallback(
    (to: number) => {
      setSheet(null);
      window.requestAnimationFrame(() => {
        const target = document.getElementById(`line-${to}`);
        if (!target) return;
        target.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
        target.classList.remove("is-sought");
        void target.offsetWidth;
        target.classList.add("is-sought");
      });
    },
    [reduced]
  );

  const hold = useCallback(
    (artifact: DeskArtifactView) => {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setHeldId(artifact.id);
      onInspect(artifact.id);
    },
    [onInspect]
  );

  /** "All the papers": the first one not yet read rises, and the rest follow it in turn. */
  const openPapers = useCallback(() => {
    const first = artifacts.find((artifact) => !inspected.includes(artifact.id)) ?? artifacts[0];
    if (first) hold(first);
  }, [artifacts, inspected, hold]);

  const putBack = useCallback(() => {
    setHeldId(null);
    opener.current?.focus({ preventScroll: true });
  }, []);

  const held = heldId ? artifacts.find((artifact) => artifact.id === heldId) ?? null : null;
  const read = artifacts.filter((artifact) => inspected.includes(artifact.id)).length;

  const chip = (which: Sheet, word: string, count: string | null, controls: string) => (
    <button
      type="button"
      className={`call-chip touch-control${sheet === which ? " is-on" : ""}`}
      aria-expanded={sheet === which}
      aria-controls={controls}
      data-sfx="tab"
      data-coach={which === "book" ? "book" : undefined}
      onClick={(event) => toggleSheet(which, event.currentTarget)}
    >
      <span>{word}</span>
      {count !== null && <small>{count}</small>}
    </button>
  );

  const close = (
    <button type="button" className="call-close iconbtn touch-control" onClick={closeSheet} aria-label="Close" data-tag="Close">
      <IconClose />
    </button>
  );

  return (
    <div
      ref={rootRef}
      className={`podium${hotel ? "" : " is-practice"}`}
      data-pane={sheet ?? "line"}
      data-voice={voice}
      data-keys={live && keys ? "open" : undefined}
      onMouseDown={keepFocus}
    >
      {/* The act's own place behind the header: scenery only, on every width. */}
      {hotel && (
        <HotelPanel scenario={scenario} tier={state.suspicion.enabled ? state.suspicion.tier : null} line={line} />
      )}
      {/* Plain words: which act, when and where, and its title. None of it can be pressed. */}
      <header className="rail" inert={!!sheet}>
        <span className="rail__crest" aria-hidden="true">
          {hotel ? (
            <svg viewBox="0 0 44 54" width="22" height="27" fill="none" stroke="currentColor" strokeWidth="1.75">
              <path d="M22 2 34 14 22 26 10 14Z" />
              <path d="M22 7.5 28.5 14 22 20.5 15.5 14Z" />
              <path d="M22 26v25m-3-21h6m-6 3h6m-3 8h7v4h-4v3h4v3h-7" strokeWidth="2.1" />
              <path d="M12 6 4 14l12 12M32 6l8 8-12 12M1 19l12 12m30-12L31 31" strokeWidth="1.3" />
              <path d="m22 11 3 3-3 3-3-3Z" stroke="none" fill="currentColor" />
            </svg>
          ) : (
            "P"
          )}
        </span>
        <div className="rail__names">
          <p className="rank-line">
            {words.full === words.short ? (
              words.full
            ) : (
              <>
                <span className="rank-line__full">{words.full}</span>
                <span className="rank-line__short" aria-hidden="true">
                  {words.short}
                </span>
              </>
            )}
          </p>
          <p className="rank-title">{scenario.title}</p>
        </div>

        <div className="rail__tools">
          {planBuilt ? (
            // the house plan: where I am, where the guest is, and every act's floor
            <button
              type="button"
              className="rail__act rank-plan touch-control"
              onClick={onOpenBoard}
              aria-label={TAG.housePlan}
              data-tag={TAG.housePlan}
            >
              <IconPlan />
              <span className="touch-word">{HEADER.housePlan}</span>
              <span className="touch-cap">{HEADER.captions.plan}</span>
            </button>
          ) : (
            // until the house plan is built this opens the Case Board: the one place the acts are listed
            <button
              type="button"
              className="rail__act touch-control"
              onClick={onOpenBoard}
              aria-label={TAG.switchAct}
              data-tag={TAG.switchAct}
            >
              {HEADER.acts}
            </button>
          )}
          <RailSound />
          <button
            type="button"
            className="iconbtn touch-control"
            onClick={onOpenMenu}
            aria-label="More: sound, reset, reveal"
            data-tag={TAG.menu}
          >
            <IconMore />
            <span className="touch-cap">{HEADER.captions.menu}</span>
          </button>
          <button
            type="button"
            className="iconbtn iconbtn--exit touch-control"
            onClick={onExit}
            aria-label={TAG.leave}
            data-tag={TAG.leave}
          >
            <IconExit />
            <span className="touch-cap">{HEADER.captions.leave}</span>
          </button>
        </div>
      </header>

      <div className="call-floor">
        <main className="call-main" inert={!!sheet}>
          <CallFrame
            scenario={scenario}
            state={state}
            line={line}
            marks={marks}
            pending={pending}
            card={card}
            freshFrom={freshFrom}
            onSeek={seek}
            lamps={level ? { lit: level.level, of: levels } : undefined}
          />
          <JobPlates state={state} />

          <div className="call-chips" role="group" aria-label="Around the call">
            {chip("book", CHIP.book, scenario.levelNumber === 5 && bonusHint ? "Bonus hint" : null, "call-right")}
            {artifacts.length > 0 && chip("papers", CHIP.papers, `${read}/${artifacts.length}`, "call-right")}
          </div>

          <Transcript
            ref={transcript}
            state={state}
            marks={marks}
            pendingText={pendingText}
            pending={pending}
            freshFrom={freshFrom}
          />

          {/* On small screens, show the call status here when there is no reply feedback. */}
          <div className="call-read">
            <p className="call-read__label">{READ_LABEL}</p>
            <Coach state={state} marks={marks} pending={pending} />
            {note && <p className="call-read__note">{note}</p>}
          </div>

          <div className="call-reply">
            <div className="line__foot">
              {live ? foot(onHeightDelta) : (
                <div className="call-closed">
                  <p role="status">
                    {state.outcome === "player_win_disclosure" ? "Secret uncovered" : "Call ended"} - read the reply, then continue when ready.
                  </p>
                  <button type="button" className="call-closed__next" onKeyDown={preventRepeat} onClick={onContinueEndedCall}>Next -&gt;</button>
                </div>
              )}
            </div>
          </div>
        </main>

        <aside id="call-right" className="call-around call-around--right" aria-label="Player guide and clues">
          <div className="call-around__head">{close}</div>
          <div className="call-book">
            <Notepad
              hotel={hotel}
              note={note}
              onSeek={seek}
              scenario={scenario}
              bonusHint={bonusHint}
              house={house}
              acts={acts}
              progress={progress}
            />
          </div>
          {artifacts.length > 0 && (
            <div className="call-papers">
              <DeskChits artifacts={artifacts} inspected={inspected} hotel={hotel} onPick={hold} onOpenDesk={openPapers} />
            </div>
          )}
        </aside>
      </div>

      <AnimatePresence>
        {held && <Inspect key={held.id} artifact={held} hotel={hotel} floor papers={artifacts} onRead={onInspect} onClose={putBack} />}
      </AnimatePresence>
    </div>
  );
}

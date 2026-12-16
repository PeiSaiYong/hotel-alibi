import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type {
  PublicScenarioView,
  SessionStateResponse,
  SuspicionStateView,
  SuspicionTier,
} from "../../shared/contracts";
import { useSpeaking } from "../audio/react";
import { PAPER, STATE_WORD, TAG, WHOS_WHO, type CallState, type Marks } from "../lib/copy";
import { faceFor } from "../lib/images";
import { useRevealing } from "../lib/reveal";
import { useDialog } from "../lib/useDialog";
import { AI_MARK_ON, AiMark } from "./AiMark";
import { monogramOf } from "./Medallion";

/**
 * What the assistant on the line is doing, as the brass line unit shows it.
 * Suspicion is not a state of its own: it colours the light of any state, and
 * above "calm" it turns "listening" into "rattled".
 */
export type LineState =
  /** No call is connected, or the call is over. Bare engraving, lamp dark. */
  | "off"
  /** Waiting for me to speak. */
  | "listening"
  /** Choosing its words, speaking its opening line, or a reply being written out. */
  | "answering"
  /** Listening, with its suspicion up. */
  | "rattled"
  /** It has just let the secret out: a hold of one second. */
  | "slipped"
  /** It hung up. */
  | "dead";

export interface LineInput {
  state: SessionStateResponse;
  /** What each reply changed, keyed by its index in `state.turns`. */
  marks: Marks;
  /** A reply is on its way. */
  pending: boolean;
  /** Replies at or after this transcript index have only just arrived. */
  freshFrom: number;
}

/** How long the line stays "slipped" after the reply that let the secret out. */
const SLIP_HOLD_MS = 1000;

/**
 * The state of the line, worked out once by the play screen and handed to
 * every part that shows it (the line unit, the hotel panel, the plan chip).
 *
 * Two states need a clock. "answering" also holds while the opening line is
 * being spoken, and for as long as a reply's words are still arriving
 * (lib/reveal.ts). "slipped" holds for one second from the moment the last
 * word of the reply that secured the secret has landed, whatever came of the
 * call, and only for a reply that arrived in front of the player: a call
 * restored after a reload does not slip again.
 */
export function useLineState({ state, marks, pending, freshFrom }: LineInput): LineState {
  const speaking = useSpeaking() === state.scenario.id;
  const revealing = useRevealing();

  // The newest reply, if it is the one that let the secret out and it has only just arrived.
  const last = state.turns.length - 1;
  const slip =
    last >= freshFrom && state.turns[last]?.role === "assistant" && marks[last]?.secret === true
      ? `${state.sessionId}:${last}`
      : null;
  // The slip whose one-second hold is over. The hold begins when its last word has landed.
  const [held, setHeld] = useState<string | null>(null);
  useEffect(() => {
    if (!slip || held === slip || revealing) return;
    const id = window.setTimeout(() => setHeld(slip), SLIP_HOLD_MS);
    return () => window.clearTimeout(id);
  }, [slip, held, revealing]);

  if (state.outcome === "suspicion_lockdown") return "dead";
  // Its words are still arriving: what the reply did is shown when the last one lands.
  if (revealing || speaking) return "answering";
  if (slip && held !== slip) return "slipped";
  if (state.outcome !== "in_progress") return "off";
  if (pending) return "answering";
  if (state.suspicion.enabled && state.suspicion.tier !== "calm") return "rattled";
  return "listening";
}

/**
 * What the drawn face is doing with its light. One for each state word of the
 * call frame that the face can tell apart.
 */
export type FaceLight = Exclude<CallState, "reworded">;

function lightOf(line: LineState, tier: SuspicionTier, voiced: boolean, ringing: boolean): FaceLight {
  if (line === "dead") return "cut";
  if (line === "slipped") return "slipped";
  if (line === "off") return "closed";
  if (ringing) return "ringing";
  if (line === "answering") return voiced ? "answering" : "choosing";
  if (line === "rattled") return tier === "calm" || tier === "wary" ? "wary" : "onEdge";
  return "listening";
}

/** What the face on the line is showing, for the "On your line" card opened from it. */
export interface LiveLight {
  light: FaceLight;
  tier: SuspicionTier;
}

const LiveLightContext = createContext<LiveLight | null>(null);

/**
 * The light of the face the card was opened from, kept live while the card is
 * open. Null where the card is shown anywhere else.
 */
export function useLiveLight(): LiveLight | null {
  return useContext(LiveLightContext);
}

/**
 * The face's name for a screen reader: "Vesper's assistant, an AI. Listening."
 * A name whose own last word is "AI" is not given a second one.
 */
function spokenName(handle: string, light: FaceLight): string {
  const who = AI_MARK_ON && !/\sAI$/.test(handle) ? `${handle}, an AI` : handle;
  const word = STATE_WORD[light];
  return `${who}. ${word.charAt(0)}${word.slice(1).toLowerCase()}.`;
}

interface LineFaceProps {
  scenario: PublicScenarioView;
  light: FaceLight;
  /** The suspicion tier, for the colour of the light. */
  tier: SuspicionTier;
  /** Width of the oval window in CSS pixels. Left out, the stylesheet decides (76, and less on a phone). */
  width?: number;
}

/**
 * The oval window of the line unit: the assistant's drawing, lit from within,
 * with the "AI" hallmark struck into its rim. The drawing is black line on a
 * clear ground and is used as a mask, so the light is added here and one
 * picture serves every state. No drawing: a monogram. Never a photograph.
 */
export function LineFace({ scenario, light, tier, width }: LineFaceProps): ReactNode {
  const face = faceFor(scenario.id);
  const style = {
    ...(width ? { "--unit-w": `${width}px` } : null),
    ...(face ? { "--unit-src": `url("${face}")` } : null),
  } as CSSProperties;
  return (
    <span className="unit-window" data-light={light} data-tier={tier} style={style}>
      <span className="unit-glass">
        {face ? <span className="unit-face" /> : <span className="unit-mono">{monogramOf(scenario)}</span>}
        <span className="unit-voice">
          <i />
          <i />
          <i />
          <i />
          <i />
        </span>
      </span>
      <span className="unit-hall">
        <AiMark />
      </span>
    </span>
  );
}

/** The "On your line" card, lifted to the middle of the screen. On a phone it is a sheet from the bottom. */
function CardSheet({ card, onClose }: { card: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, onClose);
  return createPortal(
    <div
      className="unit-scrim"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={ref} className="unit-sheet" role="dialog" aria-modal="true" aria-label={WHOS_WHO.onYourLine} tabIndex={-1}>
        {card}
        <button type="button" className="unit-back touch-control" data-autofocus onClick={onClose}>
          {PAPER.putBack}
        </button>
      </div>
    </div>,
    document.body
  );
}

export interface LineUnitProps {
  scenario: PublicScenarioView;
  line: LineState;
  /** The suspicion reading, for the colour of the light. */
  suspicion: SuspicionStateView;
  /** The who's-who card, opened from the drawn face. App.tsx builds it; the play screen passes it on. */
  card?: ReactNode;
  /** The line is still ringing: the face is a bare engraving until it answers. */
  ringing?: boolean;
  /** Width of the oval window in CSS pixels. Left out: 76, and 56 on a phone. */
  width?: number;
}

/**
 * The assistant on the line: its drawn face in the oval window of the brass
 * line unit, lit to show what it is doing. Pressing the face opens the
 * "On your line" card.
 *
 * It draws the face and nothing beside it. The name, whom it speaks for and
 * the state word are printed by the call frame around it; here they are in
 * the face's own name, for a screen reader. Its rules live in
 * styles/lineunit.css.
 */
export function LineUnit({ scenario, line, suspicion, card, ringing = false, width }: LineUnitProps): ReactNode {
  // Words are heard while the opening line is spoken, and while a reply's words arrive.
  const speaking = useSpeaking() === scenario.id;
  const revealing = useRevealing();
  const voiced = speaking || revealing;
  const [open, setOpen] = useState(false);
  // A new call closes the card of the last one.
  useEffect(() => setOpen(false), [scenario.id]);

  const tier: SuspicionTier = suspicion.enabled ? suspicion.tier : "calm";
  // Lit in full only while words are heard; while it is choosing them, a slow shimmer.
  const light = lightOf(line, tier, voiced, ringing);
  const live = useMemo<LiveLight>(() => ({ light, tier }), [light, tier]);
  const name = spokenName(scenario.guestHandle, light);
  const face = <LineFace scenario={scenario} light={light} tier={tier} width={width} />;

  return (
    <span className="unit-line" data-coach="line" data-line={line}>
      {card ? (
        <button
          type="button"
          className="unit-press touch-object touch-reach"
          aria-label={`${name} ${TAG.face}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-tag={TAG.face}
          onClick={() => setOpen(true)}
        >
          {face}
        </button>
      ) : (
        <span className="unit-press" role="img" aria-label={name}>
          {face}
        </span>
      )}
      {open && card && (
        <LiveLightContext.Provider value={live}>
          <CardSheet card={card} onClose={() => setOpen(false)} />
        </LiveLightContext.Provider>
      )}
    </span>
  );
}

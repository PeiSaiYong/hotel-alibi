import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as KeyPress,
  type MouseEvent as PressEvent,
} from "react";
import { motion, useReducedMotion, type PanInfo } from "motion/react";
import type { DeskArtifactView } from "../../shared/contracts";
import { PAPER, PAPER_FACTS } from "../lib/copy";
import { useDialog } from "../lib/useDialog";
import { ArtifactFace } from "./Artifact";
import { IconChevron, IconClose } from "./Icons";

interface InspectProps {
  artifact: DeskArtifactView;
  hotel: boolean;
  /** Held up at the podium rather than inside the case file. */
  floor?: boolean;
  /**
   * Every paper on the desk, in the desk's order, so the player can turn to the
   * next one without putting this one back: "1 of 3", the arrows, the arrow keys
   * and, on a phone, a swipe sideways. The paper opened with gives the index.
   * With one paper, or none, there is nothing to turn to.
   */
  papers?: readonly DeskArtifactView[];
  /** A paper turned to is read, just as if it had been picked up from the desk. */
  onRead?: (artifactId: string) => void;
  onClose: () => void;
}

/** Which paper is in hand, whether it shares its place on the desk, and which way it was turned to (0: picked up). */
interface InHand {
  at: number;
  shared: boolean;
  step: -1 | 0 | 1;
}

/** The paper that was in hand, drawn where it was, sliding off as the next one comes up. */
interface Leaving {
  key: string;
  paper: DeskArtifactView;
  left: number;
  top: number;
  width: number;
  height: number;
  transform: string;
  origin: string;
  opacity: number;
  step: -1 | 1;
}

/** The lift to the front: a quick spring that is readable before 450 ms and never overshoots far. */
const LIFT = { type: "spring", stiffness: 260, damping: 26, mass: 0.9 } as const;

/** Turning to the next paper: the one in hand slides off 40 px and fades while the next rises from its place, 220 ms. */
const TURN = { duration: 0.22, ease: [0.2, 0.8, 0.2, 1] } as const;
const TURN_SLIDE = 40;

/** How far down a paper must be pulled on a phone before it goes back. */
const SWIPE_BACK = 80;

/** How far sideways a paper must be pulled on a phone to turn to the next. */
const SWIPE_TURN = 60;

/** The slip this paper lies as on the desk. */
function slipOf(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-prop="${CSS.escape(id)}"]`);
}

/** The slip this paper lies as on the desk, if it is on screen to rise from. */
function liesInView(id: string): boolean {
  const slip = slipOf(id);
  if (!slip) return false;
  const box = slip.getBoundingClientRect();
  return box.width > 0 && box.height > 0;
}

function onPhone(): boolean {
  return window.matchMedia("(max-width: 720px)").matches;
}

/**
 * One paper picked up and held in front of the player. At the podium it is the
 * same paper that lay on the desk (a shared `layoutId`, "prop-" and its id):
 * it lifts from its place, comes to the front at reading size and goes back
 * the same way. Escape, the dimmed room, "Close" and, on a phone, a
 * swipe down put it back. Given the desk's papers, the player can turn to the
 * next one: the paper in hand slides off and the next rises from its own place.
 * With "reduce motion" each paper fades in where it settles, with everything
 * on it at once.
 */
export function Inspect({ artifact, hotel, floor = false, papers, onRead, onClose }: InspectProps) {
  const ref = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  useDialog(ref, onClose);
  const reduce = useReducedMotion() ?? false;
  const [phone] = useState(onPhone);

  const start = papers ? papers.findIndex((paper) => paper.id === artifact.id) : -1;
  const pile = papers && papers.length > 1 && start >= 0 ? papers : null;
  const [hand, setHand] = useState<InHand>(() => ({
    at: Math.max(start, 0),
    shared: floor && liesInView(artifact.id),
    step: 0,
  }));
  const paper = pile?.[hand.at] ?? artifact;
  const [leaving, setLeaving] = useState<Leaving[]>([]);
  const count = useRef(0);

  // A paper picked up from the desk hands keyboard focus back to the paper put back, which after
  // turning is not the one picked up. Opened by "Read them in turn", focus goes back to that button.
  // This runs after the dialog's own hand-back, so it has the last word.
  const [fromDesk] = useState(() => document.activeElement?.matches("[data-prop]") ?? false);
  const shown = useRef(paper.id);
  shown.current = paper.id;
  useEffect(
    () => () => {
      const id = shown.current;
      if (!fromDesk || id === artifact.id) return;
      const slip = slipOf(id);
      if (slip && liesInView(id) && !slip.closest("[inert]")) slip.focus({ preventScroll: true });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  /** The paper in hand slides off and fades. What moves is a copy drawn where it was: the paper itself is already back in its place. */
  const slideOff = (step: -1 | 1) => {
    const card = cardRef.current;
    const stage = ref.current;
    if (!card || !stage) return;
    const look = getComputedStyle(card);
    // Where the paper lies before its tilt and travel, measured against the dimmed room it is drawn in.
    const moved = card.style.transform;
    card.style.transform = "none";
    const box = card.getBoundingClientRect();
    card.style.transform = moved;
    const frame = stage.getBoundingClientRect();
    count.current += 1;
    const copy: Leaving = {
      key: `leaving-${count.current}`,
      paper,
      left: box.left - frame.left - stage.clientLeft + stage.scrollLeft,
      top: box.top - frame.top - stage.clientTop + stage.scrollTop,
      width: box.width,
      height: box.height,
      transform: look.transform === "none" ? "" : look.transform,
      origin: look.transformOrigin,
      opacity: Number(look.opacity),
      step,
    };
    setLeaving((all) => [...all, copy]);
  };

  const turn = (step: -1 | 1) => {
    if (!pile) return;
    const at = (hand.at + step + pile.length) % pile.length;
    const next = pile[at];
    if (!reduce) slideOff(step);
    setHand({ at, shared: floor && liesInView(next.id), step });
    onRead?.(next.id);
  };

  const hold = (event: PressEvent) => event.stopPropagation();
  const release = (_event: unknown, info: PanInfo) => {
    const sideways = pile !== null && Math.abs(info.offset.x) > Math.abs(info.offset.y);
    if (sideways) {
      if (Math.abs(info.offset.x) > SWIPE_TURN || Math.abs(info.velocity.x) > 500) turn(info.offset.x < 0 ? 1 : -1);
      return;
    }
    if (info.offset.y > SWIPE_BACK || info.velocity.y > 700) onClose();
  };
  const onKey = (event: KeyPress<HTMLDivElement>) => {
    if (!pile || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    turn(event.key === "ArrowRight" ? 1 : -1);
  };

  const enter = reduce
    ? { opacity: 0, rotate: -1.2 }
    : hand.shared
      ? { opacity: 1, rotate: -1.2 }
      : hand.step
        ? { opacity: 0, x: TURN_SLIDE * hand.step, rotate: -1.2 }
        : { opacity: 0, y: 28, rotate: -3 };
  const before = pile ? pile[(hand.at - 1 + pile.length) % pile.length] : null;
  const after = pile ? pile[(hand.at + 1) % pile.length] : null;

  return (
    <motion.div
      ref={ref}
      className={`inspect prop-stage${floor ? " inspect--floor" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Inspecting: ${paper.title}`}
      onClick={onClose}
      onKeyDown={onKey}
    >
      <motion.div
        className="prop-scrim"
        aria-hidden="true"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: { duration: reduce ? 0.12 : 0.24, delay: reduce ? 0 : 0.08 } }}
        exit={{ opacity: 0, transition: { duration: reduce ? 0.1 : 0.26 } }}
      />
      <div className="prop-hold">
        <div className="prop-read">
          {leaving.map((copy) => (
            <motion.div
              key={copy.key}
              className="prop-leaving"
              aria-hidden="true"
              style={{ left: copy.left, top: copy.top, width: copy.width, height: copy.height }}
              initial={{ x: 0, opacity: copy.opacity }}
              animate={{ x: -TURN_SLIDE * copy.step, opacity: 0 }}
              transition={TURN}
              onAnimationComplete={() => setLeaving((all) => all.filter((item) => item.key !== copy.key))}
            >
              <div className="inspect__object prop-card" style={{ transform: copy.transform, transformOrigin: copy.origin }}>
                <ArtifactFace artifact={copy.paper} open hotel={hotel} />
              </div>
            </motion.div>
          ))}
          <motion.div
            key={paper.id}
            ref={cardRef}
            className={`inspect__object prop-card${hand.step ? " prop-card--turned" : ""}`}
            layoutId={hand.shared ? `prop-${paper.id}` : undefined}
            // The slip on the desk is gone at once (its place keeps an outline) rather than fading along beside it.
            layoutCrossfade={false}
            initial={enter}
            animate={{ opacity: 1, x: 0, y: 0, rotate: -1.2 }}
            exit={{ opacity: 0, transition: { duration: reduce ? 0.1 : 0.2 } }}
            transition={reduce ? { duration: 0.12 } : hand.step ? { ...TURN, layout: TURN } : { ...LIFT, layout: LIFT }}
            drag={phone ? (pile ? true : "y") : false}
            dragDirectionLock={pile !== null}
            dragConstraints={{ top: 0, bottom: 0, left: 0, right: 0 }}
            dragElastic={{ top: 0.04, bottom: 0.7, left: 0.35, right: 0.35 }}
            dragSnapToOrigin
            onDragEnd={release}
            onClick={hold}
          >
            <ArtifactFace artifact={paper} open hotel={hotel} />
          </motion.div>
          <motion.div
            key={`under-${paper.id}`}
            className="prop-under"
            initial={hand.step ? { opacity: 0 } : false}
            animate={{ opacity: 1 }}
            transition={{ duration: reduce ? 0.12 : 0.22 }}
            onClick={hold}
          >
            <strong>{PAPER.factHeading}</strong>
            <p>{PAPER_FACTS[paper.id] ?? paper.intelPin}</p>
          </motion.div>
        </div>
        {/* The way out waits for nothing: it is there as soon as the paper is, and on a phone it never scrolls away. */}
        <div className={`prop-foot${pile ? " prop-foot--turns" : ""}`} onClick={hold}>
          {pile && before && after && (
            <div className="prop-pager" role="group" aria-label="Browse clues">
              <button
                type="button"
                className="btn btn--ghost prop-turn"
                aria-label={`Previous clue: ${before.title}`}
                data-tag="Previous clue"
                onClick={() => turn(-1)}
              >
                <IconChevron className="prop-turn__back" />
              </button>
              <span className="prop-count" aria-live="polite">
                <span className="sr-only">{paper.title}, </span>
                {hand.at + 1} of {pile.length}
              </span>
              <button
                type="button"
                className="btn btn--ghost prop-turn"
                aria-label={`Next clue: ${after.title}`}
                data-tag="Next clue"
                onClick={() => turn(1)}
              >
                <IconChevron className="prop-turn__on" />
              </button>
            </div>
          )}
          <button type="button" className="btn btn--ghost prop-back" data-autofocus onClick={onClose}>
            <IconClose /> {PAPER.putBack}
          </button>
        </div>
      </div>
    </motion.div>
  );
}

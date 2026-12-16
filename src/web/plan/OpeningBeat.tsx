import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { animate, motion, useMotionValue } from "motion/react";
import type { PublicScenarioView } from "../../shared/contracts";
import { sfx } from "../audio/sfx";
import { skipButtonProps } from "../components/Cutscene";
import { headerLine } from "../lib/copy";
import { usePrefersReducedMotion } from "../lib/fx";
import { img } from "../lib/images";
import type { Progress } from "../lib/storage";
import { ACT_IDS, levelFor } from "./data";
import { Lift, Scroll } from "./Scroll";
import { Section, planGeometry } from "./Section";
import { picturesFor } from "./sheets";
import { PLAN_WORDS, guestNow, levelLine, levelName } from "./words";

/** The silent plate: as long as the film's opening beat (`OPENING_SECONDS`, contracts 11.4). */
const SILENT_SECONDS = 3.6;
/** With "reduce motion" the plate is a still, this long. */
const STILL_SECONDS = 2;
/** The hotel from the street, before the first plate of a visit. */
const STREET_SECONDS = 0.8;
/** The drawing stands this many times taller than the view, so the view can rise with the red line. */
const ZOOM = 1.6;
/** One letter of the slate, as the film types its time stamp. */
const TYPE_MS = 46;
/** When the view starts to rise, and for how long, after the plate (and the street) begin: with the red line. */
const RISE_AT = 0.5;
const RISE_FOR = 0.95;

/** When the parchment begins to unroll, after the plate (and the street) begin. */
const UNROLL_AT = 0.15;
/** The lift's lamp climbs to this act's floor: when it leaves the ground, and how long it takes per floor. */
const LIFT_AT = 0.15;
const LIFT_STEP = 0.2;

/** The street comes first only once a visit, before whichever film is first. */
let streetShown = false;

export interface OpeningBeatProps {
  scenario: PublicScenarioView;
  progress: Progress;
  /**
   * Given, the plate is a screen of its own: it keeps its own clock, shows Skip from its
   * first second, and calls this when its timer ends. Left out (the
   * film's `opening` slot), the film keeps the time and the Skip.
   */
  onDone?: () => void;
  /** Skip, or Escape: the opening is skipped. Without it, Skip calls `onDone`. */
  onSkip?: () => void;
}

/**
 * "Where am I": the plate before each act's film. My desk, and on it this
 * act's floor of the house plan: the parchment unrolls, YOU ARE HERE is
 * stamped at my working place, and my pencil rings the guest's. Under it the
 * lift's lamp climbs to the floor, and the slate types itself out: the
 * header's own line, and the level under it.
 *
 * Silent, it lasts 3.6 seconds (0.8 more with the street first); with "reduce
 * motion" it is a 2-second still. It draws only what this player has earned.
 *
 * Where a floor's picture is missing, the plate is the line drawing of the
 * tower instead (Section), with my red line climbing the service stairs and
 * the view rising with it.
 */
export function OpeningBeat({ scenario, progress, onDone, onSkip }: OpeningBeatProps) {
  const level = levelFor(scenario.id);
  const reduced = usePrefersReducedMotion();
  const own = onDone !== undefined;
  const [street] = useState(() => !streetShown && !reduced && Boolean(img("hotel-street")));
  const [started] = useState(() => performance.now());
  const begin = street ? STREET_SECONDS : 0;
  const total = reduced ? STILL_SECONDS : begin + SILENT_SECONDS;
  const slate = headerLine(scenario);
  const [typed, setTyped] = useState(() => (reduced ? slate.length : 0));
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const camera = useMotionValue(0);
  /** The parchment, where this floor has its picture; the line drawing of the tower where it has not. */
  const sheets = level !== undefined && picturesFor(scenario.id) !== undefined;
  const floor = Math.max(0, ACT_IDS.indexOf(scenario.id));
  const [lamp, setLamp] = useState(() => (reduced ? floor : 0));
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  // the handlers of the moment, for timers that are set once
  const handlers = useRef({ onDone, onSkip });
  useLayoutEffect(() => {
    handlers.current = { onDone, onSkip };
  });
  const ended = useRef(false);
  const finish = useCallback(() => {
    if (ended.current) return;
    ended.current = true;
    handlers.current.onDone?.();
  }, []);
  const skip = useCallback(() => {
    if (ended.current) return;
    ended.current = true;
    const { onDone: done, onSkip: skipped } = handlers.current;
    (skipped ?? done)?.();
  }, []);

  useEffect(() => {
    streetShown = true;
    // the practice call has no level, and so no plate
    if (!level) handlers.current.onDone?.();
  }, [level]);

  // the view: how big the drawing is, so that it stands taller than the view where there is room
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const take = () => {
      const w = stage.clientWidth;
      const h = stage.clientHeight;
      if (w > 0 && h > 0) setBox((now) => (now && now.w === w && now.h === h ? now : { w, h }));
    };
    take();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(take);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  const vb = planGeometry("plate").viewBox;
  const cardH = box ? Math.min(box.h * ZOOM, (box.w * vb.h) / vb.w) : 0;
  const cardW = (cardH * vb.w) / vb.h;

  // the view rises with the red line: from the street door to this act's level
  useLayoutEffect(() => {
    if (!box || !level || cardH <= 0) return;
    const geo = planGeometry("plate");
    const look = (y: number) => {
      if (cardH <= box.h) return (box.h - cardH) / 2;
      const at = ((y - geo.viewBox.y) / geo.viewBox.h) * cardH;
      return Math.min(0, Math.max(box.h - cardH, box.h * 0.5 - at));
    };
    const to = look(geo.rowB(level.storey));
    const rise = begin + RISE_AT;
    const elapsed = (performance.now() - started) / 1000;
    if (reduced || elapsed >= rise + RISE_FOR) {
      camera.set(to);
      return;
    }
    if (elapsed < rise) camera.set(look(0));
    const controls = animate(camera, to, {
      delay: Math.max(0, rise - elapsed),
      duration: Math.min(RISE_FOR, rise + RISE_FOR - elapsed),
      ease: "easeInOut",
    });
    return () => controls.stop();
  }, [box, cardH, level, begin, reduced, started, camera]);

  // the lift's lamp climbs from the ground to this act's floor, one floor at a time
  useEffect(() => {
    if (!sheets || reduced || floor === 0) return;
    let id = 0;
    const start = window.setTimeout(
      () => {
        id = window.setInterval(() => {
          setLamp((at) => {
            if (at + 1 >= floor) window.clearInterval(id);
            return Math.min(floor, at + 1);
          });
        }, LIFT_STEP * 1000);
      },
      (begin + LIFT_AT) * 1000,
    );
    return () => {
      window.clearTimeout(start);
      window.clearInterval(id);
    };
  }, [sheets, reduced, floor, begin]);

  // the slate types itself out, as the film's time stamp does
  useEffect(() => {
    if (reduced || !level) return;
    let id = 0;
    let count = 0;
    const start = window.setTimeout(
      () => {
        id = window.setInterval(() => {
          if (count >= slate.length) {
            window.clearInterval(id);
            return;
          }
          if (slate[count] !== " ") sfx("tap", { gain: 0.6 });
          count += 1;
          setTyped(count);
        }, TYPE_MS);
      },
      (begin + 0.45) * 1000,
    );
    return () => {
      window.clearTimeout(start);
      window.clearInterval(id);
    };
  }, [reduced, level, slate, begin]);

  // YOU ARE HERE stamps down; and, on a screen of its own, the plate's clock
  useEffect(() => {
    if (!level) return;
    const timers: number[] = [];
    if (!reduced) timers.push(window.setTimeout(() => sfx("stamp"), (begin + 1.5) * 1000));
    if (own) timers.push(window.setTimeout(finish, total * 1000));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [level, reduced, begin, own, total, finish]);

  useEffect(() => {
    if (!own || !level) return;
    rootRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        skip();
      } else if (event.key === " ") {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [own, level, skip]);

  if (!level) return null;

  const label = `${slate}. ${levelName(level)}. ${PLAN_WORDS.here}: ${level.mine}. ${guestNow(level)}.`;
  return (
    <motion.div
      ref={rootRef}
      className={`chip-plate${own ? "" : " chip-plate--slot"}`}
      role={own ? "dialog" : undefined}
      aria-modal={own ? true : undefined}
      aria-label={own ? label : undefined}
      tabIndex={own ? -1 : undefined}
      initial={reduced ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.3 }}
    >
      <div ref={stageRef} className={`chip-plate-stage${sheets ? " chip-plate-stage--scroll" : ""}`}>
        {sheets ? (
          <>
            <Scroll view={scenario.id} current={scenario.id} progress={progress} delay={reduced ? 0 : begin + UNROLL_AT} label={own ? undefined : label} />
            {street && (
              <motion.img
                className="chip-plate-street"
                src={img("hotel-street")}
                alt=""
                draggable={false}
                initial={{ opacity: 1, scale: 1 }}
                animate={{ opacity: 0, scale: 1.04 }}
                transition={{ duration: STREET_SECONDS, ease: "easeIn" }}
              />
            )}
          </>
        ) : (
          box &&
          cardH > 0 && (
            <motion.div className="chip-plate-card" style={{ width: cardW, height: cardH, left: (box.w - cardW) / 2, y: camera }}>
              <Section size="plate" current={scenario.id} progress={progress} climb={begin} street={street} label={own ? undefined : label} />
            </motion.div>
          )
        )}
      </div>
      <div className="chip-plate-foot" aria-hidden="true">
        {sheets && <Lift current={scenario.id} progress={progress} at={ACT_IDS[lamp]} />}
        <p className="chip-plate-slate">
          {slate.slice(0, typed)}
          <span className="chip-plate-rest">{slate.slice(typed)}</span>
        </p>
        <p className="chip-plate-under">{levelLine(level)}</p>
      </div>
      {own && (
        <button className="chip-plate-skip" {...skipButtonProps(skip)}>
          Skip <kbd>Esc</kbd>
        </button>
      )}
    </motion.div>
  );
}

export interface WithPlateProps {
  scenario: PublicScenarioView;
  progress: Progress;
  /** Skip, or Escape, on the plate: the film's own end, so the whole opening is skipped. */
  onSkip?: () => void;
  /** The film: shown once the plate is over. */
  children: ReactNode;
}

/**
 * The plate in front of the film, for as long as the film has no `opening`
 * slot of its own: first the plate, then the film. The practice call has no
 * level, so it goes straight to the film.
 */
export function WithPlate({ scenario, progress, onSkip, children }: WithPlateProps) {
  const [over, setOver] = useState(() => !levelFor(scenario.id));
  const done = useCallback(() => setOver(true), []);
  return over ? <>{children}</> : <OpeningBeat scenario={scenario} progress={progress} onDone={done} onSkip={onSkip} />;
}

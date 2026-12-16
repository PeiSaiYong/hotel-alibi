import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { PublicScenarioView } from "../../shared/contracts";
import { actLabel, isHotel } from "../lib/copy";
import { sfx } from "../audio/sfx";
import { EASE_OUT, usePrefersReducedMotion } from "../lib/fx";
import { skipButtonProps } from "./Cutscene";

interface ColdOpenProps {
  scenario: PublicScenarioView;
  beats: string[];
  image?: string;
  onDone: () => void;
}

const TITLE_MS = 2400;

function readingTime(text: string): number {
  const words = text.trim().split(/\s+/).length;
  return Math.max(2800, 1100 + words * 340);
}

function Timecode() {
  const [frames, setFrames] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setFrames((f) => f + 3), 125);
    return () => window.clearInterval(id);
  }, []);
  const total = Math.floor(frames / 24);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    <span className="cold__timecode">
      {pad(Math.floor(total / 60))}:{pad(total % 60)}:{pad(frames % 24)}
    </span>
  );
}

/**
 * Shift start. A short confessional: slate, title, then the beats, one
 * readable sentence at a time. Escape or a tap on Skip cuts to the chat.
 */
export function ColdOpen({ scenario, beats, image, onDone }: ColdOpenProps) {
  const reduced = usePrefersReducedMotion();
  const [step, setStep] = useState(-1);
  const done = useRef(false);
  const hotel = isHotel(scenario);

  const finish = useCallback(() => {
    if (done.current) return;
    done.current = true;
    onDone();
  }, [onDone]);

  useEffect(() => {
    if (reduced) return;
    const wait = step < 0 ? TITLE_MS : readingTime(beats[step] ?? "");
    const id = window.setTimeout(() => {
      if (step >= beats.length - 1) finish();
      else setStep((s) => s + 1);
    }, wait);
    return () => window.clearTimeout(id);
  }, [step, beats, reduced, finish]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish();
      } else if (event.key === " ") {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [finish]);

  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  // The title card lands; each sentence after it arrives on a breath.
  useEffect(() => {
    if (reduced) return;
    if (step < 0) sfx("slate", { delay: 0.2 });
    else sfx("beat");
  }, [step, reduced]);

  return (
    <motion.div
      ref={rootRef}
      className="cold"
      role="dialog"
      aria-modal="true"
      aria-label={`${actLabel(scenario)}: ${scenario.title}. Cold open.`}
      tabIndex={-1}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.35 } }}
      transition={{ duration: 0.4 }}
    >
      <div className="cold__frame" aria-hidden="true">
        {image && <div className="cold__still" style={{ backgroundImage: `url(${image})` }} />}
        <div className="cold__wash" />
        <div className="cold__scan" />
      </div>

      <div className="cold__bar cold__bar--top" aria-hidden="true" />
      <div className="cold__bar cold__bar--bottom" aria-hidden="true" />

      <header className="cold__hud">
        <span className="slate">
          <span className="slate__rec" /> REC <i /> {scenario.timeLabel}
        </span>
        <Timecode />
      </header>

      {!reduced && (
        <div className="cold__progress" aria-hidden="true">
          {beats.map((_, index) => (
            <span key={index} className="cold__tick">
              {index < step && <span className="cold__tick-fill cold__tick-fill--full" />}
              {index === step && (
                <span
                  className="cold__tick-fill cold__tick-fill--run"
                  style={{ animationDuration: `${readingTime(beats[index])}ms` }}
                />
              )}
            </span>
          ))}
        </div>
      )}

      <div className="cold__stage">
        {reduced ? (
          <div className="cold__static">
            <p className="cold__act">{actLabel(scenario)}</p>
            <h1 className="cold__title">{scenario.title}</h1>
            {beats.map((beat, index) => (
              <p key={index} className="cold__beat cold__beat--static">
                {beat}
              </p>
            ))}
          </div>
        ) : (
          <AnimatePresence mode="wait">
            {step < 0 ? (
              <motion.div
                key="title"
                className="cold__card"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, scale: 1.04 }}
                transition={{ duration: 0.45 }}
              >
                <motion.p
                  className="cold__act"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 1.1, ease: EASE_OUT }}
                >
                  {actLabel(scenario)}
                </motion.p>
                <motion.h1
                  className="cold__title"
                  initial={{ opacity: 0, y: 40, scale: 0.94 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ duration: 1, delay: 0.15, ease: EASE_OUT }}
                >
                  {scenario.title}
                </motion.h1>
                <motion.span
                  className="cold__rule"
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: 1 }}
                  transition={{ duration: 0.9, delay: 0.5, ease: EASE_OUT }}
                />
              </motion.div>
            ) : (
              <motion.p
                key={step}
                className="cold__beat"
                exit={{ opacity: 0, y: -14 }}
                transition={{ duration: 0.3 }}
              >
                {(beats[step] ?? "").split(/\s+/).map((word, index) => (
                  <motion.span
                    key={index}
                    className="cold__word"
                    initial={{ opacity: 0, y: "0.45em" }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, delay: 0.08 + index * 0.055, ease: EASE_OUT }}
                  >
                    {word}{" "}
                  </motion.span>
                ))}
              </motion.p>
            )}
          </AnimatePresence>
        )}
      </div>

      <motion.div
        className="chyron"
        aria-hidden="true"
        initial={{ x: -40, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        transition={{ delay: 0.5, duration: 0.6, ease: EASE_OUT }}
      >
        <strong>{hotel ? "The Maître d'" : "Lab Baseline"}</strong>
        <span>{hotel ? "Hotel Alibi · Confessional" : "Control experiment · neutral domain"}</span>
      </motion.div>

      <button className="cold__skip" {...skipButtonProps(finish)}>
        {reduced ? (hotel ? "Take the call" : "Begin") : "Skip"}
        <kbd>Esc</kbd>
      </button>
    </motion.div>
  );
}

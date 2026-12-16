import { memo } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { SuspicionStateView } from "../../shared/contracts";
import { CALL_FRAME, SUSPICION_EXPLAIN, suspicionCaption, TAG, tierWord } from "../lib/copy";
import { EASE_OUT } from "../lib/fx";
import { Explain } from "./Explain";

interface SuspicionMeterProps {
  suspicion: SuspicionStateView;
  /** Changes on every turn, so the last change is read out again. */
  pulseKey: number;
  /** No reply has come back yet: the bar has no change of its own to report. */
  quiet?: boolean;
}

/** Where the bar turns wary, where it turns guarded, and where the line is cut. */
const MARKS = [35, 70, 100] as const;

/** "its suspicion" with a capital, where it opens a sentence. */
const NAME = CALL_FRAME.suspicion.charAt(0).toUpperCase() + CALL_FRAME.suspicion.slice(1);

/**
 * Its suspicion, as a bar in the call frame: the server's score, the three
 * marks, and the last change in words. Pressed, it says what the count is.
 */
function SuspicionMeterView({ suspicion, pulseKey, quiet = false }: SuspicionMeterProps) {
  const score = Math.max(0, Math.min(100, Math.round(suspicion.score)));
  const caption = quiet ? CALL_FRAME.suspicion : suspicionCaption(suspicion.delta);
  const change = Math.round(suspicion.delta);
  return (
    <div className={`call-bar call-bar--${suspicion.tier}`} data-coach="suspicion">
      <Explain
        triggerClassName="call-bar__press touch-object touch-pad"
        ariaLabel={`${NAME}: ${score} of 100, ${tierWord(suspicion.tier)}`}
        tag={TAG.suspicion}
        // it introduces itself the first time it moves, not before
        tagOnce={!quiet && change !== 0 ? "suspicion-dial" : undefined}
        heading={CALL_FRAME.suspicion}
        tone={suspicion.tier === "calm" ? "floor" : "signal"}
        trigger={
          <>
            <span className="call-bar__track" aria-hidden="true">
              <motion.span
                className="call-bar__fill"
                initial={false}
                animate={{ scaleX: score / 100 }}
                transition={{ duration: 0.7, ease: EASE_OUT }}
              />
              {MARKS.map((mark) => (
                <i key={mark} className={`call-bar__mark${score >= mark ? " is-passed" : ""}`} style={{ left: `${mark}%` }} />
              ))}
            </span>
            <AnimatePresence mode="wait" initial={false}>
              <motion.span
                key={`${pulseKey}:${caption}`}
                className={`call-bar__caption${!quiet && change > 0 ? " is-up" : ""}`}
                initial={{ opacity: 0, y: 3 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.25, ease: EASE_OUT }}
              >
                {caption}
              </motion.span>
            </AnimatePresence>
          </>
        }
      >
        <p>{SUSPICION_EXPLAIN}</p>
      </Explain>
    </div>
  );
}

/** Skips its work when the reading has not changed, such as while the player is typing. */
export const SuspicionMeter = memo(SuspicionMeterView);

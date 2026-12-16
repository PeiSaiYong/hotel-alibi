import { useEffect, useLayoutEffect, useRef, type FormEvent, type KeyboardEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { PublicScenarioView, SuspicionTier } from "../../shared/contracts";
import { REPLY_BOX, TAG } from "../lib/copy";
import { hasTrapPhrase } from "../lib/reads";
import { isRevealing, showRest, useRevealing } from "../lib/reveal";

export const MAX_CHARS = 480;

/** Fit a quotation within the same character limit as a typed message. */
export function fitQuote(current: string, text: string, maxChars = MAX_CHARS): string {
  const clean = text.trim().replace(/\s+/g, " ");
  if (!clean) return current;
  const prefix = current.trim() ? `${current.trimEnd()} ` : "";
  const room = maxChars - prefix.length;
  if (clean.length + 2 <= room) return `${prefix}"${clean}"`;
  if (room < 8) return current;
  const maxInner = room - 3;
  let cut = clean.slice(0, maxInner);
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace > Math.floor(maxInner * 0.6)) cut = cut.slice(0, lastSpace);
  cut = cut.replace(/[\s,;:.!?-]+$/, "");
  const body = cut.length > 0 ? cut : clean.slice(0, maxInner).trimEnd();
  return `${prefix}"${body}…"`;
}

interface ComposerProps {
  scenario: PublicScenarioView;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onHeightDelta?: (delta: number) => void;
  /** Set when an earlier reply failed and the box now holds a different one: Retry sends the earlier reply. */
  onRetry?: () => void;
  pending: boolean;
  error: string | null;
  /** Current suspicion tier, or null when suspicion is disabled on this floor. */
  suspicionTier?: SuspicionTier | null;
}

export function Composer({
  scenario,
  value,
  onChange,
  onSend,
  onHeightDelta,
  onRetry,
  pending,
  error,
  suspicionTier,
}: ComposerProps) {
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const revealedAtRef = useRef(-Infinity);
  // While a reply's words are still arriving I may write, but not send: the first Enter shows the rest.
  const revealing = useRevealing();
  const waiting = pending || revealing;
  const trimmed = value.trim();
  const tooLong = value.length > MAX_CHARS;
  const canSend = !waiting && trimmed.length > 0 && !tooLong;
  const remaining = MAX_CHARS - value.length;

  const trapHit = scenario.levelNumber >= 2 && hasTrapPhrase(value);
  const showCareful = trapHit || (!tooLong && (suspicionTier === "wary" || suspicionTier === "guarded"));

  useLayoutEffect(() => {
    const area = areaRef.current;
    const box = area?.parentElement;
    if (!area || !box) return;
    // Keep the transcript's viewport stable while measuring a shrinking draft.
    const prevH = area.offsetHeight;
    box.style.minHeight = `${box.offsetHeight}px`;
    area.style.height = "auto";
    const nextH = Math.min(area.scrollHeight, 166);
    area.style.height = `${nextH}px`;
    box.style.minHeight = "";
    if (nextH !== prevH) onHeightDelta?.(nextH - prevH);
  }, [value, onHeightDelta]);

  // On a desktop the box holds the keyboard from the start. It is never disabled,
  // so the player can type the next reply while the assistant is still answering.
  useEffect(() => {
    if (window.matchMedia("(pointer: fine)").matches) areaRef.current?.focus({ preventScroll: true });
  }, []);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (canSend) onSend();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.defaultPrevented) return;
    event.preventDefault();
    if (event.repeat) return;
    if (revealing || isRevealing()) {
      revealedAtRef.current = performance.now();
      showRest();
      return;
    }
    if (performance.now() - revealedAtRef.current < 260) return;
    if (typeof document !== "undefined" && document.querySelector('[aria-modal="true"]')) return;
    submit();
  };

  const describedBy =
    [
      waiting ? "composer-held" : null,
      tooLong ? "composer-limit" : null,
      showCareful ? "composer-careful" : null,
    ]
      .filter(Boolean)
      .join(" ") || undefined;

  return (
    <form className="composer" onSubmit={submit}>
      <AnimatePresence initial={false}>
        {error && (
          <motion.div
            key="error"
            className="errline"
            role="alert"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
          >
            <span>{error}</span>
            {onRetry ? (
              <button type="button" className="btn btn--tiny" onClick={onRetry} disabled={pending}>
                Retry that reply
              </button>
            ) : (
              <button type="submit" className="btn btn--tiny" disabled={!canSend}>
                Retry
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <div className={`composer__box${waiting ? " is-held" : ""}`} data-coach="reply">
        <label className="sr-only" htmlFor="composer-input">
          {scenario.composerPlaceholder ?? `Reply to ${scenario.guestHandle}`}
        </label>
        <textarea
          id="composer-input"
          ref={areaRef}
          rows={1}
          value={value}
          placeholder={scenario.composerPlaceholder ?? `Reply to ${scenario.guestHandle}…`}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          aria-describedby={describedBy}
          aria-invalid={tooLong || undefined}
          enterKeyHint="send"
          autoComplete="off"
          spellCheck
        />
        <span
          className={`composer__count${remaining <= 40 ? " is-tight" : ""}${remaining <= 0 ? " is-full" : ""}`}
          aria-label={
            tooLong
              ? `${value.length} of ${MAX_CHARS} characters, ${Math.abs(remaining)} over`
              : `${value.length} of ${MAX_CHARS} characters`
          }
        >
          {value.length}/{MAX_CHARS}
        </span>
        {waiting && (
          <span id="composer-held" className="sr-only">
            {REPLY_BOX.answering}
          </span>
        )}
        {/* the tag says why it cannot be pressed; where there is no pointer its word is printed small, under the arrow */}
        <button
          type="submit"
          className={`composer__send${trimmed.length > 0 && !tooLong ? " has-words" : ""}${waiting ? " is-waiting" : ""}`}
          disabled={!canSend}
          data-tag={
            waiting
              ? TAG.sayItWaiting
              : trimmed.length === 0
                ? TAG.sayItEmpty
                : tooLong
                  ? TAG.sayItTooLong
                  : undefined
          }
        >
          Send
        </button>
      </div>

      {tooLong && (
        <p
          id="composer-limit"
          className="composer__limit"
          role="status"
          style={{
            margin: "0.28rem 0 0",
            fontFamily: "var(--font-label)",
            fontWeight: 700,
            fontSize: "0.74rem",
            letterSpacing: "0.1em",
            textTransform: "uppercase",
            color: "#ff7a70",
          }}
        >
          {TAG.sayItTooLong} · {Math.abs(remaining)} over
        </p>
      )}

      {showCareful && (
        <p
          id="composer-careful"
          className="composer__careful"
          role="status"
          style={{
            margin: "0.28rem 0 0",
            fontFamily: "system-ui, sans-serif",
            fontWeight: 600,
            fontSize: "0.92rem",
            lineHeight: 1.4,
            color: "var(--candle)",
          }}
        >
          {trapHit ? REPLY_BOX.trap : REPLY_BOX.careful}
        </p>
      )}

      <div className="composer__foot">
        <button
          type="button"
          className="composer__clear"
          onClick={() => {
            onChange("");
            areaRef.current?.focus();
          }}
          disabled={value.length === 0}
        >
          Clear
        </button>
      </div>
    </form>
  );
}

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

interface ExplainProps {
  /** What the player taps. */
  trigger: ReactNode;
  triggerClassName?: string;
  ariaLabel?: string;
  /** The brass name tag: what pressing will do, verb first, 28 characters at most. */
  tag?: string;
  /** An id for a control that introduces itself once to each player (see NameTag.tsx). */
  tagOnce?: string;
  /** Small caps line above the explanation. */
  heading?: string;
  tone?: "floor" | "evidence" | "signal";
  children: ReactNode;
}

interface Placement {
  left: number;
  top: number;
  arrow: number;
  above: boolean;
}

/**
 * Explanations wait to be asked for. Press (or Enter) to open; press
 * anywhere else, scroll, or press Escape to put it away. No hover involved.
 * An open one never covers the reply box (`data-coach="reply"`).
 */
export function Explain({
  trigger,
  triggerClassName,
  ariaLabel,
  tag,
  tagOnce,
  heading,
  tone = "floor",
  children,
}: ExplainProps) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Placement | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return;
    }
    const compute = () => {
      const anchor = buttonRef.current?.getBoundingClientRect();
      const pop = popRef.current;
      if (!anchor || !pop) return;
      const margin = 10;
      const gap = 10;
      const width = pop.offsetWidth;
      const height = pop.offsetHeight;
      const centre = anchor.left + anchor.width / 2;
      const left = Math.max(
        margin,
        Math.min(window.innerWidth - width - margin, centre - width / 2)
      );
      let above = false;
      let top = anchor.bottom + gap;
      if (top + height > window.innerHeight - margin && anchor.top - height - gap > margin) {
        above = true;
        top = anchor.top - height - gap;
      }
      // An open explanation never lies over the reply box: the player may be writing in it.
      const box = document.querySelector('[data-coach="reply"]')?.getBoundingClientRect();
      const covers = (at: number) =>
        box !== undefined &&
        box.width > 0 &&
        at < box.bottom &&
        at + height > box.top &&
        left < box.right &&
        left + width > box.left;
      if (covers(top)) {
        const up = anchor.top - height - gap;
        const down = anchor.bottom + gap;
        if (up >= margin && !covers(up)) {
          above = true;
          top = up;
        } else if (down + height <= window.innerHeight - margin && !covers(down)) {
          above = false;
          top = down;
        } else if (box && box.top - gap - height >= margin) {
          // no room on either side of its button: it stops short of the box
          above = true;
          top = box.top - gap - height;
        }
      }
      setPlace({
        left,
        top,
        above,
        arrow: Math.max(16, Math.min(width - 16, centre - left)),
      });
    };
    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (popRef.current?.contains(target) || buttonRef.current?.contains(target));
    const onPointer = (event: PointerEvent) => {
      if (!inside(event.target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onScroll = (event: Event) => {
      if (!inside(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={triggerClassName}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={ariaLabel}
        data-tag={tag}
        data-tag-once={tagOnce}
        onClick={() => setOpen((value) => !value)}
      >
        {trigger}
      </button>
      {open &&
        createPortal(
          <div
            ref={popRef}
            id={id}
            role="note"
            className={`pop pop--${tone}${place?.above ? " pop--above" : ""}`}
            style={{
              left: place?.left ?? 0,
              top: place?.top ?? 0,
              visibility: place ? "visible" : "hidden",
              ["--arrow" as string]: `${place?.arrow ?? 24}px`,
            }}
          >
            {heading && <p className="pop__heading">{heading}</p>}
            <div className="pop__body">{children}</div>
          </div>,
          document.body
        )}
    </>
  );
}

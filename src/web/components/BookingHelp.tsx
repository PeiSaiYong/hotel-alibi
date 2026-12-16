import { useId, useLayoutEffect, useRef, useState } from "react";
import { STAMP } from "../lib/copy";

/** Use the top layer so neither scrollable panel clips the explanation. */
export function BookingHelp() {
  const id = useId();
  const tip = useRef<HTMLSpanElement>(null);
  const [trigger, setTrigger] = useState<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const bubble = tip.current;
    if (!trigger || !bubble?.showPopover) return;
    const position = () => {
      const box = trigger.getBoundingClientRect();
      const { innerWidth, innerHeight } = window;
      const { offsetWidth: width, offsetHeight: height } = bubble;
      if (box.bottom <= 0 || box.top >= innerHeight || box.right <= 0 || box.left >= innerWidth || height > innerHeight - 24) {
        setTrigger(null);
        return;
      }
      const left = box.left + (box.width - width) / 2;
      const top = box.top > innerHeight / 2 ? box.top - height - 6 : box.bottom + 6;
      bubble.style.left = `${Math.max(12, Math.min(left, innerWidth - width - 12))}px`;
      bubble.style.top = `${Math.max(12, Math.min(top, innerHeight - height - 12))}px`;
    };
    bubble.showPopover();
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, { capture: true });
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, { capture: true });
      bubble.hidePopover();
    };
  }, [trigger]);
  const show = (event: React.SyntheticEvent<HTMLSpanElement>) => setTrigger(event.currentTarget);
  const hide = (event: React.SyntheticEvent<HTMLSpanElement>) => {
    if (!event.currentTarget.matches(":hover, :focus")) setTrigger(null);
  };
  return (
    <span
      className="booking-help"
      tabIndex={0}
      title={STAMP.bookingHelp}
      aria-describedby={id}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      onKeyDown={(event) => {
        if (event.key === "Escape" && trigger) {
          event.preventDefault();
          setTrigger(null);
        }
      }}
    >
      ?
      <span className="booking-help__tip" id={id} ref={tip} role="tooltip" popover="manual">
        {STAMP.bookingHelp}
      </span>
    </span>
  );
}

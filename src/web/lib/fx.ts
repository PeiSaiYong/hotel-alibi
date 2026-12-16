import { useEffect, useState } from "react";

export const EASE_OUT = [0.16, 1, 0.3, 1] as const;
export const EASE_SLAM = [0.2, 1.4, 0.3, 1] as const;

/** A short buzz on phones that support it. Never required for meaning. */
export function haptic(pattern: number | number[]): void {
  try {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    navigator.vibrate?.(pattern);
  } catch {
    /* unsupported */
  }
}

let lastImpact = 0;

/**
 * The moment something lands: the screen holds still for a few frames, flashes
 * once, then shakes and settles. `strength` runs from 0 to 1. Does nothing for
 * players who asked for reduced motion, and never twice within half a second.
 */
export function impact(strength: number): void {
  try {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const now = performance.now();
    if (now - lastImpact < 500) return;
    lastImpact = now;
    const force = Math.max(0, Math.min(1, strength));
    const app = document.querySelector<HTMLElement>(".app") ?? document.body;

    // hitstop: everything that was moving holds its pose
    const frozen = document.getAnimations().filter((animation) => animation.playState === "running");
    for (const animation of frozen) animation.pause();
    const hold = 45 + force * 65;

    // one bright frame
    const flash = document.createElement("span");
    flash.className = "fx-flash";
    flash.style.opacity = String(0.1 + force * 0.2);
    flash.setAttribute("aria-hidden", "true");
    app.appendChild(flash);
    window.setTimeout(() => flash.remove(), 70);

    window.setTimeout(() => {
      for (const animation of frozen) {
        try {
          animation.play();
        } catch {
          /* it ended while it was held */
        }
      }
      // the shake dies away as the square of what is left of it
      const reach = 3 + force * force * 9;
      const steps = 9;
      const frames: Keyframe[] = [];
      for (let step = 0; step <= steps; step += 1) {
        const left = Math.pow(1 - step / steps, 2);
        const x = (Math.random() * 2 - 1) * reach * left;
        const y = (Math.random() * 2 - 1) * reach * left;
        frames.push({ transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)` });
      }
      frames.push({ transform: "translate(0, 0)" });
      app.animate(frames, { duration: 240 + force * 160, easing: "linear" });
    }, hold);
  } catch {
    /* a browser without these animation calls just skips the effect */
  }
}

export function usePrefersReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(
    () => typeof window !== "undefined" && window.matchMedia(query).matches
  );
  useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = () => setReduced(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

/** Counts from the previous value to the next one. */
export function useCountUp(target: number, durationMs = 700): number {
  const reduced = usePrefersReducedMotion();
  const [value, setValue] = useState(target);
  useEffect(() => {
    if (reduced) {
      setValue(target);
      return;
    }
    let raf = 0;
    let from: number | null = null;
    const start = performance.now();
    const tick = (now: number) => {
      setValue((current) => {
        if (from === null) from = current;
        const t = Math.min(1, (now - start) / durationMs);
        const eased = 1 - Math.pow(1 - t, 3);
        return from + (target - from) * eased;
      });
      if (now - start < durationMs) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs, reduced]);
  return value;
}

/** Main landing page URL, preserving ?quiet when active on /game. */
export function mainPageHref(): string {
  if (typeof window !== "undefined" && new URLSearchParams(window.location?.search ?? "").has("quiet")) {
    return "/?quiet";
  }
  return "/";
}

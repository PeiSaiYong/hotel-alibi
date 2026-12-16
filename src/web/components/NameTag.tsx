import { useEffect, useRef, type ReactNode } from "react";
import { sfx } from "../audio/sfx";
import { markShown, wasShown } from "../lib/taught";

/** The space between a control and its tag, and between a tag and the edge of the screen. */
const GAP = 8;
const EDGE = 8;
/** A tag leaves in 80 ms. A control reached within this long of the last one takes the tag over with no fade. */
const LEAVE_MS = 80;
const SWAP_MS = 160;
/** A control that is new to the player: its tag stands alone this long, with this long before the next. */
const ALONE_MS = 2400;
const BETWEEN_MS = 600;
const PER_ARRIVAL = 2;
/** A screen that has just arrived is left alone this long before anything on it introduces itself. */
const SETTLE_MS = 3000;
/** Raise the lamp (art 2.9): its band crosses the screen in 1.2 s, and the controls glint as it passes, 120 ms apart. */
const LAMP_SWEEP_MS = 1200;
const LAMP_STEP_MS = 120;
/** Raised from the menu, where a phone has no key to hold, the lamp stays up this long. */
const LAMP_MENU_MS = 3000;
/** The sheet it was raised from closes first; the lamp waits for it no longer than this. */
const LAMP_WAIT_MS = 2000;
const LAMP_LOWER_MS = 220;

type Reason = "pointer" | "focus" | "intro";

/** Set while the name-tag layer is mounted: raises the lamp for a while. */
let lampFor: ((ms: number) => void) | null = null;

/**
 * Raise the lamp for three seconds, from the house menu: every control on the
 * screen lights and shows its name (the same as holding H). It waits for the
 * menu's sheet to close, so what lights is the screen under it.
 */
export function raiseLamp(ms = LAMP_MENU_MS): void {
  lampFor?.(ms);
}

const tagged = (target: EventTarget | null): Element | null =>
  target instanceof Element ? target.closest("[data-tag]") : null;

/** The tag's words. A control that is already showing what it opens says nothing: its tag would lie over it. */
const wordsOf = (el: Element): string =>
  el.getAttribute("aria-expanded") === "true" ? "" : (el.getAttribute("data-tag") ?? "").trim();

function onScreen(el: Element): boolean {
  const box = el.getBoundingClientRect();
  return (
    box.width > 0 &&
    box.height > 0 &&
    box.bottom > 0 &&
    box.right > 0 &&
    box.top < window.innerHeight &&
    box.left < window.innerWidth
  );
}

/** A sheet, a paper or a file lies over the control: the screen under it is out of reach, and so is its tag. */
function covered(el: Element): boolean {
  if (el.closest("[inert]")) return true;
  const modal = document.querySelector('[aria-modal="true"]');
  return modal !== null && !modal.contains(el);
}

/** A reply is on its way or being spoken: nothing introduces itself over it. */
function lineIsBusy(): boolean {
  const voice = document.querySelector(".podium")?.getAttribute("data-voice");
  return voice === "thinking" || voice === "speaking";
}

/** Points of a control's box tried to see that it is the thing on top there, as fractions of its width and height. */
const PROBES: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0.5],
  [0.2, 0.3],
  [0.8, 0.3],
  [0.2, 0.75],
  [0.8, 0.75],
];

/** A control the player can see now: on the screen, not under a sheet, and not scrolled away or hidden under another thing. */
function inSight(el: Element): boolean {
  if (!onScreen(el) || covered(el)) return false;
  const box = el.getBoundingClientRect();
  const left = Math.max(0, box.left);
  const top = Math.max(0, box.top);
  const width = Math.min(window.innerWidth, box.right) - left;
  const height = Math.min(window.innerHeight, box.bottom) - top;
  if (width < 2 || height < 2) return false;
  return PROBES.some(([x, y]) => {
    const hit = document.elementFromPoint(left + width * x, top + height * y);
    return hit !== null && (el.contains(hit) || hit.contains(el));
  });
}

/** The keys are typing into something: H is a letter there. */
function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.matches("textarea, select, input:not([type='radio'], [type='checkbox'], [type='range'], [type='button'], [type='submit'], [type='reset'])"))
  );
}

/** H, alone. */
const isLampKey = (event: KeyboardEvent): boolean =>
  typeof event.key === "string" && event.key.toLowerCase() === "h" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;

interface Spot {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const apart = (a: Spot, b: Spot): boolean => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;

/**
 * The name-tag layer: one brass tab that says what the control under the
 * pointer, or holding keyboard focus, will do. A control asks for a tag with
 * `data-tag="Open the menu"`; this layer finds it and draws the tab.
 *
 * It listens on the document and reads the words at the moment of hover or
 * focus, so a control whose words change needs nothing more. The tab is put
 * on the page by hand, inside the event that asked for it, so it is there at
 * once and does not wait for a render. A finger gets no tag: where there is no
 * pointer to hover with, a control prints its own caption.
 *
 * A control that also carries `data-tag-once="<id>"` introduces itself the
 * first time it is on screen: the lamp crosses it and its tag stands alone for
 * a moment. That happens once for each player.
 *
 * Raise the lamp (art 2.9): while H is held, or for three seconds from the
 * house menu (`raiseLamp`), a band of lamp light crosses the screen and every
 * control the player can see (every element with `data-tag`) lights as it
 * passes and shows its name. Nothing else lights.
 *
 * Mounted once, by App.tsx. The rules are in styles/touch.css.
 */
export function NameTags(): ReactNode {
  const tabRef = useRef<HTMLSpanElement>(null);
  const sweepRef = useRef<HTMLSpanElement>(null);
  const lampRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const tab = tabRef.current;
    const sweep = sweepRef.current;
    const lamp = lampRef.current;
    if (!tab || !sweep || !lamp) return;

    let owner: Element | null = null;
    let by: Reason | null = null;
    let leftAt = -Infinity;
    let clearing = 0;
    let pointerX = -1;
    let pointerY = -1;
    /** The lamp is up: every control says its own name, and the one tag stands back. */
    let lampUp = false;

    const hide = () => {
      if (!owner) return;
      owner = null;
      by = null;
      leftAt = performance.now();
      tab.classList.remove("is-in", "is-on");
      tab.classList.add("is-out");
      clearing = window.setTimeout(() => {
        tab.textContent = "";
        tab.className = "touch-tag";
      }, LEAVE_MS + 10);
    };

    const show = (el: Element, reason: Reason) => {
      if (lampUp) return;
      const text = wordsOf(el);
      if (!text) {
        hide();
        return;
      }
      window.clearTimeout(clearing);
      const swap = owner !== null || performance.now() - leftAt < SWAP_MS;
      owner = el;
      by = reason;
      tab.textContent = text;
      const box = el.getBoundingClientRect();
      const width = tab.offsetWidth;
      const height = tab.offsetHeight;
      const middle = box.left + box.width / 2;
      const left = Math.max(EDGE, Math.min(window.innerWidth - width - EDGE, middle - width / 2));
      // the side that faces the middle of the screen: under a control in the top half, over one in the bottom half
      let below = box.top + box.height / 2 < window.innerHeight / 2;
      if (below && box.bottom + GAP + height > window.innerHeight - EDGE) below = false;
      if (!below && box.top - GAP - height < EDGE) below = true;
      tab.style.left = `${Math.round(left)}px`;
      tab.style.top = `${Math.round(below ? box.bottom + GAP : box.top - GAP - height)}px`;
      tab.style.setProperty("--touch-notch", `${Math.round(Math.max(9, Math.min(width - 9, middle - left)))}px`);
      tab.className = `touch-tag touch-tag--${below ? "below" : "above"} ${swap ? "is-on" : "is-in"}`;
    };

    /** The control the keyboard is on, if it has a tag. A control focused by a press of the mouse does not count. */
    const focused = (): Element | null => {
      const at = document.activeElement;
      return at instanceof Element && at.matches(":focus-visible") ? tagged(at) : null;
    };

    /** After the pointer has left a control: the keyboard's control takes the tag back, or the tag goes. */
    const fallBack = () => {
      const el = focused();
      if (el) show(el, "focus");
      else hide();
    };

    // Where the first pointer cannot hover, touch.css prints each control's word under it instead, so a tag
    // would say it twice. It also keeps out the hover a browser reports after a tap, when a new screen
    // arrives under the place the finger was.
    const noHover = window.matchMedia("(hover: none)");

    // A tag follows the pointer only once it has moved. A screen that arrives under a pointer at rest
    // makes the browser report the pointer "over" whatever now lies there; that is not the player
    // pointing at it, so it shows nothing (and a tag the pointer had asked for goes).
    const moved = (event: PointerEvent) =>
      (pointerX >= 0 && (event.clientX !== pointerX || event.clientY !== pointerY)) ||
      (event.type === "pointermove" && (event.movementX !== 0 || event.movementY !== 0));

    const follow = (event: PointerEvent) => {
      const el = tagged(event.target);
      if (el) {
        if (el !== owner || by !== "pointer") show(el, "pointer");
      } else if (by === "pointer") fallBack();
    };

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === "touch" || noHover.matches) return;
      if (moved(event)) {
        pointerX = event.clientX;
        pointerY = event.clientY;
        follow(event);
      } else if (by === "pointer" && tagged(event.target) !== owner) fallBack();
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const real = moved(event);
      pointerX = event.clientX;
      pointerY = event.clientY;
      if (real && !noHover.matches) follow(event);
    };

    const onPointerGone = () => {
      if (by === "pointer") fallBack();
    };

    const onFocusIn = (event: FocusEvent) => {
      const el = event.target instanceof Element && event.target.matches(":focus-visible") ? tagged(event.target) : null;
      if (el) show(el, "focus");
      else if (by === "focus") hide();
    };

    const onFocusOut = () => {
      if (by === "focus") hide();
    };

    /** A press or a keystroke may have changed the control: its words, its place, or what lies over it. */
    const recheck = () => {
      window.requestAnimationFrame(() => {
        if (!owner) return;
        if (!owner.isConnected || !onScreen(owner)) {
          hide();
          return;
        }
        if (by === "pointer") {
          // something new under a pointer at rest gets no tag until the pointer moves (see `moved`)
          const under = tagged(document.elementFromPoint(pointerX, pointerY));
          if (under !== owner) {
            fallBack();
            return;
          }
        }
        // the keyboard's control may have moved with the page; any control may have changed its words
        if (by === "focus" || (by !== null && wordsOf(owner) !== tab.textContent)) show(owner, by);
      });
    };

    const onScroll = () => {
      if (by === "pointer" || by === "focus") recheck();
      followLamp();
    };

    const onResize = () => {
      hide();
      followLamp();
    };

    /** A finger on an object: a short buzz with the lift, where the phone allows it and the player has not asked for stillness. */
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== "touch" || !(event.target instanceof Element)) return;
      if (!event.target.closest(".touch-object") || !navigator.userActivation?.hasBeenActive) return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      if ("vibrate" in navigator) navigator.vibrate(12);
    };

    /* ----- a control that is new to the player introduces itself, once ----- */

    const met = new Set<string>(); // in this visit, whether or not the browser will remember it
    let screen: Element | null = null; // the play screen last seen, so a new one counts as an arrival
    let arrivedAt = performance.now();
    let waiting = 0;
    let scanning = 0;
    let introducing = false;

    const introduce = (list: Element[]) => {
      const el = list[0];
      if (!el) {
        introducing = false;
        return;
      }
      const id = el.getAttribute("data-tag-once") ?? "";
      if (!el.isConnected || !onScreen(el) || !wordsOf(el) || met.has(id)) {
        introduce(list.slice(1));
        return;
      }
      // not on a screen that has only just arrived, not over a reply that is arriving, and not over a tag
      // the pointer has asked for
      const settling = SETTLE_MS - (performance.now() - arrivedAt);
      // nor while a sheet or a file lies over its screen (the screen under it is inert), nor beside a teaching beat,
      // nor while the lamp is up
      if (settling > 0 || lineIsBusy() || by === "pointer" || covered(el) || document.querySelector(".coach-beat") || lampUp) {
        waiting = window.setTimeout(() => introduce(list), Math.max(700, settling));
        return;
      }
      met.add(id);
      markShown("seen", id);
      const box = el.getBoundingClientRect();
      sweep.style.left = `${Math.round(box.left)}px`;
      sweep.style.top = `${Math.round(box.top)}px`;
      sweep.style.width = `${Math.round(box.width)}px`;
      sweep.style.height = `${Math.round(box.height)}px`;
      sweep.style.borderRadius = getComputedStyle(el).borderRadius;
      sweep.classList.remove("is-on");
      void sweep.offsetWidth; // so the lamp crosses again for the next control
      sweep.classList.add("is-on");
      show(el, "intro");
      waiting = window.setTimeout(() => {
        sweep.classList.remove("is-on");
        if (by === "intro" && owner === el) fallBack();
        waiting = window.setTimeout(() => introduce(list.slice(1)), BETWEEN_MS);
      }, ALONE_MS);
    };

    const scan = () => {
      scanning = 0;
      const now = document.querySelector(".podium");
      if (now !== screen) {
        screen = now;
        arrivedAt = performance.now();
      }
      if (introducing) return;
      const fresh: Element[] = [];
      const ids = new Set<string>();
      for (const el of document.querySelectorAll("[data-tag-once][data-tag]")) {
        const id = el.getAttribute("data-tag-once") ?? "";
        if (!id || met.has(id) || ids.has(id) || !onScreen(el)) continue;
        if (wasShown("seen", id)) {
          met.add(id);
          continue;
        }
        ids.add(id);
        fresh.push(el);
        if (fresh.length === PER_ARRIVAL) break;
      }
      if (fresh.length === 0) return;
      introducing = true;
      introduce(fresh);
    };

    /** Something on the page changed: look again, but not more than twice a second. */
    const lookSoon = () => {
      if (scanning === 0) scanning = window.setTimeout(scan, 500);
    };

    /* ----- raise the lamp: every control the player can see lights and says its name ----- */

    const stillness = window.matchMedia("(prefers-reduced-motion: reduce)");
    const lit = new Map<Element, { glow: HTMLSpanElement; name: HTMLSpanElement }>();
    let held = false; // by the key, rather than for a while from the menu
    let lampTimer = 0;
    let lampFrame = 0;

    /** Lays the lamp's light over every control in sight. `fresh`: the lamp has just been raised, and its band crosses. */
    const paintLamp = (fresh: boolean) => {
      lampFrame = 0;
      if (fresh) {
        lamp.replaceChildren();
        lit.clear();
        if (!stillness.matches) {
          const band = document.createElement("span");
          band.className = "touch-lamp-band";
          lamp.appendChild(band);
        }
      }
      const controls = [...document.querySelectorAll("[data-tag]")].filter(inSight);
      for (const [el, parts] of lit) {
        if (controls.includes(el)) continue;
        parts.glow.remove();
        parts.name.remove();
        lit.delete(el);
      }
      const width = window.innerWidth;
      const height = window.innerHeight;
      const placed: Spot[] = [];
      const boxes = controls.map((el) => el.getBoundingClientRect());
      for (const [index, el] of controls.entries()) {
        const box = boxes[index];
        const middle = box.left + box.width / 2;
        let parts = lit.get(el);
        if (!parts) {
          // the band's middle runs from 15% of the screen off its left edge to 15% off its right; each control
          // lights as it passes, in steps of 120 ms. All at once where motion is unwelcome, or once the band has gone.
          const passing = (Math.max(0, Math.min(width, middle)) + width * 0.15) / (width * 1.3);
          const at = fresh && !stillness.matches ? Math.round((passing * LAMP_SWEEP_MS) / LAMP_STEP_MS) * LAMP_STEP_MS : 0;
          parts = { glow: document.createElement("span"), name: document.createElement("span") };
          parts.glow.className = "touch-lit";
          parts.name.className = "touch-lit-tag";
          parts.glow.style.setProperty("--touch-at", `${at}ms`);
          parts.name.style.setProperty("--touch-at", `${at}ms`);
          parts.glow.style.borderRadius = getComputedStyle(el).borderRadius;
          lamp.appendChild(parts.glow);
          lamp.appendChild(parts.name);
          lit.set(el, parts);
        }
        const { glow, name } = parts;
        glow.style.left = `${Math.round(box.left - 3)}px`;
        glow.style.top = `${Math.round(box.top - 3)}px`;
        glow.style.width = `${Math.round(box.width + 6)}px`;
        glow.style.height = `${Math.round(box.height + 6)}px`;
        const text = wordsOf(el);
        if (name.textContent !== text) name.textContent = text;
        name.hidden = !text;
        if (!text) continue;
        // its name where its tag would stand, on the side facing the middle of the screen, clear of the names
        // already placed: on either side, beside it, clear of the other controls if it can be; then lying over
        // one of them; then further out
        const w = name.offsetWidth;
        const h = name.offsetHeight;
        const left = Math.max(EDGE, Math.min(width - w - EDGE, middle - w / 2));
        const first = box.top + box.height / 2 < height / 2;
        let spot: (Spot & { below: boolean }) | null = null;
        for (const [strict, outs] of [
          [true, [0]],
          [false, [0, 1, 2, 3]],
        ] as const) {
          for (const out of outs) {
            if (spot) break;
            for (const below of [first, !first]) {
              const top = below ? box.bottom + GAP + out * (h + 4) : box.top - GAP - h - out * (h + 4);
              const here = { left, top, right: left + w, bottom: top + h };
              if (top < EDGE || here.bottom > height - EDGE || !placed.every((other) => apart(other, here))) continue;
              if (strict && !boxes.every((other, at) => at === index || apart(other, here))) continue;
              spot = { ...here, below };
              break;
            }
          }
        }
        if (!spot) {
          const top = Math.max(EDGE, Math.min(height - h - EDGE, first ? box.bottom + GAP : box.top - GAP - h));
          spot = { left, top, right: left + w, bottom: top + h, below: first };
        }
        placed.push(spot);
        name.style.left = `${Math.round(spot.left)}px`;
        name.style.top = `${Math.round(spot.top)}px`;
        name.style.setProperty("--touch-notch", `${Math.round(Math.max(9, Math.min(w - 9, middle - spot.left)))}px`);
        name.classList.toggle("touch-tag--below", spot.below);
        name.classList.toggle("touch-tag--above", !spot.below);
      }
    };

    /** Something moved or changed while the lamp is up: lay its light again, once a frame at most. */
    const followLamp = () => {
      if (lampUp && lampFrame === 0) lampFrame = window.requestAnimationFrame(() => paintLamp(false));
    };

    const lowerLamp = () => {
      window.clearTimeout(lampTimer);
      window.cancelAnimationFrame(lampFrame);
      lampFrame = 0;
      if (!lampUp) return;
      lampUp = false;
      held = false;
      lamp.classList.add("is-down");
      lampTimer = window.setTimeout(() => {
        lamp.replaceChildren();
        lit.clear();
        lamp.classList.remove("is-down");
      }, LAMP_LOWER_MS);
    };

    const raise = (byKey: boolean) => {
      window.clearTimeout(lampTimer);
      window.cancelAnimationFrame(lampFrame);
      lamp.classList.remove("is-down");
      hide();
      lampUp = true;
      held = byKey;
      paintLamp(true);
      sfx("glint", { gain: 0.35 });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing || !isLampKey(event) || typing(event.target)) return;
      if (lampUp && held) return;
      raise(true);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (held && typeof event.key === "string" && event.key.toLowerCase() === "h") lowerLamp();
    };

    const onHidden = () => {
      if (document.visibilityState !== "visible") lowerLamp();
    };

    const onBlur = () => {
      hide();
      lowerLamp();
    };

    // From the menu: once its sheet has closed, for a while.
    lampFor = (ms: number) => {
      window.clearTimeout(lampTimer);
      const until = performance.now() + LAMP_WAIT_MS;
      const attempt = () => {
        if (document.querySelector('[aria-modal="true"]') && performance.now() < until) {
          lampTimer = window.setTimeout(attempt, 100);
          return;
        }
        raise(false);
        lampTimer = window.setTimeout(lowerLamp, ms);
      };
      attempt();
    };

    const onClick = () => {
      recheck();
      lookSoon();
    };

    // A paper or a sheet that opens after a click (it may take a moment to lift) takes the tag away with
    // the screen it covers, even while the pointer rests where the click was. The lamp's own light is not news.
    const watcher = new MutationObserver((records) => {
      if (records.every((record) => lamp.contains(record.target))) return;
      if (owner && covered(owner)) hide();
      followLamp();
      lookSoon();
    });
    watcher.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-tag-once", "data-pane", "inert", "aria-modal"],
    });
    lookSoon();

    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
    document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    document.documentElement.addEventListener("pointerleave", onPointerGone);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("input", recheck, true);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("blur", onBlur);
    return () => {
      watcher.disconnect();
      lampFor = null;
      window.clearTimeout(clearing);
      window.clearTimeout(waiting);
      window.clearTimeout(scanning);
      window.clearTimeout(lampTimer);
      window.cancelAnimationFrame(lampFrame);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("visibilitychange", onHidden);
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.documentElement.removeEventListener("pointerleave", onPointerGone);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("input", recheck, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  // For the eye only: every control keeps its own accessible name.
  return (
    <div className="touch-tags" aria-hidden="true">
      <span ref={sweepRef} className="touch-sweep" />
      <span ref={tabRef} className="touch-tag" />
      <div ref={lampRef} className="touch-lamp" />
    </div>
  );
}

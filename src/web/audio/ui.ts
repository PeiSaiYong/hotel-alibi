/**
 * Sounds for the things the player touches. One listener for the whole page
 * decides what a click sounds like from what was clicked, so no button has to
 * ask for its own sound. An element can name one with data-sfx="...", or stay
 * silent with data-sfx="none".
 */
import { sfx, type SfxName } from "./sfx";

const CONTROLS =
  "button, a[href], summary, [role='button'], [role='tab'], input[type='radio'], input[type='checkbox'], input[type='range']";

function soundFor(control: Element): SfxName | null {
  if (control.matches(".composer__send, .cold__skip, input[type='range']")) return null;
  if (control.matches(".tabs__tab, .file__tab, [role='tab']")) return "tab";
  // paper picked up off the desk, in any of the places it lies
  if (control.matches(".glint, .chit, .desk__item")) return "paper";
  if (control.closest(".inspect")) return "paperDown";
  if (control.matches("[aria-label^='Close'], .autopsy__close")) return "close";
  return "tap";
}

/** Starts listening. Returns the function that stops it. */
export function installUiSounds(): () => void {
  const onClick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const marked = target.closest<HTMLElement>("[data-sfx]");
    const control = target.closest(CONTROLS);
    if (marked) {
      const name = marked.dataset.sfx;
      if (name && name !== "none") sfx(name as SfxName, { at: marked });
      return;
    }
    if (!control || control.matches(":disabled, [aria-disabled='true']")) return;
    const name = soundFor(control);
    if (!name) return;
    sfx(name, { at: control });
  };
  // in the capture phase, so a control is heard as it was before the click changed it
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}

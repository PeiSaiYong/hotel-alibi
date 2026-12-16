import { TEACH_BEATS } from "../lib/copy";

/** Available on request in the menu. Never interrupts a live call. */
export function HowToPlay() {
  return (
    <ol className="coach-howto">
      {TEACH_BEATS.map((text) => <li key={text}>{text}</li>)}
    </ol>
  );
}

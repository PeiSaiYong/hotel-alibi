import { useState } from "react";
import type { TrailState } from "../lib/storage";

export const TRAIL_SLIPS = [
  { id: "valet", source: "Valet stub", text: "A second car waited in the alley for Vesper’s party.", linked: false },
  { id: "account", source: "Dinner receipt", text: "Hotel management prepaid Vesper’s dinner to get her here in person.", linked: true },
  { id: "key", source: "Room key", text: "Julian kept a fourth-floor suite under a false name.", linked: false },
  { id: "supper", source: "Dining ledger", text: "Mr. Vane ordered supper for himself and Julian’s wife in Suite 909.", linked: true },
  { id: "trace", source: "Sloan’s trace", text: "All three warnings came from Suite 909’s private Wi-Fi at 6:00 PM.", linked: true },
  { id: "envelope", source: "Courier log", text: "A sealed envelope was meant for Sloan’s booth alone.", linked: false },
] as const;

type SlipId = (typeof TRAIL_SLIPS)[number]["id"];
type Result = Exclude<TrailState, "ready">;

export function checkTrail(picks: readonly SlipId[], retry: boolean): Result {
  const solved = picks.length === 3 && TRAIL_SLIPS.every((slip) => picks.includes(slip.id) === slip.linked);
  return solved ? "solved" : retry ? "missed" : "retry";
}

interface BoardProps {
  retry: boolean;
  initialPicks?: string[];
  onPicksChange?: (picks: SlipId[]) => void;
  busy?: boolean;
  onResult: (result: Result) => void;
}

function validPicks(ids: string[] = []): SlipId[] {
  return TRAIL_SLIPS.filter(({ id }) => ids.includes(id)).slice(0, 3).map(({ id }) => id);
}

export function PreAct5TrailBoard({ retry, initialPicks, onPicksChange, busy, onResult }: BoardProps) {
  const [localPicks, setLocalPicks] = useState(() => validPicks(initialPicks));
  // With device saves the parent also receives edits from other tabs.
  const picks = onPicksChange ? validPicks(initialPicks) : localPicks;
  const full = picks.length === 3;

  function change(next: SlipId[]) {
    if (onPicksChange) onPicksChange(next);
    else setLocalPicks(next);
  }

  function toggle(id: SlipId) {
    if (picks.includes(id)) change(picks.filter((item) => item !== id));
    else if (!full) change([...picks, id]);
  }

  return (
    <main className="trail-board" aria-labelledby="trail-title">
      <div className="trail-board__file">
        <p className="trail-board__folio">Before Act 5 · Suite 909</p>
        <h1 id="trail-title" tabIndex={-1} autoFocus>Connect Tonight’s Trail</h1>
        <p className="trail-board__brief">
          Which three clues show someone inside the hotel arranged the 6:00 PM warnings against you?
        </p>
        <div className="trail-board__slips" role="group" aria-label="Choose three evidence slips">
          {TRAIL_SLIPS.map(({ id, source, text }, index) => {
            const picked = picks.includes(id);
            return (
              <button
                type="button"
                key={id}
                className="trail-slip"
                aria-pressed={picked}
                aria-disabled={full && !picked}
                onClick={() => toggle(id)}
              >
                <span className="trail-slip__source">
                  <span>0{index + 1} · {source}</span>
                  <span className="trail-slip__mark" aria-hidden="true">{picked ? "✓" : ""}</span>
                </span>
                {text}
              </button>
            );
          })}
        </div>
        <div className="trail-board__foot">
          <div role="status">
            <p>{picks.length} of 3 selected · {retry ? "Last attempt" : "2 attempts"}</p>
            <p>{retry ? "Those clues don’t match. Try a different set." : "Pick three to earn a bonus hint in the Player Guide."}</p>
          </div>
          <button type="button" className="trail-board__skip" disabled={busy} onClick={() => onResult("skipped")}>
            Skip to the call
          </button>
          <button type="button" className="btn btn--primary" disabled={busy || !full} onClick={() => {
            const result = checkTrail(picks, retry);
            if (result === "retry") change([]);
            onResult(result);
          }}>
            Check the trail
          </button>
        </div>
      </div>
    </main>
  );
}

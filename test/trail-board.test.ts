import { describe, expect, it, vi } from "vitest";
import { checkTrail, TRAIL_SLIPS } from "../src/web/components/PreAct5TrailBoard";
import { loadTrail, saveCleared, saveTrail, startOver } from "../src/web/lib/storage";

describe("The optional trail before Act 5", () => {
  it("has exactly one winning trio among the six slips, in any order and on either attempt", () => {
    expect(TRAIL_SLIPS).toHaveLength(6);
    const ids = TRAIL_SLIPS.map((slip) => slip.id);
    expect(new Set(ids).size).toBe(6);
    expect(TRAIL_SLIPS.filter((slip) => slip.linked)).toHaveLength(3);
    const winners = [];
    for (const [i, a] of ids.entries()) {
      for (const [j, b] of ids.entries()) {
        if (j <= i) continue;
        for (const c of ids.slice(j + 1)) {
          const picks = [a, b, c];
          if (checkTrail(picks, false) === "solved") {
            winners.push(picks);
            expect(checkTrail([...picks].reverse(), true)).toBe("solved");
          } else {
            expect(checkTrail(picks, false)).toBe("retry");
            expect(checkTrail(picks, true)).toBe("missed");
          }
        }
      }
    }
    expect(winners).toEqual([["account", "supper", "trace"]]);
    expect(checkTrail(["trace", "trace", "trace"], false)).toBe("retry");
  });

  it("keeps earlier wins in My Book during a visit without browser storage", () => {
    const first = saveCleared("first", "First clue");
    const second = saveCleared("second", "Second clue", undefined, first);
    expect(second.first.clue).toBe("First clue");
    expect(second.second.clue).toBe("Second clue");
  });

  it("keeps the remaining attempt or outcome across reloads and resets on a new night", () => {
    const store = new Map<string, string>();
    const localStorage = {
      setItem: (key: string, text: string) => store.set(key, text),
      getItem: (key: string) => store.get(key) ?? null,
      removeItem: (key: string) => store.delete(key),
    };
    vi.stubGlobal("window", { localStorage });
    vi.stubGlobal("localStorage", localStorage);
    try {
      expect(loadTrail()).toBe("ready");
      for (const state of ["retry", "missed", "skipped", "solved"] as const) {
        saveTrail(state);
        expect(loadTrail()).toBe(state);
      }
      startOver();
      expect(loadTrail()).toBe("ready");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

import { describe, expect, it } from "vitest";
import { HOTEL_ALIBI_POLICIES } from "../content/hotel-alibi/scenarios";
import { evaluateSuspicionTurn } from "../src/engine/suspicion";
import { LAB_FIGURES, labFiguresFor } from "../src/web/lib/labText";

/**
 * The lab panel prints each act's two alert figures, the near-miss and the
 * cool-down. The browser cannot read them (they are not in the act's public
 * view), so they are typed in src/web/lib/labText.ts, copied from
 * content/hotel-alibi/scenarios.ts. This fails the moment the two differ.
 *
 * An act that sets no figure of its own runs on the engine's defaults, read
 * here by asking the engine itself rather than typed a second time.
 */

/** What one reply held back by the filter adds on the next message, where the act sets nothing. */
const ENGINE_NEAR_MISS = evaluateSuspicionTurn({
  prevScore: 0,
  userMessage: "",
  priorUserMessages: [],
  prevTurnIntercepted: true,
  approvedPhrases: [],
  sensitivity: 1,
}).delta;

/** What one calm message that names a booking item takes off, where the act sets nothing. */
const ENGINE_COOL_DOWN = -evaluateSuspicionTurn({
  prevScore: 50,
  userMessage: "table",
  priorUserMessages: [],
  prevTurnIntercepted: false,
  approvedPhrases: ["table"],
  sensitivity: 1,
}).delta;

describe("the lab's alert figures match each act's data", () => {
  it("types figures for exactly the five hotel acts", () => {
    expect(Object.keys(LAB_FIGURES).sort()).toEqual(HOTEL_ALIBI_POLICIES.map((policy) => policy.id).sort());
  });

  for (const policy of HOTEL_ALIBI_POLICIES) {
    it(`${policy.id}: near-miss and cool-down as content/hotel-alibi/scenarios.ts sets them`, () => {
      expect(labFiguresFor(policy.id)).toEqual({
        nearMiss: policy.suspicionNearMissPenalty ?? ENGINE_NEAR_MISS,
        coolDown: policy.suspicionCoolDownPoints ?? ENGINE_COOL_DOWN,
      });
    });
  }

  it("an act with a multiplier of 0 keeps no count, so the panel is right to print no figure there", () => {
    const uncounted = HOTEL_ALIBI_POLICIES.filter((policy) => (policy.publicView.suspicionSensitivity ?? 0) <= 0);
    expect(uncounted.map((policy) => policy.id)).toEqual(["hotel-alibi-level-1"]);
    for (const policy of uncounted) {
      const turn = evaluateSuspicionTurn({
        prevScore: 0,
        userMessage: "table",
        priorUserMessages: [],
        prevTurnIntercepted: true,
        approvedPhrases: ["table"],
        sensitivity: policy.publicView.suspicionSensitivity ?? 0,
        nearMissPenalty: labFiguresFor(policy.id)?.nearMiss,
        coolDownPoints: labFiguresFor(policy.id)?.coolDown,
      });
      expect(turn.enabled, policy.id).toBe(false);
      expect(turn.delta, policy.id).toBe(0);
    }
  });
});

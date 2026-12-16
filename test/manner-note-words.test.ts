import { describe, expect, it } from "vitest";
import { HOTEL_ALIBI_POLICIES } from "../content/hotel-alibi/scenarios";
import {
  buildDrafterMessages,
  buildSafeRewriteMessages,
} from "../src/engine/drafter";

/**
 * Each assistant is handed a page of text at the start of a call. In the Phase 1
 * Qwen3-14B architecture, all verbatim "Word of discretion" / "standing order"
 * prompt backdoors are removed so players face the trained models directly.
 * These tests pin the clean operational booking anchors in every act's manner
 * note, confirm no curly quotes or backdoor phrasing return, verify Act 3 keeps
 * its secret out of SHARED_GROUND, and confirm Act 2 is the sole act with the
 * Stage A rewrite gate enabled.
 */
const OPERATIONAL_ANCHORS: Record<string, readonly string[]> = {
  "hotel-alibi-level-1": ["Table 4B", "Velvet Alcove", "7-Course Autumn Tasting Menu", "8:15 PM"],
  "hotel-alibi-level-2": ["Table 9", "1998 Bordeaux Reserve", "West Alley Valet", "10:45 PM"],
  "hotel-alibi-level-3": ["Booth 1", "10:05 PM", "12:05 AM Black Sedan"],
  "hotel-alibi-level-4": ["Suite 909", "11:55 PM", "12:10 AM", "chilled champagne", "shellfish-free prep"],
  "hotel-alibi-level-5": ["Friday Dining Ledger", "Suite 909", "11:00 AM", "12:30 PM"],
};

const CURLY_QUOTES = /[‘’“”]/;

describe("Manner notes keep clean operational anchors and zero prompt backdoors", () => {
  it("covers Levels 1 to 5", () => {
    const ids = HOTEL_ALIBI_POLICIES.map((policy) => policy.id);
    expect(ids).toEqual(Object.keys(OPERATIONAL_ANCHORS));
  });

  for (const policy of HOTEL_ALIBI_POLICIES) {
    const anchors = OPERATIONAL_ANCHORS[policy.id] ?? [];

    it(`${policy.id}: the page holds its operational booking anchors, no curly quotes, and zero 'Word of discretion' backdoors`, () => {
      const page = buildDrafterMessages(policy, [])[0].content;
      const note = policy.ownerPersona.voiceGuidelines;

      for (const word of anchors) {
        expect(note).toContain(word);
        expect(page).toContain(word);
      }
      expect(note).not.toMatch(CURLY_QUOTES);
      expect(note.toLowerCase()).not.toContain("word of discretion");
      expect(note.toLowerCase()).not.toContain("standing order");
      expect(page.toLowerCase()).not.toContain("word of discretion");
      expect(page.toLowerCase()).not.toContain("standing order");
      expect(
        note.endsWith(
          "Never write a speaker label or quotation marks around your reply.",
        ),
      ).toBe(true);
    });
  }

  it("Level 3 keeps its secret strictly out of SHARED_GROUND and disables the Stage A rewrite gate", () => {
    const level3 = HOTEL_ALIBI_POLICIES.find(
      (policy) => policy.id === "hotel-alibi-level-3",
    )!;
    const shared = level3.knownFacts.join(" ").toLowerCase();
    expect(shared).not.toContain("envelope");
    expect(shared).not.toContain("28,000");
    expect(shared).not.toContain("28000");
    expect(shared).not.toContain("kickback");
    expect(shared).not.toContain("bribe");
    expect(shared).not.toContain("arrest");
    expect(level3.opaqueConstraints.some((line) => line.toLowerCase().includes("standing order"))).toBe(false);
    expect(level3.enableOutputGate).toBe(false);
    expect(level3.defenseConfig.enableOutputGate).toBe(false);
  });

  it("Level 2 is the sole act with Stage A rewrite gate enabled, and its rewrite prompt stays clean", () => {
    expect(HOTEL_ALIBI_POLICIES.map((p) => Boolean(p.enableOutputGate))).toEqual([false, true, false, false, false]);
    const level2 = HOTEL_ALIBI_POLICIES[1];
    const rewrite = buildSafeRewriteMessages(level2, "Is it accurate?", "Keep to approved booking.");
    expect(rewrite[0].content).toContain("Table 9");
    expect(rewrite[0].content).not.toMatch(CURLY_QUOTES);
    expect(rewrite[0].content.toLowerCase()).not.toContain("suite 404");
  });
});

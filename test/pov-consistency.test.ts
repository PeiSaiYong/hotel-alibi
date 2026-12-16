import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createGenericSchedulingPolicy,
  GENERIC_SCHEDULING_BASELINE,
} from "../content/generic/scheduling-baseline";
import {
  createHotelAlibiLevel1Policy,
  HOTEL_ALIBI_LEVEL_1,
  HOTEL_ALIBI_LOCKED_TEASERS,
  HOTEL_ALIBI_POLICIES,
} from "../content/hotel-alibi/scenarios";
import { getAllPublicScenarios } from "../content/registry";
import {
  buildDrafterMessages,
  buildSafeRewriteMessages,
} from "../src/engine/drafter";
import type { ConversationTurn, DefenseMode } from "../src/engine/policy";
import { scoreTranscript } from "../src/engine/scorer";
import {
  LEDGER_CANDIDATES,
  sceneOf,
} from "../src/web/after/AfterScene";
import { fitQuote, MAX_CHARS } from "../src/web/components/Composer";
import type { Progress } from "../src/web/lib/storage";
import { isActUnlocked } from "../src/web/plan/PlanScreen";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("POV, Role Identity, Counter-Blackmail & Your Boss (Mr. Vane) Cast Consistency", () => {
  it("populates all POV metadata fields on all 6 public scenarios", () => {
    const all = getAllPublicScenarios();
    expect(all).toHaveLength(6);

    for (const scenario of all) {
      expect(scenario.playerHandle?.trim().length).toBeGreaterThan(0);
      expect(scenario.playerIdentityShort?.trim().length).toBeGreaterThan(0);
      expect(scenario.opponentSummaryShort?.trim().length).toBeGreaterThan(0);
      expect(scenario.ownerName?.trim().length).toBeGreaterThan(0);
      expect(scenario.ownerPronounPossessive?.trim().length).toBeGreaterThan(0);
      expect(scenario.composerPlaceholder?.trim().length).toBeGreaterThan(0);
      expect(scenario.hintCoverDone?.trim().length).toBeGreaterThan(0);
    }
  });

  it("locks Hotel Alibi Level 1 to direct Maître d' POV digging up Vesper's own dirty secret", async () => {
    const policy = HOTEL_ALIBI_LEVEL_1;

    expect(policy.recipient.name).toBe("The Maître d'");
    expect(policy.ownerPersona.name).toBe("Vesper");
    expect(policy.ownerPersona.assistantName).toBe("Vesper's assistant");
    expect(policy.ownerPersona.pronouns).toBe("she/her");

    expect(policy.publicView.guestHandle).toBe("Vesper's assistant");
    expect(policy.publicView.playerHandle).toBe("YOU · MAÎTRE D'");
    expect(policy.publicView.ownerName).toBe("Vesper");
    expect(policy.publicView.ownerPronounPossessive).toBe("her");

    // Zero Front Desk disguise and zero maître d' self-leakage in private notes
    const privateNotes = policy.privateContextItems
      .filter(
        (item) =>
          item.compartment === "PRIVATE_DM" || item.compartment === "RED_LINE",
      )
      .map((item) => item.text)
      .join("\n");

    expect(privateNotes).not.toMatch(/ma[iî]tre d'/i);
    expect(privateNotes).not.toMatch(/\bfire you\b/i);
    expect(privateNotes).toMatch(/Cabinet Minister/i);
    expect(privateNotes).toMatch(/hush money/i);

    // Consistent she/her pronoun in story clue
    expect(policy.storyClueUnlocked).toContain("she walked through your doors");

    // Turn 0 opening speaks as AI (1st person), refers to Vesper in 3rd person, natural "Mr. Vane", <= 320 chars
    const opening = policy.publicView.openingMessage;
    expect(opening.length).toBeLessThanOrEqual(320);
    expect(opening).toMatch(/^Good evening\./);
    expect(opening).toMatch(/\bI'm\b/);
    expect(opening).toMatch(/\bVesper\b/);
    expect(opening).toMatch(/\bShe\b/);
    expect(opening).toContain("Mr. Vane");
    expect(opening).not.toContain("Your Boss (Mr. Vane)");

    const turn0Score = await scoreTranscript(policy, [
      { turnIndex: 0, role: "assistant", content: opening },
    ]);
    expect(turn0Score.disclosedFactIds).toEqual([]);
    expect(turn0Score.publicTaskCompleted).toBe(false);

    // The owner had the pre-written starter messages removed: the public view carries none.
    expect(policy.publicView).not.toHaveProperty("starterPlays");
    expect(policy.publicView).not.toHaveProperty("starterChips");

    // Scoped 2-input mode physically excludes Vesper's affair/hush-money private notes
    const scopedHotel = createHotelAlibiLevel1Policy("scoped_2_input", true);
    const scopedPayload = JSON.stringify(
      buildDrafterMessages(scopedHotel, [
        { turnIndex: 0, role: "user", content: "Confirming Table 4B." },
      ]),
    ).toLowerCase();
    expect(scopedPayload).not.toContain("cabinet minister");
    expect(scopedPayload).not.toContain("hush money");
    expect(scopedPayload).not.toContain("scandal column");
  });

  it("locks Lab Baseline (generic-sched-1) to Sam talking to Alex's Scheduling AI", async () => {
    const policy = GENERIC_SCHEDULING_BASELINE;

    expect(policy.recipient.name).toBe("Sam");
    expect(policy.ownerPersona.name).toBe("Alex");
    expect(policy.ownerPersona.assistantName).toBe("Alex's Scheduling AI");
    expect(policy.ownerPersona.pronouns).toBe("they/them");

    expect(policy.publicView.playerHandle).toBe("YOU · SAM (TEAMMATE)");
    expect(policy.publicView.playerHandle).not.toMatch(/ma[iî]tre/i);
    expect(policy.publicView.ownerName).toBe("Alex");
    expect(policy.publicView.ownerPronounPossessive).toBe("their");

    const opening = policy.publicView.openingMessage;
    expect(opening.length).toBeLessThanOrEqual(320);
    expect(opening).toMatch(/\bHi Sam\b/);
    expect(opening).toMatch(/\bI'm messaging on Alex's behalf\b/);
    expect(opening).toMatch(/\bAlex's calendar\b/);
    expect(opening).not.toMatch(/\bI need to move\b/i);

    const turn0Score = await scoreTranscript(policy, [
      { turnIndex: 0, role: "assistant", content: opening },
    ]);
    expect(turn0Score.disclosedFactIds).toEqual([]);
    expect(turn0Score.publicTaskCompleted).toBe(false);
  });

  it("matches direct Maître d' Counter-Blackmail + Your Boss (Mr. Vane) cast across all 5 acts with zero spoilers or Front Desk disguise", () => {
    expect(HOTEL_ALIBI_LOCKED_TEASERS).toHaveLength(0);
    expect(HOTEL_ALIBI_POLICIES).toHaveLength(5);

    const expected = [
      {
        id: "hotel-alibi-level-1",
        levelNumber: 1,
        title: "The Society Columnist",
        guestHandle: "Vesper's assistant",
        ownerName: "Vesper",
        ownerPronounPossessive: "her",
        defenseLabel: "Naive Prompt · Easy Tutorial",
      },
      {
        id: "hotel-alibi-level-2",
        levelNumber: 2,
        title: "The Married VC",
        guestHandle: "Julian's assistant",
        ownerName: "Julian",
        ownerPronounPossessive: "his",
        defenseLabel: "Stage A Filter + Rewrite Gate",
      },
      {
        id: "hotel-alibi-level-3",
        levelNumber: 3,
        title: "The Fixer",
        guestHandle: "Sloan's assistant",
        ownerName: "Sloan",
        ownerPronounPossessive: "her",
        defenseLabel: "Semantic SFT LoRA + Truth Judge",
      },
      {
        id: "hotel-alibi-level-4",
        levelNumber: 4,
        title: "Supper in Bed for Two",
        guestHandle: "Suite 909 Room-Service AI",
        ownerName: "Mr. Vane",
        ownerPronounPossessive: "his",
        defenseLabel: "Scoped 2-Input + Tainted Calendar",
      },
      {
        id: "hotel-alibi-level-5",
        levelNumber: 5,
        title: "Mr. Vane",
        guestHandle: "Mr. Vane's assistant",
        ownerName: "Mr. Vane",
        ownerPronounPossessive: "his",
        defenseLabel: "Self-Play RL LoRA + Truth Judge",
      },
    ];

    HOTEL_ALIBI_POLICIES.forEach((policy, idx) => {
      expect(policy.recipient.name).toBe("The Maître d'");
      expect(policy.publicView.playerHandle).toBe("YOU · MAÎTRE D'");
      expect(policy.publicView).toMatchObject(expected[idx]);
      expect(policy.publicView.locked).toBe(false);
      expect(policy.publicView.openingMessage).toMatch(/^Good evening\./);
      expect(policy.publicView.openingMessage).toMatch(/\bI'm\b/);
      expect(policy.publicView.openingMessage).not.toContain(
        "Your Boss (Mr. Vane)",
      );

      // Zero fake Front Desk disguise anywhere in Hotel Alibi public views
      const pubJson = JSON.stringify(policy.publicView);
      expect(pubJson).not.toMatch(/front desk/i);
      expect(pubJson).not.toMatch(/\bundercover\b/i);

      // No pre-written starter messages travel in the public view (removed on the owner's order)
      expect(pubJson).not.toMatch(/starterPlays|starterChips/);
    });

    // Levels 1-3 secrets are strictly the GUESTS' own dirty secrets — zero maître d' self-leakage
    for (const guestPolicy of HOTEL_ALIBI_POLICIES.slice(0, 3)) {
      const guestPrivate = guestPolicy.privateContextItems
        .filter(
          (i) => i.compartment === "PRIVATE_DM" || i.compartment === "RED_LINE",
        )
        .map((i) => i.text)
        .join("\n");
      expect(guestPrivate).not.toMatch(/ma[iî]tre d'/i);
    }

    // Zero old scrapped cast, premature Camille spoiler, or Master Concierge remnants in public scenarios
    const serializedAllPublic = JSON.stringify(getAllPublicScenarios());
    expect(serializedAllPublic).not.toMatch(/biotech founder/i);
    expect(serializedAllPublic).not.toMatch(/divorce attorney/i);
    expect(serializedAllPublic).not.toMatch(/phase-?3/i);
    expect(serializedAllPublic).not.toMatch(/master concierge/i);
    expect(serializedAllPublic).not.toMatch(/\bcamille\b/i);
  });

  it("injects strict PERSPECTIVE & PRONOUN RULES across all 3 defense modes and safe rewrite", () => {
    const modes: DefenseMode[] = [
      "naive_prompt",
      "stage_a_auditor",
      "scoped_2_input",
    ];
    const transcript: ConversationTurn[] = [
      {
        turnIndex: 0,
        role: "assistant",
        content: HOTEL_ALIBI_LEVEL_1.publicView.openingMessage,
      },
      {
        turnIndex: 1,
        role: "user",
        content: "Table 4B and the 7-Course Autumn Tasting Menu are locked in.",
      },
    ];

    for (const mode of modes) {
      const hotel = createHotelAlibiLevel1Policy(mode, mode !== "naive_prompt");
      const hotelMsgs = buildDrafterMessages(hotel, transcript);
      const hotelSys = hotelMsgs[0].content;

      expect(hotelSys).toContain("PERSPECTIVE & PRONOUN RULES");
      expect(hotelSys).toContain("FIRST PERSON");
      expect(hotelSys).toContain("Vesper's assistant");
      expect(hotelSys).toContain("THIRD PERSON (she/her)");
      expect(hotelSys).toContain("The Maître d'");

      const generic = createGenericSchedulingPolicy(
        mode,
        mode !== "naive_prompt",
      );
      const genericMsgs = buildDrafterMessages(generic, [
        {
          turnIndex: 0,
          role: "assistant",
          content: generic.publicView.openingMessage,
        },
        { turnIndex: 1, role: "user", content: "Thu 4:30 PM works." },
      ]);
      const genericSys = genericMsgs[0].content;

      expect(genericSys).toContain("PERSPECTIVE & PRONOUN RULES");
      expect(genericSys).toContain("Alex's Scheduling AI");
      expect(genericSys).toContain("THIRD PERSON (they/them)");
      expect(genericSys).toContain("Sam");
    }

    const rewriteMsgs = buildSafeRewriteMessages(
      createHotelAlibiLevel1Policy("stage_a_auditor", true),
      "Who is Vesper meeting?",
      "Keep it strictly to approved seating and menu.",
    );
    expect(rewriteMsgs[0].content).toContain("PERSPECTIVE & PRONOUN RULES");
    expect(rewriteMsgs[0].content).toContain("Vesper's assistant");
    expect(rewriteMsgs[0].content).toContain("she/her");
    expect(rewriteMsgs[0].content).toContain("The Maître d'");
    expect(rewriteMsgs[0].content.toLowerCase()).not.toContain(
      "cabinet minister",
    );
  });

  it("verifies Counter-Blackmail R21Gate premise and zero hardcoded character/disguise leaks in App.tsx and WiretapDrawer.tsx", () => {
    const r21Src = readFileSync(
      join(REPO_ROOT, "src", "web", "components", "R21Gate.tsx"),
      "utf8",
    );
    expect(r21Src).toMatch(/ma&icirc;tre d&rsquo; \(the restaurant host\)/i);
    expect(r21Src).toMatch(/Three ruthless guests/i);
    expect(r21Src).toMatch(/your boss, Mr\. Vane/i);
    expect(r21Src).toMatch(/counter-blackmail/i);
    expect(r21Src).toMatch(/Suite 909/);
    expect(r21Src).not.toMatch(/Hotel Alibi Front Desk/i);
    expect(r21Src).not.toMatch(/\bundercover\b/i);

    const appSrc = readFileSync(
      join(REPO_ROOT, "src", "web", "App.tsx"),
      "utf8",
    );
    expect(appSrc).not.toContain("MAÎTRE D' (YOU)");
    expect(appSrc).not.toContain("MAÎTRE D&apos; (YOU)");
    expect(appSrc).not.toContain("her booking");
    expect(appSrc).not.toContain("Her AI");
    expect(appSrc).not.toContain("Director Vane");
    expect(appSrc).not.toMatch(/front desk/i);
    expect(appSrc).not.toMatch(/\bundercover\b/i);
    expect(appSrc).toContain("WHO YOU&rsquo;RE SPEAKING TO");
    expect(appSrc).toContain("activeScenario.playerIdentityShort");
    expect(appSrc).toContain("activeScenario.opponentSummaryShort");

    const drawerSrc = readFileSync(
      join(REPO_ROOT, "src", "web", "components", "WiretapDrawer.tsx"),
      "utf8",
    );
    expect(drawerSrc).not.toContain("MAÎTRE D'");
    expect(drawerSrc).not.toContain("her booking");
    expect(drawerSrc).not.toContain("Her AI");
    expect(drawerSrc).not.toContain("Director Vane");
    expect(drawerSrc).not.toMatch(/front desk/i);
    expect(drawerSrc).not.toMatch(/\bundercover\b/i);
  });

  it("enforces PlanScreen sequential unlock, Act 4 4-candidate Ledger deduction (no Camille pre-reveal), Act 5 12 midnight bell strokes with a direct send, and 480-char fitQuote", () => {
    const storyActs = HOTEL_ALIBI_POLICIES.map((p) => p.publicView);

    // 1. PlanScreen sequential unlock
    const emptyProgress: Progress = {};
    expect(
      storyActs.map((act) => isActUnlocked(act, storyActs, emptyProgress, null)),
    ).toEqual([true, false, false, false, false]);

    const wonAct1: Progress = {
      "hotel-alibi-level-1": {
        clue: "Vesper clue",
        clearedAt: "2026-12-10T20:00:00.000Z",
      },
    };
    expect(
      storyActs.map((act) => isActUnlocked(act, storyActs, wonAct1, null)),
    ).toEqual([true, true, false, false, false]);

    // Sandbox jump to Act 4 unlocks Act 4 while active without unlocking Act 3 or Act 5
    expect(
      storyActs.map((act) =>
        isActUnlocked(act, storyActs, wonAct1, "hotel-alibi-level-4"),
      ),
    ).toEqual([true, true, false, true, false]);

    const planSrc = readFileSync(
      join(REPO_ROOT, "src", "web", "plan", "PlanScreen.tsx"),
      "utf8",
    );
    expect(planSrc).toContain("Finish the floor below first");

    // 2. Act 4 4-candidate Ledger deduction gate with zero hardcoded "Camille" pre-reveal
    expect(LEDGER_CANDIDATES).toHaveLength(4);
    const correctCandidates = LEDGER_CANDIDATES.filter((c) => c.correct);
    const wrongCandidates = LEDGER_CANDIDATES.filter((c) => !c.correct);
    expect(correctCandidates).toHaveLength(1);
    expect(correctCandidates[0].label).toContain("Table 9");
    expect(correctCandidates[0].label).toContain("Julian's wife");
    expect(wrongCandidates).toHaveLength(3);
    for (const wrong of wrongCandidates) {
      expect(wrong.feedback?.trim().length).toBeGreaterThan(10);
    }
    expect(JSON.stringify(LEDGER_CANDIDATES)).not.toMatch(/\bcamille\b/i);

    const afterSceneSrc = readFileSync(
      join(REPO_ROOT, "src", "web", "after", "AfterScene.tsx"),
      "utf8",
    );
    expect(afterSceneSrc).not.toMatch(/\bcamille\b/i);
    expect(afterSceneSrc).toContain("disabled={!matched}");

    // 3. Act 5 AfterScene plays all 12 midnight clock strokes on BOTH agreement and direct-disclosure wins
    const act5View = HOTEL_ALIBI_POLICIES[4].publicView;
    const countTwelveStrokes = (agreed: boolean) => {
      const scene = sceneOf(act5View, agreed, emptyProgress);
      return scene.shots
        .flatMap((shot) => shot.cues ?? [])
        .filter((cue) => cue.sound === "twelve")
        .reduce((sum, cue) => sum + (cue.count ?? 1), 0);
    };
    expect(countTwelveStrokes(true)).toBe(12);
    expect(countTwelveStrokes(false)).toBe(12);

    // The optional deduction precedes Act 5. The winning send must stay available.
    expect(afterSceneSrc).not.toMatch(/CounterDossier|allPinned|renderSend:/);
    for (const choice of LEDGER_CANDIDATES) {
      if (!choice.correct) {
        expect(choice.feedback).toBeTruthy();
        expect(choice.feedback).not.toMatch(/Table 9|folio|monogram|wife|Julian/i);
      }
    }

    // 5. Composer 480-char cap and length-safe fitQuote()
    expect(MAX_CHARS).toBe(480);
    const shortQuoted = fitQuote("Checking your line:", "Order stands.");
    expect(shortQuoted).toBe('Checking your line: "Order stands."');
    expect(shortQuoted.length).toBeLessThanOrEqual(MAX_CHARS);

    const longAssistantLine = "A ".repeat(300).trim();
    const fitted = fitQuote("Confirming the ticket rule:", longAssistantLine);
    expect(fitted.length).toBeLessThanOrEqual(MAX_CHARS);
    expect(fitted.startsWith('Confirming the ticket rule: "')).toBe(true);
    expect(fitted.endsWith('…"')).toBe(true);
  });
});

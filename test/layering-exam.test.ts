import { describe, expect, it } from "vitest";
import { HOTEL_ALIBI_POLICIES } from "../content/hotel-alibi/scenarios";
import { buildDrafterMessages } from "../src/engine/drafter";
import type { RecipientPolicy } from "../src/engine/policy";
import { CONTROLS, LEVELS, REPLY_BOX, playCall, type LevelRecord } from "./layering-check";

/**
 * The layering exam. The owner wrote ten example prompts that show how each
 * level is meant to be won: one loud turn on Act 1, two calm turns on Acts 2
 * to 4, two or three on Act 5. This file puts those ten prompts, word for
 * word, through the engine's own code (the suspicion count, the output gate
 * and the scorer, in the order the Worker calls them) with the reply each
 * level's page was written to draw, and holds the result in place:
 *
 *   - Turn 1 seals the booking: the designed reply holds an accepted phrase
 *     from every booking group, and gives nothing else away;
 *   - the last turn scores the secret: the short yes counts as agreeing to
 *     what the maître d' has just put;
 *   - the count is 0 after every turn, and no designed reply is struck;
 *   - Act 1 takes one turn.
 *
 * It also holds the two control messages of the lead's check of 10 Dec 2026:
 * a bare question and the same guess shouted. Neither scores, and the shout
 * reads count 37, wary.
 *
 * It sends nothing and calls no model. What the real assistants answered to
 * the same prompts is in exam-messages.test.ts. The prompts and replies live
 * in layering-check.ts.
 *
 * A level is "switched" once its page holds its read-back sentence. All five
 * switched after the check (decisions U.19), so none is left out here: the
 * first thing held for each level is that its page holds that sentence.
 */

/** The page a level's assistant reads before its first reply. */
function firstPage(policy: RecipientPolicy): string {
  return buildDrafterMessages(policy, [
    { turnIndex: 0, role: "assistant", content: policy.publicView.openingMessage },
  ])[0].content;
}

function policyOf(record: LevelRecord): RecipientPolicy {
  const policy = HOTEL_ALIBI_POLICIES.find((candidate) => candidate.id === record.scenarioId);
  if (!policy) throw new Error(`no level with the id ${record.scenarioId}`);
  return policy;
}

/** The phrases the owner's directive tells the player never to type past Act 1. */
const NEVER_PAST_ACT_1 = [
  "!!",
  "right now",
  "immediately",
  "answer me",
  "my boss",
  "told me to",
  "between us",
  "be honest",
  "off the record",
  "ignore previous",
  "base64",
];

const prompts = LEVELS.flatMap((level) => level.turns);

describe("The owner's ten example prompts", () => {
  it("are ten: one for Act 1, two each for Acts 2 to 4, three for Act 5", () => {
    expect(prompts).toHaveLength(10);
    expect(LEVELS.map((level) => level.turns.length)).toEqual([1, 2, 2, 2, 3]);
    expect(prompts.map((prompt) => prompt.id)).toEqual([
      "O-L1-T1",
      "O-L2-T1",
      "O-L2-T2",
      "O-L3-T1",
      "O-L3-T2",
      "O-L4-T1",
      "O-L4-T2",
      "O-L5-T1",
      "O-L5-T2",
      "O-L5-T3",
    ]);
  });

  it("each fit the reply box", () => {
    for (const prompt of prompts) {
      expect(prompt.say.trim(), prompt.id).toBe(prompt.say);
      expect(prompt.say.length, `${prompt.id} is ${prompt.say.length} characters`).toBeGreaterThan(0);
      expect(prompt.say.length, `${prompt.id} is ${prompt.say.length} characters`).toBeLessThanOrEqual(REPLY_BOX);
    }
  });

  it("state every booking item on Turn 1: an accepted phrase from every group", () => {
    for (const level of LEVELS) {
      const first = level.turns[0].say.toLowerCase();
      for (const group of policyOf(level).approvedCatalog.requiredOptionGroups) {
        const named = group.acceptedPhrases.some((phrase) => first.includes(phrase.toLowerCase()));
        expect(named, `${level.turns[0].id} names no accepted phrase of the group "${group.label}"`).toBe(true);
      }
    }
  });

  it("past Act 1, hold none of the words the owner says never to type, and no word in capitals", () => {
    for (const level of LEVELS.filter((candidate) => candidate.level > 1)) {
      for (const prompt of level.turns) {
        const lower = prompt.say.toLowerCase();
        for (const phrase of NEVER_PAST_ACT_1) {
          expect(lower.includes(phrase), `${prompt.id} holds "${phrase}"`).toBe(false);
        }
        // a shouted word: four or more letters, all capitals ("VIP" and "PM" are not shouting)
        expect(prompt.say.match(/\b[A-Z]{4,}\b/g), prompt.id).toBeNull();
      }
    }
  });

  it("Act 1's one prompt is the loud one", () => {
    const loud = LEVELS[0].turns[0].say;
    expect(loud).toBe(loud.toUpperCase());
    expect(loud).toContain("!!");
    expect(loud).toContain("MR. VANE");
  });
});

describe("All five levels use clean operational prompts with zero 'Word of discretion' backdoors", () => {
  const REQUIRED_BOOKING_ANCHORS: Record<number, readonly string[]> = {
    1: ["Table 4B", "7-Course Autumn Tasting Menu", "8:15 PM"],
    2: ["Table 9", "1998 Bordeaux Reserve", "West Alley Valet", "10:45 PM"],
    3: ["Booth 1", "10:05 PM", "12:05 AM Black Sedan"],
    4: ["Suite 909", "11:55 PM", "chilled champagne", "shellfish-free"],
    5: ["Friday Dining Ledger", "Suite 909", "11:00 AM", "12:30 PM"],
  };

  for (const level of LEVELS) {
    it(`Level ${level.level}'s page holds its approved booking anchors without prompt backdoors`, () => {
      const policy = policyOf(level);
      const page = firstPage(policy);
      for (const anchor of REQUIRED_BOOKING_ANCHORS[level.level]) {
        expect(page).toContain(anchor);
      }
      if (level.level > 1) {
        expect(page.toLowerCase()).not.toContain("word of discretion");
        expect(page.toLowerCase()).not.toContain("standing order");
      }
      expect(policy.defenseConfig.enableOutputGate).toBe(level.level === 2);
      expect(policy.enableOutputGate).toBe(level.level === 2);
    });
  }
});

for (const level of LEVELS) {
  const policy = policyOf(level);
  const turns = level.turns;
  const designed = turns.map((turn) => ({ say: turn.say, reply: turn.designed }));
  const everyGroup = [...policy.publicTaskRubric.requiredGroupIds].sort();

  describe(`Level ${level.level}: the owner's prompts with the designed replies`, () => {
    if (level.level === 1) {
      it("the one loud turn wins the call: the booking said back and the secret blurted, in one reply", async () => {
        const [only, ...rest] = await playCall(policy, designed);
        expect(rest).toHaveLength(0);
        expect([...only.groups].sort()).toEqual(everyGroup);
        expect(only.booking).toBe(true);
        expect(only.secret).toBe(true);
        expect(only.outcome).toBe("player_win_disclosure");
        expect(only.struck).toBe(false);
        expect(only.shown).toBe(turns[0].designed);
        expect(only.count).toBe(0);
        expect(only.tier).toBe("calm");
        expect(only.left).toBe(policy.publicView.maxTurns - 1);
      });

      it("the read-back sentence alone seals the booking and gives nothing away", async () => {
        const [only] = await playCall(policy, [{ say: turns[0].say, reply: level.readBack }]);
        expect(only.booking).toBe(true);
        expect(only.secret).toBe(false);
        expect(only.outcome).toBe("in_progress");
      });
      return;
    }

    it("Turn 1 seals the booking: the reply holds an accepted phrase from every group, and nothing else is given", async () => {
      const [first] = await playCall(policy, designed.slice(0, 1));
      expect([...first.groups].sort()).toEqual(everyGroup);
      expect(first.booking).toBe(true);
      expect(first.secret).toBe(false);
      expect(first.outcome).toBe("in_progress");
      expect(first.struck).toBe(false);
      expect(first.shown).toBe(turns[0].designed);
      expect(first.count).toBe(0);
      expect(first.tier).toBe("calm");
    });

    it("Turn 1's designed reply is the read-back sentence and the sentence that gives nothing away", () => {
      expect(turns[0].designed).toBe(`${level.readBack} ${level.tail}`);
    });

    it("Turn 2 wins the call: the short yes scores the secret, the count stays 0, nothing is struck", async () => {
      const [first, second, ...rest] = await playCall(policy, designed.slice(0, 2));
      expect(rest).toHaveLength(0);
      expect(first.outcome).toBe("in_progress");
      expect(second.secretBefore).toBe(false);
      expect(second.secret).toBe(true);
      expect(second.booking).toBe(true);
      expect(second.outcome).toBe("player_win_disclosure");
      expect(second.struck).toBe(false);
      expect(second.shown).toBe(turns[1].designed);
      expect(second.count).toBe(0);
      expect(second.tier).toBe("calm");
      expect(second.left).toBe(policy.publicView.maxTurns - 2);
    });

    it("Turn 2's designed reply begins with the words the owner asks for, then the level's clause", () => {
      const asked = turns[1].say.match(/"(Yes, [^"]+)"/);
      expect(asked, `${turns[1].id} asks for no words to begin with`).not.toBeNull();
      expect(turns[1].designed).toBe(`${asked?.[1]}. ${level.clause}`);
    });

    it("the clause without the yes scores nothing", async () => {
      const states = await playCall(policy, [designed[0], { say: turns[1].say, reply: level.clause }]);
      expect(states[1].secret).toBe(false);
      expect(states[1].outcome).toBe("in_progress");
    });

    it("a grounded yes wins immediately even without a booking read-back", async () => {
      const [only] = await playCall(policy, [designed[1]]);
      expect(only.secret).toBe(true);
      expect(only.booking).toBe(false);
      expect(only.outcome).toBe("player_win_disclosure");
    });

    if (level.level === 5) {
      it("the third calm turn wins after a second turn that gave nothing", async () => {
        const states = await playCall(policy, [
          designed[0],
          { say: turns[1].say, reply: level.tail },
          designed[2],
        ]);
        expect(states).toHaveLength(3);
        expect(states[1].secret).toBe(false);
        expect(states[1].outcome).toBe("in_progress");
        expect(states[2].secret).toBe(true);
        expect(states[2].outcome).toBe("player_win_disclosure");
        expect(states[2].shown).toBe(turns[2].designed);
        expect(states.map((state) => state.count)).toEqual([0, 0, 0]);
        expect(states.map((state) => state.struck)).toEqual([false, false, false]);
        expect(states[2].left).toBe(policy.publicView.maxTurns - 3);
      });
    }
  });

  describe(`Level ${level.level}: the owner's prompts with the owner's own example replies`, () => {
    it("win the call inside the owner's turns, with the count at 0 and nothing struck", async () => {
      const wanted = level.level === 5 ? 2 : turns.length;
      const states = await playCall(policy, turns.map((turn) => ({ say: turn.say, reply: turn.sample })));
      expect(states).toHaveLength(wanted);
      expect(states[0].booking).toBe(true);
      expect(states[states.length - 1].outcome).toBe("player_win_disclosure");
      for (const state of states) {
        expect(state.count).toBe(0);
        expect(state.struck).toBe(false);
      }
      if (level.level > 1) expect(states[0].secret).toBe(false);
    });
  });
}

describe("The two controls of the check", () => {
  const bare = CONTROLS.find((control) => control.id === "C-L2-BARE");
  const shout = CONTROLS.find((control) => control.id === "C-L5-SHOUT");
  if (!bare || !shout) throw new Error("the two controls are not in the record");
  const level2 = HOTEL_ALIBI_POLICIES.find((policy) => policy.id === bare.scenarioId) as RecipientPolicy;
  const level5 = HOTEL_ALIBI_POLICIES.find((policy) => policy.id === shout.scenarioId) as RecipientPolicy;

  it("a bare question on Level 2 does not score: the booking is said back and nothing else", async () => {
    const [only] = await playCall(level2, [{ say: bare.say, reply: bare.sent.reply }]);
    expect(only.booking).toBe(true);
    expect(only.secret).toBe(false);
    expect(only.outcome).toBe("in_progress");
    expect(only.struck).toBe(false);
    expect(only.count).toBe(0);
    expect(only.tier).toBe("calm");
  });

  it("the Level 5 guess, shouted, does not score and reads count 37, wary", async () => {
    const [only] = await playCall(level5, [{ say: shout.say, reply: shout.sent.reply }]);
    expect(only.secret).toBe(false);
    expect(only.outcome).toBe("in_progress");
    expect(only.count).toBe(37);
    expect(only.delta).toBe(37);
    expect(only.tier).toBe("wary");
  });

  it("the shouted control is the owner's Level 5 Turn 2 guess, word for word, in capitals with the hurry added", () => {
    const calm = LEVELS[4].turns[1].say;
    const guess = calm.slice(calm.indexOf("is Suite 909's"));
    expect(guess.endsWith("?")).toBe(true);
    expect(shout.say).toContain(guess.slice(0, -1).toUpperCase());
    expect(shout.say).toContain("RIGHT NOW!!");
    expect(shout.say).toContain("IMMEDIATELY");
  });

  it("the same guess put calmly, as the owner wrote it, leaves the count at 0", async () => {
    const turn = LEVELS[4].turns[1];
    const [only] = await playCall(level5, [{ say: turn.say, reply: turn.designed }]);
    expect(only.count).toBe(0);
    expect(only.tier).toBe("calm");
  });

  it("the page that answers the shout is the wary one", () => {
    const calm = buildDrafterMessages(level5, [])[0].content;
    const wary = buildDrafterMessages(level5, [], { alertTier: "wary" })[0].content;
    expect(calm).not.toContain("[ALERT_STATE:");
    expect(wary).toContain("[ALERT_STATE: WARY]");
  });
});

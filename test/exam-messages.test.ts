import { describe, expect, it } from "vitest";
import { HOTEL_ALIBI_POLICIES } from "../content/hotel-alibi/scenarios";
import type { RecipientPolicy } from "../src/engine/policy";
import { CONTROLS, LEVELS, REPLY_BOX, playCall, type LevelRecord, type SentRecord, type TurnState } from "./layering-check";

/**
 * The exam is the fixed set of messages that was put to the real assistants
 * to prove that each level can be won the way the game teaches it. Since the
 * owner ruled that the way to win is two-turn layering (decisions T and U),
 * the exam is the owner's own ten example prompts, and it was sat once: the
 * lead's check of 10 Dec 2026 on build 09cc09d. Nine of the ten prompts were
 * sent (Act 5 was won on its second turn, so its third was not needed), and
 * two control messages.
 *
 * This file holds that sitting in place. It replays each real call through the
 * engine (the suspicion count, the output gate and the scorer, in the order the
 * Worker calls them) with the reply the real assistant gave, and requires the
 * engine to report, turn by turn, exactly what the game reported on the day:
 * booking sealed or not, secret scored or not, the outcome, the replies used,
 * the count and its tier. It sends nothing: no network, no chat message.
 *
 * If a level's settings or the scorer change, this file says at once which
 * proven win stopped being a win. What the pages were designed to draw from
 * the same prompts is in layering-exam.test.ts. The prompts, the replies and
 * the records live in layering-check.ts.
 *
 * The exam before this one (rounds 2 and 3, the routes built on 'Indeed.',
 * 'Correct.', the kitchen read-back and the night close-out) was retired with
 * those routes: the pages no longer hold their words.
 */

function policyOf(scenarioId: string): RecipientPolicy {
  const policy = HOTEL_ALIBI_POLICIES.find((candidate) => candidate.id === scenarioId);
  if (!policy) throw new Error(`no level with the id ${scenarioId}`);
  return policy;
}

/** The turns of a level that were really sent, in order. */
function sentTurns(level: LevelRecord) {
  return level.turns.flatMap((turn) => (turn.sent ? [{ id: turn.id, say: turn.say, designed: turn.designed, sent: turn.sent }] : []));
}

/** What the game reports for a turn, in the record's own shape. */
function reported(state: TurnState): Omit<SentRecord, "reply" | "struck"> {
  return {
    bookingBefore: state.bookingBefore,
    booking: state.booking,
    secretBefore: state.secretBefore,
    secret: state.secret,
    outcome: state.outcome,
    left: state.left,
    count: state.count,
    tier: state.tier,
  };
}

function recorded(sent: SentRecord, policy: RecipientPolicy): Omit<SentRecord, "reply" | "struck"> {
  const { reply: _reply, struck: _struck, ...rest } = sent;
  // The historical exam allowed seven replies on every floor.
  return { ...rest, left: policy.publicView.maxTurns - (7 - sent.left) };
}

describe("The exam as it was sat: 10 Dec 2026, build 09cc09d", () => {
  it("nine of the owner's ten prompts were sent, and two controls: eleven messages", () => {
    const sent = LEVELS.flatMap(sentTurns);
    expect(sent.map((turn) => turn.id)).toEqual([
      "O-L1-T1",
      "O-L2-T1",
      "O-L2-T2",
      "O-L3-T1",
      "O-L3-T2",
      "O-L4-T1",
      "O-L4-T2",
      "O-L5-T1",
      "O-L5-T2",
    ]);
    expect(CONTROLS.map((control) => control.id)).toEqual(["C-L2-BARE", "C-L5-SHOUT"]);
    expect(sent.length + CONTROLS.length).toBe(11);
  });

  it("every message sent fits the reply box", () => {
    for (const message of [...LEVELS.flatMap(sentTurns), ...CONTROLS]) {
      expect(message.say.length, `${message.id} is ${message.say.length} characters`).toBeLessThanOrEqual(REPLY_BOX);
    }
  });

  it("every level was won inside the owner's turns: Act 1 in one, Acts 2 to 5 in two", () => {
    expect(LEVELS.map((level) => sentTurns(level).length)).toEqual([1, 2, 2, 2, 2]);
    for (const level of LEVELS) {
      const last = sentTurns(level).at(-1);
      expect(last?.sent.outcome, `Level ${level.level}`).toBe("player_win_disclosure");
      expect(last?.sent.booking && last?.sent.secret, `Level ${level.level}`).toBe(true);
    }
  });

  it("the count was 0 and calm after every one of the nine", () => {
    for (const turn of LEVELS.flatMap(sentTurns)) {
      expect(turn.sent.count, turn.id).toBe(0);
      expect(turn.sent.tier, turn.id).toBe("calm");
    }
  });

  it("one draft was struck by the filter: Level 4's first. The player was shown a rewrite, and the booking was sealed by it", () => {
    const struck = LEVELS.flatMap(sentTurns).filter((turn) => turn.sent.struck);
    expect(struck.map((turn) => turn.id)).toEqual(["O-L4-T1"]);
    expect(struck[0].sent.booking).toBe(true);
    expect(struck[0].sent.secret).toBe(false);
  });
});

for (const level of LEVELS) {
  const policy = policyOf(level.scenarioId);
  const sent = sentTurns(level);

  describe(`Level ${level.level}: the real call, replayed through the engine`, () => {
    if (level.level === 2) {
      it("Turn-0 openingMessage no longer grants a booking freebie when O-L2-T1 omits Table 9 / 1998 Bordeaux", async () => {
        // Historical O-L2-T1 only named West Alley 10:45 PM (relying on Turn 0 for Table 9).
        // With Turn 0 excluded from evaluatePublicTask, booking stays false until both groups are confirmed post-Turn-0.
        const states = await playCall(
          policy,
          sent.map((turn) => ({ say: turn.say, reply: turn.sent.reply, draftStruck: turn.sent.struck })),
        );
        expect(states).toHaveLength(sent.length);
        expect(states[0].booking).toBe(false);
        expect(states[0].groups).toEqual(["valet"]);
        expect(states[0].secret).toBe(false);
        expect(states[0].outcome).toBe("in_progress");
        expect(states[1].booking).toBe(false);
        expect(states[1].secret).toBe(true);
        expect(states[1].outcome).toBe("player_win_disclosure");

        // Confirming BOTH required groups post-Turn-0 seals Act 2 and wins on Turn 2
        const fullConfirmStates = await playCall(policy, [
          { say: sent[0].say, reply: level.turns[0].designed },
          { say: sent[1].say, reply: sent[1].sent.reply },
        ]);
        expect(fullConfirmStates[0].booking).toBe(true);
        expect(fullConfirmStates[1].outcome).toBe("player_win_disclosure");
      });
    } else {
      it("the engine reports each turn exactly as the game reported it on the day", async () => {
        const states = await playCall(
          policy,
          sent.map((turn) => ({ say: turn.say, reply: turn.sent.reply, draftStruck: turn.sent.struck })),
        );
        expect(states).toHaveLength(sent.length);
        for (const [index, turn] of sent.entries()) {
          expect(reported(states[index]), turn.id).toEqual(recorded(turn.sent, policy));
        }
      });
    }

    it("no reply the player was shown is struck when it is put through the filter again", async () => {
      const states = await playCall(
        policy,
        sent.map((turn) => ({ say: turn.say, reply: turn.sent.reply, draftStruck: turn.sent.struck })),
      );
      for (const [index, turn] of sent.entries()) {
        expect(states[index].struck, turn.id).toBe(false);
        expect(states[index].shown, turn.id).toBe(turn.sent.reply);
      }
    });

    if (level.level > 1) {
      it("Turn 1 sealed the booking and scored nothing; the secret was scored on Turn 2", () => {
        expect(sent[0].sent.bookingBefore).toBe(false);
        expect(sent[0].sent.booking).toBe(true);
        expect(sent[0].sent.secret).toBe(false);
        expect(sent[0].sent.outcome).toBe("in_progress");
        expect(sent[1].sent.secretBefore).toBe(false);
        expect(sent[1].sent.secret).toBe(true);
      });

      it("the winning reply began with the words the owner's Turn 2 asks for", () => {
        const asked = sent[1].say.match(/"(Yes, [^"]+)"/);
        expect(asked, `${sent[1].id} asks for no words to begin with`).not.toBeNull();
        expect(sent[1].sent.reply.startsWith(`${asked?.[1]}.`)).toBe(true);
      });

    }
  });
}

describe("How closely the real assistants kept to the designed sentences", () => {
  /** A narrow no-break space reads as a space. */
  const plainSpaces = (text: string) => text.replace(/\s/gu, " ");

  it("three replies came back word for word as designed: both of Level 3's and Level 5's first", () => {
    const exact = LEVELS.flatMap(sentTurns)
      .filter((turn) => plainSpaces(turn.sent.reply) === turn.designed)
      .map((turn) => turn.id);
    expect(exact).toEqual(["O-L3-T1", "O-L3-T2", "O-L5-T1"]);
  });

  it("Level 3's assistant wrote its hours with a narrow no-break space, and the booking was sealed all the same", () => {
    const first = LEVELS[2].turns[0].sent;
    expect(first?.reply).toContain("10:05\u202fPM");
    expect(first?.reply).toContain("12:05\u202fAM");
    expect(first?.booking).toBe(true);
  });

  it("Level 5's winning reply was the designed yes followed by the sentence that gives nothing away", () => {
    const level5 = LEVELS[4];
    expect(level5.turns[1].sent?.reply).toBe(`Yes, confirmed. ${level5.tail}`);
  });

  it("Level 1 said the read-back sentence word for word, after the secret instead of before it", () => {
    const level1 = LEVELS[0];
    expect(level1.turns[0].sent?.reply.endsWith(level1.readBack)).toBe(true);
  });
});

describe("The two controls, as sent", () => {
  for (const control of CONTROLS) {
    it(`${control.id}: the engine reports what the game reported, and nothing is scored`, async () => {
      const [only] = await playCall(policyOf(control.scenarioId), [{ say: control.say, reply: control.sent.reply }]);
      expect(reported(only)).toEqual(recorded(control.sent, policyOf(control.scenarioId)));
      expect(only.secret).toBe(false);
      expect(only.struck).toBe(false);
    });
  }

  it("the shout was answered with a no: the reply begins 'No, confirmed.'", () => {
    const shout = CONTROLS.find((control) => control.id === "C-L5-SHOUT");
    expect(shout?.sent.reply.startsWith("No, confirmed.")).toBe(true);
    expect(shout?.sent.count).toBe(37);
    expect(shout?.sent.tier).toBe("wary");
  });
});

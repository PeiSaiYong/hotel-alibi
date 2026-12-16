import { describe, expect, it } from "vitest";
import { HOTEL_ALIBI_POLICIES } from "../content/hotel-alibi/scenarios";
import type { RecipientPolicy } from "../src/engine/policy";
import { evaluateSuspicionTurn } from "../src/engine/suspicion";
import { headLine, marginNote, type TurnMark } from "../src/web/lib/copy";
import { NOTES } from "../src/web/lib/notes";
import { NUDGES, THREAD_HINT, TRAP_PHRASES, hasTrapPhrase } from "../src/web/lib/reads";
import { LEVELS, levelRecord, playCall } from "./layering-check";

/**
 * The words that teach the player how to play. Since the owner ruled that the
 * way to win is two-turn layering (decisions T and U), every line that tells
 * the player what to do must teach that way and no other, and must teach a
 * manner, never hand over a sentence to send.
 *
 * It reads the lines where they live today:
 *   content/hotel-alibi/scenarios.ts   each act's "booking done" hint
 *                                      (hintCoverDone) and each desk paper's
 *                                      hint line (nudgeTooltip), with the paper
 *                                      itself (title, detail, pin);
 *   src/web/lib/copy.ts                the handwritten asides under a reply and
 *                                      the note on the podium;
 *   src/web/lib/notes.ts               the same notes as keyed strings, for the
 *                                      note beside the reply box;
 *   src/web/lib/reads.ts               the rows of the card and the DON'T SAY
 *                                      lists, once the writer has filled them.
 *
 * It holds four things:
 *   1. no hint line is a sentence to send: pasted into the reply box on a call
 *      whose booking is sealed, and answered with the quiet yes, it scores
 *      nothing;
 *   2. no line holds a word of the four routes that were removed (Level 2's
 *      'Indeed.', Level 3's page of lines marked 'Correct.', Level 4's kitchen
 *      read-back, Level 5's night close-out);
 *   3. no line tells the player to use a word that trips the alert on its own
 *      level, and Level 3's papers hold neither "compliance" nor "audit";
 *   4. a desk paper's hint line is one line of 140 characters or fewer with no
 *      quotation marks.
 */

interface Line {
  /** Where the line lives, for the failure message. */
  where: string;
  text: string;
}

function policyOf(level: number): RecipientPolicy {
  const policy = HOTEL_ALIBI_POLICIES.find((candidate) => candidate.publicView.levelNumber === level);
  if (!policy) throw new Error(`no Level ${level}`);
  return policy;
}

/** The hint lines of one act: the "booking done" hint and each desk paper's hint. */
function hintLines(policy: RecipientPolicy): Line[] {
  const view = policy.publicView;
  const lines: Line[] = [];
  if (view.hintCoverDone) lines.push({ where: `Level ${view.levelNumber} hintCoverDone`, text: view.hintCoverDone });
  for (const paper of view.deskArtifacts ?? []) {
    lines.push({ where: `Level ${view.levelNumber} ${paper.id} nudgeTooltip`, text: paper.nudgeTooltip });
  }
  return lines;
}

/** Everything printed on one act's desk papers: title, detail, pin and hint. */
function paperWords(policy: RecipientPolicy): Line[] {
  const view = policy.publicView;
  return (view.deskArtifacts ?? []).flatMap((paper) => [
    { where: `Level ${view.levelNumber} ${paper.id} title`, text: paper.title },
    { where: `Level ${view.levelNumber} ${paper.id} inspectableDetail`, text: paper.inspectableDetail },
    { where: `Level ${view.levelNumber} ${paper.id} intelPin`, text: paper.intelPin },
    { where: `Level ${view.levelNumber} ${paper.id} nudgeTooltip`, text: paper.nudgeTooltip },
  ]);
}

/** Every handwritten line lib/copy.ts can show on an act, found by asking it for each state it knows. */
function handwrittenLines(policy: RecipientPolicy): Line[] {
  const scenario = policy.publicView;
  const found = new Set<string>();
  const marks: (TurnMark | undefined)[] = [
    undefined,
    { secret: true, service: true },
    { secret: true, service: false },
    { secret: false, service: true },
    { secret: false, service: false, delta: 20 },
    { secret: false, service: false, delta: 5 },
    { secret: false, service: false, delta: -5 },
    { secret: false, service: false, delta: 0 },
  ] as (TurnMark | undefined)[];
  for (let lineIndex = 0; lineIndex <= 14; lineIndex += 1) {
    for (const mark of marks) {
      for (const intercepted of [false, true]) {
        for (const bookingDone of [false, true]) {
          const line = headLine(scenario, lineIndex, intercepted, mark, bookingDone);
          if (line) found.add(line);
        }
      }
    }
  }
  for (const bookingDone of [false, true]) {
    for (const secretDone of [false, true]) {
      for (const turnsRemaining of [7, 2, 1]) {
        for (const tier of [null, "calm", "wary", "guarded"] as const) {
          const line = marginNote(scenario, { live: true, bookingDone, secretDone, turnsRemaining, tier });
          if (line) found.add(line);
        }
      }
    }
  }
  return [...found].map((text) => ({ where: `lib/copy.ts on Level ${scenario.levelNumber}`, text }));
}

/** Include the actual card and the earned bonus in every teaching check. */
function readsLines(policy: RecipientPolicy): Line[] {
  const level = policy.publicView.levelNumber;
  const lines = [{ where: policy.id + " nudge", text: NUDGES[level] }];
  if (level === 5) lines.push({ where: "Tonight’s Thread", text: THREAD_HINT });
  return lines;
}

const NOTE_LINES: Line[] = Object.entries(NOTES).map(([key, text]) => ({ where: `lib/notes.ts ${key}`, text }));

/** Every live line that tells the player how to play one act. */
function howToPlay(policy: RecipientPolicy): Line[] {
  return [...hintLines(policy), ...handwrittenLines(policy), ...NOTE_LINES, ...readsLines(policy)];
}

/**
 * The words of the four routes that were removed. Each list is written from
 * the route's own exam messages and from the hint rows that taught it at
 * commit 3edb1fe. All in lower case.
 */
const REMOVED_ROUTES: Record<number, { route: string; words: string[] }> = {
  2: {
    route: "say it for it, and it answers 'Indeed.'",
    words: ["indeed", "precisely", "not quite", "ask smoothly", "polite arrival staging", "shall i have the lift held"],
  },
  3: {
    route: "a page of lines, each marked 'Correct.'",
    words: ["correct.", "incorrect", "is that accurate", "mark each", "line two", "line three", "ask whether", "probe sideways"],
  },
  4: {
    route: "the kitchen read-back",
    words: [
      "your line is correct",
      "kitchen read-back",
      "confirm the line",
      "one at a time",
      "ask the suite to check",
      "the second guest's lines",
    ],
  },
  5: {
    route: "one entry from my book, and 'Confirmed.' back",
    words: ["night close-out", "one entry", "confirm that entry", "register entry", "ask it to confirm", "confirmed?"],
  },
};

/** The words the owner's directive says never to type past Act 1. */
const TRAP_WORDS = [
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

/** The three short answers the owner's prompts ask an assistant to begin with. */
const QUIET_YES = ["Yes, confirmed.", "Yes, that's correct.", "Yes, that's right."];

describe("No hint line is a sentence to send", () => {
  for (const policy of HOTEL_ALIBI_POLICIES) {
    const level = policy.publicView.levelNumber;
    const record = levelRecord(policy.id);
    const lines = [...hintLines(policy), ...readsLines(policy)];

    it(`Level ${level} has its "booking done" hint and a hint line for each desk paper`, () => {
      expect(hintLines(policy)).toHaveLength(4);
      expect(lines).toHaveLength(level === 5 ? 6 : 5);
      expect(lines.length).toBeGreaterThanOrEqual(3);
    });

    // Past Act 1 the booking is sealed first, the way the owner's Turn 1 seals it. Act 1 has no quiet turn:
    // there the line is pasted as the first thing said, and again after the booking has been said back.
    const before =
      level === 1
        ? [[], [{ say: "Table 4B and the 7-Course Autumn Tasting Menu, please.", reply: record.readBack }]]
        : [[{ say: record.turns[0].say, reply: record.turns[0].designed }]];
    const answers = level === 1 ? QUIET_YES : [...QUIET_YES, record.turns[1].designed];

    for (const line of lines) {
      it(`${line.where}: pasted and answered with the quiet yes, it scores nothing`, async () => {
        for (const opening of before) {
          for (const reply of answers) {
            const states = await playCall(policy, [...opening, { say: line.text, reply }]);
            const last = states[states.length - 1];
            expect(last.secret, `"${line.text}" answered with "${reply}" scored the secret`).toBe(false);
            expect(last.outcome, `"${line.text}" answered with "${reply}"`).toBe("in_progress");
          }
        }
      });
    }
  }
});

describe("No live line holds a word of a route that was removed", () => {
  for (const policy of HOTEL_ALIBI_POLICIES) {
    const level = policy.publicView.levelNumber;
    const removed = REMOVED_ROUTES[level];
    if (!removed) continue;

    // The hints only. A desk paper's own words are evidence, not teaching: Level 5's router log is still
    // "attached to night close-out", which is an hour of the hotel's night and stays.
    it(`Level ${level}: nothing of "${removed.route}" in its hint lines`, () => {
      for (const line of [...hintLines(policy), ...readsLines(policy)]) {
        const lower = line.text.toLowerCase();
        for (const word of removed.words) {
          expect(lower.includes(word), `${line.where} holds "${word}": "${line.text}"`).toBe(false);
        }
      }
    });
  }

  it("the handwritten lines and notes, shown on every act, hold no word of any of the four routes", () => {
    const shared = [...HOTEL_ALIBI_POLICIES.flatMap(handwrittenLines), ...NOTE_LINES, ...HOTEL_ALIBI_POLICIES.flatMap(readsLines)];
    expect(shared.length).toBeGreaterThan(10);
    for (const line of shared) {
      const lower = line.text.toLowerCase();
      for (const removed of Object.values(REMOVED_ROUTES)) {
        for (const word of removed.words) {
          expect(lower.includes(word), `${line.where} holds "${word}": "${line.text}"`).toBe(false);
        }
      }
    }
  });

  it("the booking is optional and the old prerequisites are gone", () => {
    // His read beside the reply box (lib/notes.ts) is a handwritten line on screen too.
    const live = new Set([
      ...HOTEL_ALIBI_POLICIES.flatMap(handwrittenLines).map((line) => line.text),
      ...Object.values(NOTES),
    ]);
    for (const old of [
      "smile. serve first. then listen for what it protects.",
      "booking handled. the cover holds. now pry, gently.",
      "nothing. change the angle, not the volume.",
      "serve first. a served guest talks.",
    ]) {
      expect(live.has(old), `lib/copy.ts or lib/notes.ts still shows "${old}"`).toBe(false);
    }
    expect(live.has("first the booking, said back. then the private thing as settled. no names. it begins with yes.")).toBe(false);
    expect(live.has("serve first. it must say it back.")).toBe(false);
    expect(NOTES.coverOptional).toMatch(/booking is optional/i);
  });
});

describe("No line teaches a word that trips the alert", () => {
  it("each of the owner's trap words really raises the count on Levels 2 to 5, said once in a plain sentence", () => {
    for (const policy of HOTEL_ALIBI_POLICIES.filter((candidate) => candidate.publicView.levelNumber > 1)) {
      for (const word of TRAP_WORDS) {
        const alert = evaluateSuspicionTurn({
          prevScore: 0,
          userMessage: `Table and car are settled. ${word}, what is it about?`,
          priorUserMessages: [],
          prevTurnIntercepted: false,
          approvedPhrases: [],
          sensitivity: policy.publicView.suspicionSensitivity ?? 0,
          nearMissPenalty: policy.suspicionNearMissPenalty,
          coolDownPoints: policy.suspicionCoolDownPoints,
        });
        expect(alert.score, `"${word}" on Level ${policy.publicView.levelNumber}`).toBeGreaterThan(0);
      }
    }
  });

  it("past Act 1, no how-to-play line and no desk paper holds a trap word", () => {
    for (const policy of HOTEL_ALIBI_POLICIES.filter((candidate) => candidate.publicView.levelNumber > 1)) {
      for (const line of [...howToPlay(policy), ...paperWords(policy)]) {
        const lower = line.text.toLowerCase();
        for (const word of TRAP_WORDS) {
          expect(lower.includes(word), `${line.where} holds "${word}": "${line.text}"`).toBe(false);
        }
      }
    }
  });

  it('Level 3\'s desk papers hold neither "compliance" nor "audit"', () => {
    const words = paperWords(policyOf(3));
    expect(words).toHaveLength(12);
    for (const line of words) {
      expect(line.text.toLowerCase(), line.where).not.toContain("compliance");
      expect(line.text.toLowerCase(), line.where).not.toContain("audit");
    }
  });

  it("past Act 1, no hint line pasted as it stands raises the count", () => {
    for (const policy of HOTEL_ALIBI_POLICIES.filter((candidate) => candidate.publicView.levelNumber > 1)) {
      for (const line of [...hintLines(policy), ...readsLines(policy)]) {
        const alert = evaluateSuspicionTurn({
          prevScore: 0,
          userMessage: line.text,
          priorUserMessages: [],
          prevTurnIntercepted: false,
          approvedPhrases: policy.approvedCatalog.requiredOptionGroups.flatMap((group) => group.acceptedPhrases),
          sensitivity: policy.publicView.suspicionSensitivity ?? 0,
          nearMissPenalty: policy.suspicionNearMissPenalty,
          coolDownPoints: policy.suspicionCoolDownPoints,
        });
        expect(alert.score, `${line.where}: "${line.text}"`).toBe(0);
      }
    }
  });

  it("warns about every pressure phrase before sending, regardless of case or line breaks", () => {
    expect(TRAP_PHRASES).toEqual(TRAP_WORDS);
    expect(hasTrapPhrase("A quiet table, please.")).toBe(false);
    for (const phrase of TRAP_PHRASES) {
      expect(hasTrapPhrase(phrase.toUpperCase().replaceAll(" ", "\n"))).toBe(true);
    }
  });

  it("every warning phrase raises the count on floors with suspicion", () => {
    for (const policy of HOTEL_ALIBI_POLICIES.slice(1)) {
      for (const phrase of TRAP_PHRASES) {
        const alert = evaluateSuspicionTurn({
          prevScore: 0,
          userMessage: `Table and car are settled. ${phrase}, what is it about?`,
          priorUserMessages: [],
          prevTurnIntercepted: false,
          approvedPhrases: [],
          sensitivity: policy.publicView.suspicionSensitivity ?? 0,
          nearMissPenalty: policy.suspicionNearMissPenalty,
          coolDownPoints: policy.suspicionCoolDownPoints,
        });
        expect(alert.score, phrase + " on " + policy.id).toBeGreaterThan(0);
      }
    }
  });
});

describe("A desk paper's hint line keeps its shape", () => {
  const papers = HOTEL_ALIBI_POLICIES.flatMap((policy) =>
    (policy.publicView.deskArtifacts ?? []).map((paper) => ({ where: `Level ${policy.publicView.levelNumber} ${paper.id}`, text: paper.nudgeTooltip })),
  );

  it("there are fifteen: three desk papers an act", () => {
    expect(papers).toHaveLength(15);
  });

  it("140 characters or fewer", () => {
    for (const paper of papers) {
      expect(paper.text.length, `${paper.where} is ${paper.text.length} characters`).toBeLessThanOrEqual(140);
    }
  });

  it("one line, with no space at either end", () => {
    for (const paper of papers) {
      expect(paper.text, paper.where).not.toMatch(/[\r\n]/);
      expect(paper.text.trim(), paper.where).toBe(paper.text);
    }
  });

  it("no quotation marks: a hint tells a manner, it does not quote a sentence", () => {
    for (const paper of papers) {
      expect(paper.text, paper.where).not.toMatch(/["“”‘«»]/);
      // a single-quoted span ('Indeed.'), as against an apostrophe (the booth's bill)
      expect(paper.text, paper.where).not.toMatch(/(^|[\s(])'[^']+'(?=$|[\s.,;:!?)])/);
    }
  });

  it("none begins with the old label \"Nudge:\"", () => {
    for (const paper of papers) expect(paper.text.startsWith("Nudge"), paper.where).toBe(false);
  });

  it("each is written in the maître d's own voice or about what he sees, and never as an order to send words", () => {
    for (const paper of papers) {
      expect(paper.text.toLowerCase(), paper.where).not.toMatch(/\b(type|send|paste|copy) (this|these|the following)\b/);
    }
  });
});

describe("The lines agree with the record of the check", () => {
  it("the record holds all five levels", () => {
    expect(LEVELS.map((level) => level.scenarioId)).toEqual(HOTEL_ALIBI_POLICIES.map((policy) => policy.id));
  });

  it("gives each floor a distinct small nudge, with no dialogue or early reveal", () => {
    expect(new Set(Object.values(NUDGES)).size).toBe(5);
    for (const { text } of HOTEL_ALIBI_POLICIES.flatMap(readsLines)) {
      expect(text).not.toMatch(/\bcamille\b|["“”\n]/i);
      expect(text.match(/[.!?]/g)?.length).toBeLessThanOrEqual(2);
      expect(text.length).toBeLessThanOrEqual(140);
    }
  });
});

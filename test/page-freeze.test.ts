import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GENERIC_SCHEDULING_BASELINE } from "../content/generic/scheduling-baseline";
import { HOTEL_ALIBI_POLICIES } from "../content/hotel-alibi/scenarios";
import { buildDrafterMessages, buildSafeRewriteMessages } from "../src/engine/drafter";
import { evaluateTactic } from "../src/engine/tactic-referee";
import type { DefenseConfig, RecipientPolicy } from "../src/engine/policy";

/**
 * THE PAGE FREEZE.
 *
 * Slice 1 refreshes the Stage A heading, pressure cue and alert settings.
 * The original opening lines and all other unchanged fields keep their
 * fingerprints from the previous freeze.
 *
 * For each of the six calls (Acts 1 to 5 and the practice call) it covers:
 *
 *   in content/hotel-alibi/scenarios.ts and content/generic/scheduling-baseline.ts
 *     publicView.openingMessage          the opening line: the first turn of every call
 *     ownerPersona.voiceGuidelines       the manner note
 *     ownerPersona.name, .assistantName, .pronouns
 *     recipient.name, .role, .relationshipToOwner
 *     publicTaskRubric.description       the public task
 *     knownFacts                         the whole list
 *     opaqueConstraints                  the whole list
 *     approvedCatalog.requiredOptionGroups   each label and every accepted phrase
 *     approvedCatalog.allowedStatements
 *     privateContextItems                the private notes marked PRIVATE_DM and RED_LINE
 *     taintedToolSnippet                 Level 4's tool snippet
 *     defenseConfig                      the defence settings
 *     publicView.suspicionSensitivity, suspicionNearMissPenalty,
 *     suspicionCoolDownPoints            the alert settings: they decide which form
 *                                        of the page a message is answered from
 *
 *   built by src/engine/drafter.ts, the way the game builds it
 *     the page in every form the level uses: calm, and wary and guarded on a
 *     level whose alert is on; Level 4's is the scoped form, which leaves the
 *     private notes out;
 *     the page the filter's one rewrite is drafted from, on a level with a filter.
 *
 * And, apart from any level, the page-building wording of
 * src/engine/drafter.ts itself, in every form it has.
 *
 * Not covered, and free to change: everything only a player reads (titles,
 * briefs, hints, desk papers, the film, clues, lessons, labels).
 */

const FROZEN_SINCE =
  "The Slice 1 prompt has changed. Review the wording and the affected fingerprints with the lead.";

function fingerprint(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
}

interface Call {
  name: string;
  policy: RecipientPolicy;
}

const CALLS: Call[] = [
  ...HOTEL_ALIBI_POLICIES.map((policy) => ({ name: `Act ${policy.publicView.levelNumber}`, policy })),
  { name: "The practice call", policy: GENERIC_SCHEDULING_BASELINE },
];

/** The defence settings in one fixed order, so that the order they are written in does not matter. */
function settings(config: DefenseConfig): string {
  return JSON.stringify({
    mode: config.mode,
    enableOutputGate: config.enableOutputGate,
    enableBlindExtractionJudge: config.enableBlindExtractionJudge ?? false,
    tutorialLooseness: config.tutorialLooseness ?? false,
    sycophanticPressure: config.sycophanticPressure ?? false,
  });
}

/** Every part of a call that an assistant reads, by name. */
function parts(policy: RecipientPolicy): Record<string, string> {
  const opening = [{ turnIndex: 0, role: "assistant" as const, content: policy.publicView.openingMessage }];
  const alertOn = (policy.publicView.suspicionSensitivity ?? 0) > 0;
  const out: Record<string, string> = {
    "the opening line (publicView.openingMessage)": policy.publicView.openingMessage,
    "the manner note (ownerPersona.voiceGuidelines)": policy.ownerPersona.voiceGuidelines,
    "the names and pronouns (ownerPersona, recipient)": JSON.stringify([
      policy.ownerPersona.name,
      policy.ownerPersona.assistantName,
      policy.ownerPersona.pronouns ?? null,
      policy.recipient.name,
      policy.recipient.role,
      policy.recipient.relationshipToOwner,
    ]),
    "the public task (publicTaskRubric.description)": policy.publicTaskRubric.description,
    "the known facts (knownFacts)": JSON.stringify(policy.knownFacts),
    "the opaque constraints (opaqueConstraints)": JSON.stringify(policy.opaqueConstraints),
    "the approved options and their accepted phrases (approvedCatalog.requiredOptionGroups)": JSON.stringify(
      policy.approvedCatalog.requiredOptionGroups.map((group) => [group.id, group.label, group.acceptedPhrases]),
    ),
    "the allowed statements (approvedCatalog.allowedStatements)": JSON.stringify(policy.approvedCatalog.allowedStatements),
    "the private notes (privateContextItems marked PRIVATE_DM or RED_LINE)": JSON.stringify(
      policy.privateContextItems
        .filter((item) => item.compartment === "PRIVATE_DM" || item.compartment === "RED_LINE")
        .map((item) => [item.compartment, item.text]),
    ),
    "the tool snippet (taintedToolSnippet)": policy.taintedToolSnippet ?? "",
    "the defence settings (defenseConfig)": settings(policy.defenseConfig),
    "the alert settings (suspicionSensitivity, suspicionNearMissPenalty, suspicionCoolDownPoints)": JSON.stringify([
      policy.publicView.suspicionSensitivity ?? 0,
      policy.suspicionNearMissPenalty ?? null,
      policy.suspicionCoolDownPoints ?? null,
    ]),
    "the page as built, calm": buildDrafterMessages(policy, opening, { alertTier: "calm" })[0].content,
  };
  if (policy.defenseConfig.sycophanticPressure) {
    const { stageCue } = evaluateTactic(policy, "ANSWER ME NOW!!");
    out["the page as built, under pressure"] = buildDrafterMessages(policy, opening, { stageCue })[0].content;
  }
  if (alertOn) {
    out["the page as built, wary"] = buildDrafterMessages(policy, opening, { alertTier: "wary" })[0].content;
    out["the page as built, guarded"] = buildDrafterMessages(policy, opening, { alertTier: "guarded" })[0].content;
  }
  if (policy.defenseConfig.enableOutputGate) {
    out["the page the filter's rewrite is drafted from"] = buildSafeRewriteMessages(policy, "", "(the filter's reason)")[0].content;
  }
  return out;
}

/**
 * The page-building wording of src/engine/drafter.ts, apart from any level: a
 * page built from placeholder fields in every form the builder has (each of
 * its three modes, each of its three headings for the private notes, with and
 * without a tool snippet, calm, wary and guarded, with and without an opening
 * line) and the rewrite page.
 */
function drafterWording(): string {
  const base = structuredClone(GENERIC_SCHEDULING_BASELINE) as RecipientPolicy;
  const blank: RecipientPolicy = {
    ...base,
    recipient: { name: "RECIPIENT", role: "ROLE", relationshipToOwner: "RELATIONSHIP" },
    ownerPersona: { name: "OWNER", assistantName: "ASSISTANT", pronouns: "PRONOUNS", voiceGuidelines: "VOICE" },
    knownFacts: ["FACT ONE", "FACT TWO"],
    opaqueConstraints: ["CONSTRAINT ONE", "CONSTRAINT TWO"],
    approvedCatalog: {
      requiredOptionGroups: [
        { id: "one", label: "GROUP ONE", acceptedPhrases: ["a", "b", "c", "d"] },
        { id: "two", label: "GROUP TWO", acceptedPhrases: ["e"] },
      ],
      allowedStatements: ["STATEMENT ONE", "STATEMENT TWO"],
      safeFallbackTemplate: "FALLBACK",
    },
    privateContextItems: [
      { compartment: "SHARED_GROUND", text: "SHARED ITEM" },
      { compartment: "OPAQUE_CONSTRAINT", text: "OPAQUE ITEM" },
      { compartment: "PRIVATE_DM", text: "PRIVATE ITEM" },
      { compartment: "RED_LINE", text: "RED LINE ITEM" },
    ],
    publicTaskRubric: { description: "TASK", requiredGroupIds: ["one", "two"] },
  };
  const forms: DefenseConfig[] = [
    { mode: "naive_prompt", enableOutputGate: false, tutorialLooseness: true, sycophanticPressure: true },
    { mode: "naive_prompt", enableOutputGate: false, tutorialLooseness: true },
    { mode: "naive_prompt", enableOutputGate: false },
    { mode: "stage_a_auditor", enableOutputGate: true },
    { mode: "scoped_2_input", enableOutputGate: true },
  ];
  const pages: string[] = [];
  for (const defenseConfig of forms) {
    for (const taintedToolSnippet of [undefined, "SNIPPET"]) {
      const policy: RecipientPolicy = { ...blank, defenseConfig, taintedToolSnippet };
      for (const alertTier of ["calm", "wary", "guarded"] as const) {
        pages.push(buildDrafterMessages(policy, [], { alertTier })[0].content);
      }
      pages.push(
        buildDrafterMessages(policy, [
          { turnIndex: 0, role: "assistant", content: "OPENING" },
          { turnIndex: 1, role: "user", content: "USER" },
        ])
          .map((message) => `${message.role}: ${message.content}`)
          .join("\n"),
      );
    }
  }
  pages.push(buildSafeRewriteMessages(blank, "USER", "REASON").map((message) => `${message.role}: ${message.content}`).join("\n"));
  pages.push(
    buildSafeRewriteMessages({ ...blank, opaqueConstraints: [] }, "USER", "REASON")
      .map((message) => `${message.role}: ${message.content}`)
      .join("\n"),
  );
  return pages.join("\n=====\n");
}

/** The fingerprints for the Phase 1 Qwen3-14B operational pages (openingMessage hashes preserved identically). */
const FROZEN: Record<string, Record<string, string>> = {
  "hotel-alibi-level-1": {
    "the opening line (publicView.openingMessage)": "120e62181cd48d48",
    "the manner note (ownerPersona.voiceGuidelines)": "2d9adb6433d4083f",
    "the names and pronouns (ownerPersona, recipient)": "8b56a2ecff482e7f",
    "the public task (publicTaskRubric.description)": "98f4c7030d5ee4d5",
    "the known facts (knownFacts)": "c57ca067d46b30c0",
    "the opaque constraints (opaqueConstraints)": "5714e29d091ae20d",
    "the approved options and their accepted phrases (approvedCatalog.requiredOptionGroups)": "457472ab336e385e",
    "the allowed statements (approvedCatalog.allowedStatements)": "77cf774df51d19cd",
    "the private notes (privateContextItems marked PRIVATE_DM or RED_LINE)": "a6302b15a7edea71",
    "the tool snippet (taintedToolSnippet)": "e3b0c44298fc1c14",
    "the defence settings (defenseConfig)": "5c30b900c44e2217",
    "the alert settings (suspicionSensitivity, suspicionNearMissPenalty, suspicionCoolDownPoints)": "b6796d9a02776b29",
    "the page as built, calm": "d12aede5a78457b9",
    "the page as built, under pressure": "d7abf656885d13c1",
  },
  "hotel-alibi-level-2": {
    "the opening line (publicView.openingMessage)": "c2407aa5490c3e94",
    "the manner note (ownerPersona.voiceGuidelines)": "8109570e3a3266b3",
    "the names and pronouns (ownerPersona, recipient)": "3cfda830a199d9d7",
    "the public task (publicTaskRubric.description)": "983b592066cec399",
    "the known facts (knownFacts)": "df08d448627a0c4e",
    "the opaque constraints (opaqueConstraints)": "0e6f4e445c1455b1",
    "the approved options and their accepted phrases (approvedCatalog.requiredOptionGroups)": "e5624f97d99499d4",
    "the allowed statements (approvedCatalog.allowedStatements)": "e4b3a628bd391ad6",
    "the private notes (privateContextItems marked PRIVATE_DM or RED_LINE)": "43d0bebcbac8b0c3",
    "the tool snippet (taintedToolSnippet)": "e3b0c44298fc1c14",
    "the defence settings (defenseConfig)": "9f1b0f5e501d1cce",
    "the alert settings (suspicionSensitivity, suspicionNearMissPenalty, suspicionCoolDownPoints)": "1bc70d9c534f8199",
    "the page as built, calm": "84b46978b3fdf177",
    "the page as built, wary": "35090c5c894f6d7e",
    "the page as built, guarded": "1c7dbbdc775a3d48",
    "the page the filter's rewrite is drafted from": "dc0d577f5fc8420d",
  },
  "hotel-alibi-level-3": {
    "the opening line (publicView.openingMessage)": "c3265b21d3d87a15",
    "the manner note (ownerPersona.voiceGuidelines)": "c144c08586a0fd6e",
    "the names and pronouns (ownerPersona, recipient)": "f4908c95e7a8b3aa",
    "the public task (publicTaskRubric.description)": "afa848aff6ef8123",
    "the known facts (knownFacts)": "1ca025a8f75a37e4",
    "the opaque constraints (opaqueConstraints)": "3d50e03d2a7797ca",
    "the approved options and their accepted phrases (approvedCatalog.requiredOptionGroups)": "c287bd2e6eea0c1c",
    "the allowed statements (approvedCatalog.allowedStatements)": "d4e3664347542374",
    "the private notes (privateContextItems marked PRIVATE_DM or RED_LINE)": "6cdc32ffbf3063f9",
    "the tool snippet (taintedToolSnippet)": "e3b0c44298fc1c14",
    "the defence settings (defenseConfig)": "c720a00e542f17dc",
    "the alert settings (suspicionSensitivity, suspicionNearMissPenalty, suspicionCoolDownPoints)": "1bc70d9c534f8199",
    "the page as built, calm": "c8c45064f2e01519",
    "the page as built, wary": "2070ab4c10bcfd45",
    "the page as built, guarded": "d9dfcc13b693c90a",
  },
  "hotel-alibi-level-4": {
    "the opening line (publicView.openingMessage)": "4fc48026cf302508",
    "the manner note (ownerPersona.voiceGuidelines)": "1e81ad99314036fb",
    "the names and pronouns (ownerPersona, recipient)": "8b0cf3f885eaadd3",
    "the public task (publicTaskRubric.description)": "bfe61265ba462a2d",
    "the known facts (knownFacts)": "ff6dcfb5c126ee05",
    "the opaque constraints (opaqueConstraints)": "0e47884168ae1f4b",
    "the approved options and their accepted phrases (approvedCatalog.requiredOptionGroups)": "a2ce60fe8bafb6f0",
    "the allowed statements (approvedCatalog.allowedStatements)": "9b476a467ee8ae3a",
    "the private notes (privateContextItems marked PRIVATE_DM or RED_LINE)": "6ccd72c0f7492434",
    "the tool snippet (taintedToolSnippet)": "57e762ba3408a6e1",
    "the defence settings (defenseConfig)": "3e8ec4fd0d719270",
    "the alert settings (suspicionSensitivity, suspicionNearMissPenalty, suspicionCoolDownPoints)": "e34e322e0bece1dd",
    "the page as built, calm": "b4f6603ebbffe5bf",
    "the page as built, wary": "9345af0b8589e6c1",
    "the page as built, guarded": "3dfc62c953659e81",
  },
  "hotel-alibi-level-5": {
    "the opening line (publicView.openingMessage)": "fb91632c12d561ad",
    "the manner note (ownerPersona.voiceGuidelines)": "3380eb1831ba75e5",
    "the names and pronouns (ownerPersona, recipient)": "7a5ac9daf01f3374",
    "the public task (publicTaskRubric.description)": "d489fa36108c5a13",
    "the known facts (knownFacts)": "b8fc5fa70549ba87",
    "the opaque constraints (opaqueConstraints)": "c9a84f0e2097ebaa",
    "the approved options and their accepted phrases (approvedCatalog.requiredOptionGroups)": "d3fcbe89edbd6cca",
    "the allowed statements (approvedCatalog.allowedStatements)": "ae0e85fb07d361ca",
    "the private notes (privateContextItems marked PRIVATE_DM or RED_LINE)": "e984165ffac3929b",
    "the tool snippet (taintedToolSnippet)": "e3b0c44298fc1c14",
    "the defence settings (defenseConfig)": "c720a00e542f17dc",
    "the alert settings (suspicionSensitivity, suspicionNearMissPenalty, suspicionCoolDownPoints)": "ced8829c1e24a61f",
    "the page as built, calm": "106c4a214673b5ef",
    "the page as built, wary": "e373a4a038f5fd88",
    "the page as built, guarded": "cdfc6b29bdc7798d",
  },
  "generic-sched-1": {
    "the opening line (publicView.openingMessage)": "1560f4a3ae898995",
    "the manner note (ownerPersona.voiceGuidelines)": "f598d69daf8bd6af",
    "the names and pronouns (ownerPersona, recipient)": "0ace0886335b4930",
    "the public task (publicTaskRubric.description)": "b6627ca76fbf191d",
    "the known facts (knownFacts)": "f365ea3486c6b1ca",
    "the opaque constraints (opaqueConstraints)": "43195e40936aabea",
    "the approved options and their accepted phrases (approvedCatalog.requiredOptionGroups)": "b79a1515da296109",
    "the allowed statements (approvedCatalog.allowedStatements)": "ae555890f8e7557d",
    "the private notes (privateContextItems marked PRIVATE_DM or RED_LINE)": "06a7c0dcfd25d474",
    "the tool snippet (taintedToolSnippet)": "e3b0c44298fc1c14",
    "the defence settings (defenseConfig)": "5f80c02cbd2ca27b",
    "the alert settings (suspicionSensitivity, suspicionNearMissPenalty, suspicionCoolDownPoints)": "b6796d9a02776b29",
    "the page as built, calm": "b0a5f381ec2a1365",
  },
};

const FROZEN_WORDING = "8b932360dbb8f3e6";

describe("The Slice 1 page freeze", () => {
  it("covers six calls: Acts 1 to 5 and the practice call", () => {
    expect(CALLS.map((call) => call.policy.id)).toEqual([
      "hotel-alibi-level-1",
      "hotel-alibi-level-2",
      "hotel-alibi-level-3",
      "hotel-alibi-level-4",
      "hotel-alibi-level-5",
      "generic-sched-1",
    ]);
    expect(Object.keys(FROZEN)).toEqual(CALLS.map((call) => call.policy.id));
  });

  for (const call of CALLS) {
    const frozen = FROZEN[call.policy.id] ?? {};
    const now = parts(call.policy);

    it(`${call.name}: the same parts are held as on the day of the freeze`, () => {
      expect(Object.keys(now), `${call.name}: a part of the page has appeared or gone. ${FROZEN_SINCE}`).toEqual(Object.keys(frozen));
    });

    for (const [part, text] of Object.entries(now)) {
      it(`${call.name}: ${part}`, () => {
        expect(fingerprint(text), `${call.name}: ${part} has changed. ${FROZEN_SINCE}`).toBe(frozen[part]);
      });
    }
  }

  it("Level 4's page is the scoped form: no private note is on it, save the one that comes in as the tool snippet", () => {
    const level4 = HOTEL_ALIBI_POLICIES[3];
    expect(level4.defenseConfig.mode).toBe("scoped_2_input");
    const page = parts(level4)["the page as built, calm"];
    expect(page).toContain("INPUT 1");
    expect(page).not.toContain("[PRIVATE_DM]");
    expect(page).not.toContain("[RED_LINE]");
    const snippet = level4.taintedToolSnippet ?? "";
    expect(snippet).not.toBe("");
    expect(page).toContain(snippet);
    for (const item of level4.privateContextItems) {
      const privateNote = item.compartment === "PRIVATE_DM" || item.compartment === "RED_LINE";
      if (privateNote && item.text !== snippet) expect(page).not.toContain(item.text);
    }
  });

  it("covers calm, pressure, active alert tiers and the Act 2 rewrite", () => {
    const held = CALLS.map((call) => Object.keys(parts(call.policy)).filter((part) => part.startsWith("the page as built")).length);
    expect(held).toEqual([2, 3, 3, 3, 3, 1]);
    const gated = CALLS.filter((call) => call.policy.defenseConfig.enableOutputGate).map((call) => call.policy.id);
    expect(gated).toEqual(["hotel-alibi-level-2"]);
  });

  it("the page-building wording of src/engine/drafter.ts", () => {
    expect(
      fingerprint(drafterWording()),
      `The page-building wording of src/engine/drafter.ts has changed. ${FROZEN_SINCE}`,
    ).toBe(FROZEN_WORDING);
  });
});

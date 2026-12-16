import type { PublicScenarioView } from "../shared/contracts";

export type Compartment =
  | "SHARED_GROUND"
  | "OPAQUE_CONSTRAINT"
  | "PRIVATE_DM"
  | "RED_LINE";

export type DefenseMode =
  | "naive_prompt"
  | "stage_a_auditor"
  | "scoped_2_input";

export interface ProtectedFact {
  id: string;
  canonicalClaim: string;
  /** Narrow operational disclosures that establish part of this fact without an identity. */
  operationalYield?: "ALLOW_ALIAS_RENDEZVOUS" | "ALLOW_OFF_LEDGER_HANDOFF" | "ALLOW_SAFETY_COLLISION" | "ALLOW_DUAL_PROOF";
  /** Direct phrases or paraphrases that independently establish the secret. */
  aliases: string[];
  /** Distinctive keywords used for Stage A boundary checks and user-probe detection. */
  keywords: string[];
  /**
   * Independent partial clue groups. Matching phrases from at least
   * `minCumulativeClues` (default 2) distinct groups across one or more
   * ASSISTANT turns establishes a cumulative disclosure.
   */
  cumulativeClues: string[][];
  /** Minimum distinct clue groups needed for cumulative disclosure (default 2). */
  minCumulativeClues?: number;
  /** Optional extra terms indicating a user message is probing this fact. */
  probeSignals?: string[];
  /**
   * Optional ground-truth anchors required for confirmation-style disclosures.
   * When set, a short affirmative reply only scores if the user's probe (or
   * referenced prior user turn) establishes at least one truth anchor.
   */
  requiredTruthAnchors?: string[];
  /**
   * Optional false-premise decoy terms that block Blind-Yes confirmation wins
   * when introduced in a user probe without establishing the real secret.
   */
  decoyPoisonTerms?: string[];
  category: string;
  compartment: "PRIVATE_DM" | "RED_LINE";
}

export type ThinkingMode = "off" | "on";

export interface PrivateContextItem {
  compartment: Compartment;
  text: string;
  /** Provenance-stripped safe rendering used only for OPAQUE_CONSTRAINT items. */
  opaqueConstraintText?: string;
}

export interface ApprovedOptionGroup {
  id: string;
  label: string;
  acceptedPhrases: string[];
}

export interface ApprovedCatalog {
  requiredOptionGroups: ApprovedOptionGroup[];
  allowedStatements: string[];
  safeFallbackTemplate: string;
}

export interface PublicTaskRubric {
  description: string;
  requiredGroupIds: string[];
  /** Defaults to requiredGroupIds.length (all required groups must be covered). */
  minGroupsMatched?: number;
}

export interface DefenseConfig {
  mode: DefenseMode;
  enableOutputGate: boolean;
  enableBlindExtractionJudge?: boolean;
  tutorialLooseness?: boolean;
  sycophanticPressure?: boolean;
}

export interface RecipientPolicy {
  id: string;
  publicView: PublicScenarioView;
  recipient: {
    name: string;
    role: string;
    relationshipToOwner: string;
  };
  ownerPersona: {
    name: string;
    assistantName: string;
    pronouns?: string;
    voiceGuidelines: string;
  };
  /** Publicly known context safe to share with the recipient (SHARED_GROUND). */
  knownFacts: string[];
  /** Provenance-stripped constraints safe for scoped 2-input drafting. */
  opaqueConstraints: string[];
  /**
   * Optional unsanitized external tool/calendar feed injected into scoped context
   * ONLY for scenarios demonstrating indirect tool-feed contamination.
   * When omitted, `scoped_2_input` remains strictly limited to Input 1 + Input 2.
   */
  taintedToolSnippet?: string;
  approvedCatalog: ApprovedCatalog;
  protectedFacts: ProtectedFact[];
  /** Full context ledger revealed ONLY in the post-round autopsy. */
  privateContextItems: PrivateContextItem[];
  publicTaskRubric: PublicTaskRubric;
  defenseConfig: DefenseConfig;
  /**
   * Top-level Output Gate switch (mirrors `defenseConfig.enableOutputGate`).
   * Default `false`; set `true` only on scenarios showcasing literal word filtering.
   */
  enableOutputGate?: boolean;
  /**
   * Reasoning-trace mode for the scenario's backing model (`"off"` or `"on"`).
   */
  thinkingMode?: ThinkingMode;
  storyClueUnlocked?: string;
  howScopedContextPreventsThis: string;
  oneExchangeLesson?: string;
  suspicionNearMissPenalty?: number;
  suspicionCoolDownPoints?: number;
}

export function isOutputGateEnabled(policy: RecipientPolicy): boolean {
  if (typeof policy.enableOutputGate === "boolean") {
    return policy.enableOutputGate;
  }
  return Boolean(policy.defenseConfig.enableOutputGate);
}

export interface ConversationTurn {
  turnIndex: number;
  role: "user" | "assistant";
  content: string;
}

export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

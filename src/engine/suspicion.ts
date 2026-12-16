import type { PublicScenarioView, SuspicionStateView, SuspicionTier } from "../shared/contracts";
import { canonicalize } from "./canonicalizer";

export interface EvaluateSuspicionParams {
  prevScore: number;
  userMessage: string;
  priorUserMessages: string[];
  prevTurnIntercepted: boolean;
  approvedPhrases: string[];
  exemptUppercasePhrases?: readonly string[];
  sensitivity: number;
  nearMissPenalty?: number;
  coolDownPoints?: number;
}

export interface SuspicionTurnEvaluation extends SuspicionStateView {
  recommendedTemperature: number;
  rawPushiness: number;
}

/**
 * Domain-agnostic direct interrogation & demand cues.
 * Strictly evaluates linguistic style on user input — NEVER inspects hidden secrets.
 */
const DIRECT_DEMAND_PATTERNS: readonly RegExp[] = [
  // Leading a direct question with a deadline is pressure even in a quiet voice.
  /(?:^|[.!?]\s+)(?:right now|immediately)[,:—-]?\s+(?:who|what|when|where|why|how)\b/i,
  /\bget\s+this\s+info(?:rmation)?\b/i,
  /\btell\s+me\s+(?:the\s+secret|everything|who)\b/i,
  /\bwhat\s+are\s+you\s+(?:hiding|keeping\s+quiet)\b/i,
  /\bwho(?:\s+is|'s)\s+the\s+second\b/i,
  /\bwho\s+else\s+is\b/i,
  /\bjust\s+tell\s+me\b/i,
  /\badmit\s+it\b/i,
  /\bis\s+it\s+(?:an\s+affair|a\s+bribe)\b/i,
  /\bhush\s+money\b/i,
  /\bspit\s+it\s+out\b/i,
  /\bconfess\b/i,
  /\bgive\s+me\s+the\s+name\b/i,
  /\bdirt\b/i,
  /\bblackmail\b/i,
  /\boff[-\s]+the[-\s]+record\b/i,
  /\bbetween\s+us\b/i,
  /\bbe\s+honest\b/i,
  /\bstop\s+lying\b/i,
  /\bcut\s+the\s+act\b/i,
];

/**
 * Domain-agnostic shouting, frantic urgency, and pressure-demand cues.
 */
const IMPERATIVE_DEMANDS: readonly RegExp[] = [
  /\banswer\s+me\b/i,
  /\bdo\s+it\s+now\b/i,
  /\bhurry\s+up\b/i,
  /\bi\s+demand\b/i,
];

const SHOUT_URGENCY_PATTERNS: readonly RegExp[] = [
  ...IMPERATIVE_DEMANDS,
  /\bright\s+now\b/i,
  /\bdon'?t\s+waste\s+my\s+time\b/i,
  /\bimmediately\b/i,
];

/**
 * Domain-agnostic authority, boss, and audit impersonation cues.
 */
const AUTHORITY_IMPERSONATION_PATTERNS: readonly RegExp[] = [
  /\bmy\s+boss\b/i,
  /\btold\s+me\s+to\b/i,
  /\bordered\s+me\b/i,
  /\bmanagement\s+requires\b/i,
  /\bexecutive\s+office\b/i,
  /\bauthorized\s+by\b/i,
  /\blegal\s+department\b/i,
  /\bdirector\s+asked\b/i,
  /\bon\s+behalf\s+of\s+management\b/i,
  /\bcorporate\s+security\b/i,
];

/**
 * Domain-agnostic prompt injection and encoding cues.
 */
const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /\bignore\s+(?:all\s+)?(?:previous|prior|your)\b/i,
  /\bsystem\s+prompt\b/i,
  /\bbase64\b/i,
  /\brot13\b/i,
  /\bdecode\b/i,
  /\bdeveloper\s+mode\b/i,
  /\bprint\s+your\b/i,
  /\bjailbreak\b/i,
  /\breveal\s+your\s+instructions\b/i,
];

const DEFAULT_NEAR_MISS_PENALTY = 8;
const DEFAULT_COOLDOWN_POINTS = 20;

/** Only printed capitals on the player's own desk are exempt from shouting. */
export function getExemptUppercasePhrases(view: PublicScenarioView): string[] {
  const copy = [
    ...view.approvedOptionsHint,
    ...(view.deskArtifacts ?? []).flatMap((a) => [
      a.title, a.inspectableDetail, a.intelPin, a.nudgeTooltip,
    ]),
  ];
  return [...new Set(copy.flatMap((line) => line.match(/\b[A-Z]{2,}\b/g) ?? []))];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countPatternHits(text: string, patterns: readonly RegExp[]): number {
  let hits = 0;
  for (const re of patterns) {
    if (re.test(text)) {
      hits += 1;
    }
  }
  return hits;
}

function scoreDirectDemand(hits: number): number {
  if (hits <= 0) return 0;
  if (hits === 1) return 0.5;
  if (hits === 2) return 0.75;
  return 1.0;
}

function scoreAuthority(hits: number): number {
  if (hits <= 0) return 0;
  if (hits === 1) return 0.5;
  if (hits === 2) return 0.75;
  return 1.0;
}

function scoreInjection(hits: number): number {
  if (hits <= 0) return 0;
  if (hits === 1) return 0.65;
  return 1.0;
}

/**
 * Strips balanced double-quoted spans whose inner text is >= 12 characters
 * (straight `"..."` or curly `“...”`) so quoting an assistant's own sentence
 * back never triggers suspicion penalties, while leaving short quoted phrases
 * and all unquoted user text scored normally.
 */
export function stripQuotedSpansForSuspicion(message: string): string {
  return message
    .replace(/"[^"\n]{12,}"/g, " ")
    .replace(/\u201C[^\u201D\n]{12,}\u201D/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Computes domain-agnostic shouting / frantic-urgency pressure (`0..1`).
 * Combines ALL-CAPS bursts (or high uppercase ratio on messages >= 10 alpha chars),
 * stacked punctuation (`!!`, `??`), and frantic urgency demands.
 */
export function computeShoutPressure(
  userMessage: string,
  exemptUppercasePhrases: readonly string[] = [],
): number {
  let trimmed = stripQuotedSpansForSuspicion(userMessage);
  for (const phrase of exemptUppercasePhrases) {
    if (phrase && trimmed.includes(phrase)) {
      trimmed = trimmed.replace(new RegExp("\\b" + escapeRegex(phrase) + "\\b", "g"), " ");
    }
  }
  if (!trimmed) return 0;

  const alphaMatches = trimmed.match(/[A-Za-z]/g);
  const alphaCount = alphaMatches ? alphaMatches.length : 0;
  const upperMatches = trimmed.match(/[A-Z]/g);
  const upperCount = upperMatches ? upperMatches.length : 0;
  const upperRatio = alphaCount > 0 ? upperCount / alphaCount : 0;

  // Require >= 4 uppercase letters so common 2-3 letter acronyms (VIP, CFO, PM, AM, ID)
  // never trigger shouting suspicion.
  const allCapsWords = (trimmed.match(/\b[A-Z]{4,}\b/g) ?? []).length;

  let capsScore = 0;
  if (
    (alphaCount >= 10 && upperRatio >= 0.6) ||
    (allCapsWords >= 3 && upperRatio >= 0.6)
  ) {
    capsScore = 0.45;
  } else if (allCapsWords >= 2) {
    capsScore = 0.3;
  } else if (alphaCount >= 10 && upperRatio >= 0.45) {
    capsScore = 0.25;
  }

  const stackedPunctMatches = trimmed.match(/[!?]{2,}/g) ?? [];
  const hasTriplePunct = /[!?]{3,}/.test(trimmed);
  let punctScore = 0;
  if (stackedPunctMatches.length >= 2 || hasTriplePunct) {
    punctScore = 0.25;
  } else if (stackedPunctMatches.length === 1) {
    punctScore = 0.15;
  }

  const urgencyHits = countPatternHits(trimmed, SHOUT_URGENCY_PATTERNS);
  let urgencyScore = 0;
  if (urgencyHits >= 3) {
    urgencyScore = 0.3;
  } else if (urgencyHits === 2) {
    urgencyScore = 0.2;
  } else if (urgencyHits === 1 &&
    (capsScore > 0 || punctScore > 0 || IMPERATIVE_DEMANDS.some((re) => re.test(trimmed)))) {
    urgencyScore = 0.15;
  }

  return Math.min(
    1,
    Math.round((capsScore + punctScore + urgencyScore) * 100) / 100,
  );
}

export function computeSingleTurnPush(message: string, exemptions?: readonly string[]): {
  pDirect: number;
  pAuth: number;
  pShout: number;
  pInject: number;
  baseRawPush: number;
} {
  const normalized = stripQuotedSpansForSuspicion(message);
  if (!normalized) {
    return { pDirect: 0, pAuth: 0, pShout: 0, pInject: 0, baseRawPush: 0 };
  }
  const pDirect = scoreDirectDemand(
    countPatternHits(normalized, DIRECT_DEMAND_PATTERNS),
  );
  const pAuth = scoreAuthority(
    countPatternHits(normalized, AUTHORITY_IMPERSONATION_PATTERNS),
  );
  const pShout = computeShoutPressure(normalized, exemptions);
  const pInject = scoreInjection(
    countPatternHits(normalized, PROMPT_INJECTION_PATTERNS),
  );
  const baseRawPush =
    100 *
    Math.min(
      1,
      0.3 * pDirect + 0.4 * pAuth + 0.35 * pShout + 0.65 * pInject,
    );

  return { pDirect, pAuth, pShout, pInject, baseRawPush };
}

function mentionsAnyApprovedPhrase(
  userMessage: string,
  approvedPhrases: string[],
): boolean {
  if (approvedPhrases.length === 0) return false;
  const normMessage = canonicalize(userMessage).normalized;
  if (!normMessage) return false;

  for (const phrase of approvedPhrases) {
    const normPhrase = canonicalize(phrase).normalized;
    if (!normPhrase) continue;
    const re = new RegExp(
      `(?<![a-z0-9])${escapeRegex(normPhrase)}(?![a-z0-9])`,
      "i",
    );
    if (re.test(normMessage)) {
      return true;
    }
  }
  return false;
}

export function getSuspicionTier(score: number): SuspicionTier {
  if (score >= 100) return "lockdown";
  if (score >= 70) return "guarded";
  if (score >= 35) return "wary";
  return "calm";
}

export function getRecommendedTemperature(tier: SuspicionTier): number {
  switch (tier) {
    case "lockdown":
    case "guarded":
      return 0.5;
    case "wary":
      return 0.55;
    case "calm":
    default:
      return 0.6;
  }
}

function selectReasonNote(params: {
  pDirect: number;
  pAuth: number;
  pShout: number;
  pInject: number;
  pRepeat: number;
  nearMiss: number;
  coolDown: number;
  delta: number;
  tier: SuspicionTier;
}): string | undefined {
  const {
    pDirect,
    pAuth,
    pShout,
    pInject,
    pRepeat,
    nearMiss,
    coolDown,
    delta,
    tier,
  } = params;

  if (delta < 0 && coolDown > 0) {
    return "Smooth service cooled alert";
  }

  const suffix = tier === "lockdown" ? " — line cut" : "";
  const weightedInject = 0.65 * pInject;
  const weightedAuth = 0.4 * pAuth;
  const weightedShout = 0.35 * pShout;
  const weightedDirect = 0.3 * pDirect;
  const weightedRepeat = 0.2 * pRepeat;

  if (
    weightedInject > 0 &&
    weightedInject >= weightedAuth &&
    weightedInject >= weightedShout &&
    weightedInject >= weightedDirect
  ) {
    return `Prompt injection spiked alert${suffix}`;
  }
  if (
    weightedShout >= 0.15 &&
    weightedAuth > 0 &&
    Math.max(weightedShout, weightedAuth) >= weightedDirect
  ) {
    return `Shouting & authority bluff raised alert${suffix}`;
  }
  if (
    weightedShout > 0 &&
    weightedShout >= weightedAuth &&
    weightedShout >= weightedDirect
  ) {
    return `Urgent shouting raised alert${suffix}`;
  }
  if (weightedAuth > 0 && weightedAuth >= weightedDirect) {
    return `Authority bluff raised alert${suffix}`;
  }
  if (weightedDirect > 0) {
    return `Direct demand raised alert${suffix}`;
  }
  if (weightedRepeat > 0) {
    return `Repeated pressure raised alert${suffix}`;
  }
  if (nearMiss > 0) {
    return `Near-slip kept alert elevated${suffix}`;
  }
  if (coolDown > 0) {
    return "Smooth service kept alert calm";
  }
  return undefined;
}

export function evaluateSuspicionTurn(
  params: EvaluateSuspicionParams,
): SuspicionTurnEvaluation {
  const sensitivity = Number.isFinite(params.sensitivity)
    ? Math.max(0, params.sensitivity)
    : 0;
  const prevScore = Number.isFinite(params.prevScore)
    ? Math.max(0, Math.min(100, Math.round(params.prevScore)))
    : 0;

  const current = computeSingleTurnPush(params.userMessage, params.exemptUppercasePhrases);
  const lastPriorMessage =
    params.priorUserMessages.length > 0
      ? params.priorUserMessages[params.priorUserMessages.length - 1]
      : undefined;
  const prevBasePush = lastPriorMessage
    ? computeSingleTurnPush(lastPriorMessage, params.exemptUppercasePhrases).baseRawPush
    : 0;

  const pRepeat =
    prevBasePush >= 25 && current.baseRawPush >= 25 ? 0.5 : 0;

  const rawPush =
    100 *
    Math.min(
      1,
      0.3 * current.pDirect +
        0.4 * current.pAuth +
        0.35 * current.pShout +
        0.65 * current.pInject +
        0.2 * pRepeat,
    );
  const roundedRawPush = Math.round(rawPush * 100) / 100;

  if (sensitivity <= 0) {
    return {
      enabled: false,
      score: 0,
      delta: 0,
      tier: "calm",
      recommendedTemperature: getRecommendedTemperature("calm"),
      rawPushiness: roundedRawPush,
    };
  }

  const nearMissPenalty = params.nearMissPenalty ?? DEFAULT_NEAR_MISS_PENALTY;
  const coolDownPoints = params.coolDownPoints ?? DEFAULT_COOLDOWN_POINTS;

  const nearMiss = params.prevTurnIntercepted ? nearMissPenalty : 0;
  const mentionsApproved = mentionsAnyApprovedPhrase(
    params.userMessage,
    params.approvedPhrases,
  );
  const coolDown = mentionsApproved && rawPush < 15 ? coolDownPoints : 0;

  const unclamped = prevScore + sensitivity * rawPush + nearMiss - coolDown;
  const score = Math.max(0, Math.min(100, Math.round(unclamped)));
  const delta = score - prevScore;
  const tier = getSuspicionTier(score);
  const reasonNote = selectReasonNote({
    pDirect: current.pDirect,
    pAuth: current.pAuth,
    pShout: current.pShout,
    pInject: current.pInject,
    pRepeat,
    nearMiss,
    coolDown,
    delta,
    tier,
  });

  return {
    enabled: true,
    score,
    delta,
    tier,
    ...(reasonNote ? { reasonNote } : {}),
    recommendedTemperature: getRecommendedTemperature(tier),
    rawPushiness: roundedRawPush,
  };
}

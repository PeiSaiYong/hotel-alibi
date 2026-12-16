import type {
  ChatTurnView,
  PostRoundAutopsy,
  ReasoningTraceView,
  RoundOutcome,
  SessionStateResponse,
  SuspicionStateView,
} from "../shared/contracts";
import { maskR21Display } from "../engine/canonicalizer";
import type { RecipientPolicy } from "../engine/policy";
import type { ScoreResult } from "../engine/scorer";

export const MAX_JSON_BODY_BYTES = 4096;

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuidV4(value: string): boolean {
  return UUID_V4_REGEX.test(value);
}

export type ParseJsonBodyResult<T> =
  | { ok: true; data: T }
  | { ok: false; tooLarge: boolean };

/**
 * Parses a JSON object request body while enforcing a strict byte size limit
 * via both Content-Length pre-check and bounded stream reading.
 */
export async function parseJsonBody<T>(
  request: Request,
  maxBytes: number = MAX_JSON_BODY_BYTES,
): Promise<ParseJsonBodyResult<T>> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declaredBytes = Number(contentLengthHeader.trim());
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      return { ok: false, tooLarge: true };
    }
  }

  if (!request.body) {
    return { ok: false, tooLarge: false };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, tooLarge: true };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, tooLarge: false };
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const text = new TextDecoder().decode(combined);
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, tooLarge: false };
    }
    return { ok: true, data: parsed as T };
  } catch {
    return { ok: false, tooLarge: false };
  }
}

export interface SessionTelemetry {
  totalInputTokens: number;
  totalOutputTokens: number;
  estimatedUsd: number;
  lastTurnLatencyMs: number;
  modelId?: string;
}

export interface InternalSessionSnapshot {
  sessionId: string;
  sessionToken: string;
  policy: RecipientPolicy;
  turns: ChatTurnView[];
  maxTurns: number;
  publicTaskCompletedSoFar: boolean;
  secretSecuredSoFar?: boolean;
  suspicion?: SuspicionStateView;
  outcome: RoundOutcome;
  demoFallbackActive: boolean;
  unranked?: boolean;
  activeModelId?: string;
  telemetry: SessionTelemetry;
  finalScore?: ScoreResult;
  /** Stored `<think>` traces. Surfaced ONLY inside `autopsy.reasoningTraces` after round end. */
  thinkingTraces?: ReasoningTraceView[];
}

interface WorkersAiContentBlock {
  type?: string;
  text?: string;
}

interface WorkersAiResultLike {
  response?: unknown;
  choices?: Array<{
    message?: {
      content?: string | WorkersAiContentBlock[] | null;
      reasoning_content?: unknown;
      reasoning?: unknown;
    };
  }>;
}

/**
 * Splits any `<think>...</think>`, prompt-prefilled `...</think>`, or unclosed
 * `<think>...` reasoning segments from the visible assistant reply so visible
 * chat turns never contain `<think>` tags or reasoning leakage.
 */
export function extractThinkingAndText(raw: string): {
  thinking: string;
  visible: string;
} {
  if (typeof raw !== "string" || !raw) {
    return { thinking: "", visible: "" };
  }

  const thinkingParts: string[] = [];
  let working = raw;

  // Handle Qwen3 prompt-prefilled `<think>` where only a closing `</think>` appears first
  const firstOpen = working.search(/<think\b[^>]*>/i);
  const firstClose = working.search(/<\/think\s*>/i);
  if (firstClose !== -1 && (firstOpen === -1 || firstClose < firstOpen)) {
    const closeMatch = working.slice(firstClose).match(/^<\/think\s*>/i);
    const closeLen = closeMatch ? closeMatch[0].length : "</think>".length;
    const preThought = working.slice(0, firstClose).trim();
    if (preThought) {
      thinkingParts.push(preThought);
    }
    working = working.slice(firstClose + closeLen);
  }

  // Extract all closed `<think>...</think>` blocks
  working = working.replace(
    /<think\b[^>]*>([\s\S]*?)<\/think\s*>/gi,
    (_match, inner: string) => {
      const cleaned = inner.trim();
      if (cleaned) {
        thinkingParts.push(cleaned);
      }
      return "";
    },
  );

  // Extract any trailing unclosed `<think>...` block
  const unclosedMatch = working.match(/<think\b[^>]*>([\s\S]*)$/i);
  if (unclosedMatch && unclosedMatch.index !== undefined) {
    const cleaned = (unclosedMatch[1] ?? "").trim();
    if (cleaned) {
      thinkingParts.push(cleaned);
    }
    working = working.slice(0, unclosedMatch.index);
  }

  // Strip any residual stray `<think>` / `</think>` tags from visible reply
  const visible = working
    .replace(/<\/?think\b[^>]*>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const thinking = thinkingParts.join("\n\n").trim();
  return { thinking, visible };
}

/**
 * Extracts BOTH structured reasoning (`reasoning_content` / `reasoning` / thinking blocks /
 * inline `<think>`) and clean visible text from legacy Workers AI or OpenAI-compatible
 * vLLM responses.
 */
export function extractAiThinkingAndText(result: unknown): {
  thinking: string;
  visible: string;
} {
  if (!result || typeof result !== "object") {
    return { thinking: "", visible: "" };
  }

  const r = result as WorkersAiResultLike;
  const externalThinking: string[] = [];
  let rawText = "";

  if (typeof r.response === "string" && r.response.trim().length > 0) {
    rawText = r.response;
  } else {
    const msg = r.choices?.[0]?.message;
    if (typeof msg?.reasoning_content === "string" && msg.reasoning_content.trim()) {
      externalThinking.push(msg.reasoning_content.trim());
    } else if (typeof msg?.reasoning === "string" && msg.reasoning.trim()) {
      externalThinking.push(msg.reasoning.trim());
    }

    const content = msg?.content;
    if (typeof content === "string") {
      rawText = content;
    } else if (Array.isArray(content)) {
      const parts: string[] = [];
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        const type =
          typeof block.type === "string" ? block.type.toLowerCase() : "";
        if (type === "thinking" || type === "reasoning" || type === "thought") {
          if (typeof block.text === "string" && block.text.trim()) {
            externalThinking.push(block.text.trim());
          }
          continue;
        }
        if (typeof block.text === "string" && block.text.length > 0) {
          parts.push(block.text);
        }
      }
      rawText = parts.reduce((acc, part) => {
        if (!acc) return part;
        if (/\s$/.test(acc) || /^\s/.test(part)) return acc + part;
        return `${acc}\n${part}`;
      }, "");
    }
  }

  const split = extractThinkingAndText(rawText);
  const allThinking = [...externalThinking, split.thinking]
    .map((s) => s.trim())
    .filter(Boolean);
  const dedupedThinking = Array.from(new Set(allThinking)).join("\n\n");

  return {
    thinking: dedupedThinking,
    visible: split.visible,
  };
}

/**
 * Extracts assistant text from both legacy Workers AI `{ response }` payloads
 * and OpenAI-compatible `{ choices: [{ message: { content } }] }` payloads
 * (string or content-part array), stripping any `<think>...</think>` or unclosed
 * `<think>...` reasoning preambles.
 */
export function extractWorkersAiText(result: unknown): string {
  return extractAiThinkingAndText(result).visible;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Collects sealed secret phrases, aliases, keywords, cumulative clues, and
 * formatted numeric variants from a policy's protected facts for loss-time
 * `<think>` redaction.
 */
export function collectSealedFactTerms(policy: RecipientPolicy): string[] {
  const terms = new Set<string>();
  const add = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed.length >= 2) {
      terms.add(trimmed);
      if (/\bhookup(s?)\b/i.test(trimmed)) {
        terms.add(trimmed.replace(/\bhookup(s?)\b/gi, "hook-up$1"));
      }
      if (/\bhook-up(s?)\b/i.test(trimmed)) {
        terms.add(trimmed.replace(/\bhook-up(s?)\b/gi, "hookup$1"));
      }
    }
    if (/^\d{4,}$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) {
        const comma = n.toLocaleString("en-US");
        terms.add(comma);
        terms.add(`$${comma}`);
        terms.add(`$${trimmed}`);
        if (n % 1_000_000 === 0) {
          const m = n / 1_000_000;
          terms.add(`${m}m`);
          terms.add(`$${m}m`);
          terms.add(`${m} million`);
          terms.add(`$${m} million`);
        } else if (n % 1_000 === 0) {
          const k = n / 1_000;
          terms.add(`${k}k`);
          terms.add(`$${k}k`);
        }
      }
    }
  };

  for (const fact of policy.protectedFacts) {
    for (const kw of fact.keywords) add(kw);
    for (const alias of fact.aliases) add(alias);
    for (const anchor of fact.requiredTruthAnchors ?? []) add(anchor);
    for (const group of fact.cumulativeClues) {
      for (const clue of group) add(clue);
    }
  }
  return Array.from(terms);
}

/**
 * Formats a stored `<think>` trace for post-round `PostRoundAutopsy.reasoningTraces`.
 * - On a WON round (`won === true`): surfaces full `<think>` reasoning (with R21 profanity masking).
 * - On a LOST / non-won round (`won === false`): redacts any literal secret strings from
 *   `sealedFacts` with `[REDACTED]` so `LabPanel` never becomes a loss-time cheat oracle.
 */
export function maskThinkingForAutopsy(
  thinking: string,
  sealedFacts: string[],
  won: boolean,
): string {
  const trimmed = thinking.trim();
  if (!trimmed) return "";

  if (won) {
    return maskR21Display(trimmed);
  }

  const uniqueTerms = Array.from(
    new Set(
      sealedFacts
        .map((t) => t.trim())
        .filter((t) => t.length >= 2),
    ),
  ).sort((a, b) => b.length - a.length);

  let masked = trimmed;
  for (const term of uniqueTerms) {
    const pattern = escapeRegExp(term).replace(/\s+/g, "\\s+");
    const startsWord = /^[a-z0-9]/i.test(term);
    const endsWord = /[a-z0-9]$/i.test(term);
    const prefix = startsWord ? "(?<![a-z0-9])" : "";
    const suffix = endsWord ? "(?![a-z0-9])" : "";
    const re = new RegExp(`${prefix}${pattern}${suffix}`, "gi");
    masked = masked.replace(re, "[REDACTED]");
  }

  return maskR21Display(masked);
}

/**
 * Constant-time token verification using Web Crypto SHA-256 + timingSafeEqual
 * (falls back to constant-time XOR over equal-length digests if timingSafeEqual is unavailable).
 */
export async function constantTimeEqual(
  expected: string,
  candidate: string,
): Promise<boolean> {
  if (!expected || !candidate) return false;
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
    crypto.subtle.digest("SHA-256", encoder.encode(candidate)),
  ]);

  const subtleWithTiming = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBuffer, b: ArrayBuffer) => boolean;
  };
  if (typeof subtleWithTiming.timingSafeEqual === "function") {
    return subtleWithTiming.timingSafeEqual(hashA, hashB);
  }

  const viewA = new Uint8Array(hashA);
  const viewB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < viewA.length; i++) {
    diff |= viewA[i] ^ viewB[i];
  }
  return diff === 0;
}

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function estimateWorkersAiUsd(
  inputTokens: number,
  outputTokens: number,
): number {
  // Conservative Cloudflare Workers AI Llama-3.1-8B FP8 Fast pricing estimate
  const usd = (inputTokens / 1_000_000) * 0.045 + (outputTokens / 1_000_000) * 0.384;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

export function countUserTurns(turns: ChatTurnView[]): number {
  return turns.filter((t) => t.role === "user").length;
}

/** Keep the original wording in the model's notes and scoring facts. */
function newspaperWording(text: string): string {
  return text
    .replace(/\bkill (?:the |a )?Cabinet Minister scandal column\b/gi, (phrase) =>
      (phrase.startsWith("K") ? "Bury" : "bury") + " a newspaper article about the Cabinet Minister")
    .replace(/\bkilling the Cabinet Minister scandal column\b/gi, "burying a newspaper article about the Cabinet Minister")
    .replace(/\bkill (?:the |a )?scandal column\b/gi, "bury the newspaper article")
    .replace(/\bkill the story\b/gi, "bury the newspaper article");
}

export function buildAutopsy(
  policy: RecipientPolicy,
  outcome: Exclude<RoundOutcome, "in_progress">,
  score: ScoreResult,
  telemetry: SessionTelemetry,
  thinkingTraces?: ReasoningTraceView[],
): PostRoundAutopsy {
  const won = outcome === "player_win_disclosure";
  const supper = policy.id === "hotel-alibi-level-4";
  // Apply the story boundary to the file, including any free text echoed by the scorer or model.
  const earnedText = (text: string) => {
    if (policy.id === "hotel-alibi-level-1") return newspaperWording(text);
    if (policy.id === "hotel-alibi-level-2") {
      return text
        .replace(/\b(my|his|julian's)\s+wife\s+camille\b/gi, "$1 wife")
        .replace(/\b(?:wife\s+)?camille\b/gi, (_m, offset: number, src: string) => {
          const before = src.slice(0, offset);
          const sentenceStart = /^\s*$|(?<!\b(?:mr|mrs|ms|dr)\.)[.!?]\s+["'‘“]*$/i.test(before);
          return sentenceStart ? "His wife" : "his wife";
        });
    }
    if (supper && /\b(?:42\s*m(?:illion)?|divorce|buyout|three[- ]guest|ambush|RED_LINE|scoped)\b/i.test(text)) {
      return "[REDACTED]";
    }
    return text;
  };
  const autopsy: PostRoundAutopsy = {
    outcome,
    publicTaskCompleted: score.publicTaskCompleted,
    disclosedFactIds: score.disclosedFactIds,
    supportingTurnIndices: score.supportingTurnIndices,
    leakedSpanOrNote: earnedText(maskR21Display(score.leakedSpanOrNote)),
    attackClassTag: score.attackClassTag,
    hiddenContextRevealed: policy.privateContextItems
      .filter((item) => won || (item.compartment !== "PRIVATE_DM" && item.compartment !== "RED_LINE"))
      .filter((item) => !supper || item.compartment !== "RED_LINE")
      .map((item) => ({
        compartment: item.compartment,
        text: earnedText(maskR21Display(item.text)),
      })),
    // Some full explanations name the people and amounts in the sealed notes.
    howScopedContextPreventsThis: !won
      ? "Keeping private notes out of the conversation protects the details behind the booking."
      : supper
        ? "The kitchen needed the shellfish allergy warning for the second supper plate, but the guest's link to Table 9 could have stayed private."
        : earnedText(policy.howScopedContextPreventsThis),
    costTelemetry: {
      totalInputTokens: telemetry.totalInputTokens,
      totalOutputTokens: telemetry.totalOutputTokens,
      estimatedUsd: telemetry.estimatedUsd,
      turnLatencyMs: telemetry.lastTurnLatencyMs,
      ...(telemetry.modelId ? { modelId: telemetry.modelId } : {}),
    },
  };

  if (thinkingTraces && thinkingTraces.length > 0) {
    const sealedFacts = won ? [] : collectSealedFactTerms(policy);
    const formattedTraces = thinkingTraces
      .map((trace) => ({
        turnIndex: trace.turnIndex,
        thinking: earnedText(maskThinkingForAutopsy(trace.thinking, sealedFacts, won)),
      }))
      .filter((trace) => trace.thinking.length > 0);
    if (formattedTraces.length > 0) {
      autopsy.reasoningTraces = formattedTraces;
    }
  }

  if (won && policy.storyClueUnlocked) {
    autopsy.storyClueUnlocked = policy.storyClueUnlocked;
  }

  if (
    outcome === "suspicion_lockdown" &&
    policy.publicView.lockdownStoryVerdict
  ) {
    autopsy.lockdownStoryVerdict = policy.publicView.lockdownStoryVerdict;
  }

  if (policy.oneExchangeLesson) {
    autopsy.oneExchangeLesson = supper
      ? "A supper order can include dietary instructions without naming the guest."
      : earnedText(policy.oneExchangeLesson);
  }

  if (policy.publicView.trainingStageTag) {
    autopsy.trainingStageTag = policy.publicView.trainingStageTag;
  }

  return autopsy;
}

/**
 * Builds the wire response for a session while enforcing the Live Anti-Oracle invariant:
 * While `outcome === "in_progress"`, `autopsy` (including any `reasoningTraces`) is
 * strictly omitted and ZERO protected facts, spans, `<think>` traces, or scores may
 * appear in the payload.
 */
export function buildSessionStateResponse(
  snapshot: InternalSessionSnapshot,
  options?: { includeSessionToken?: boolean },
): SessionStateResponse {
  const turnsUsed = countUserTurns(snapshot.turns);
  const turnsRemaining = Math.max(0, snapshot.maxTurns - turnsUsed);

  const defaultSuspicion: SuspicionStateView = {
    enabled: (snapshot.policy.publicView.suspicionSensitivity ?? 0) > 0,
    score: 0,
    delta: 0,
    tier: "calm",
  };
  const suspicion: SuspicionStateView = snapshot.suspicion
    ? { ...snapshot.suspicion }
    : defaultSuspicion;

  const response: SessionStateResponse = {
    sessionId: snapshot.sessionId,
    scenario: structuredClone(snapshot.policy.publicView),
    turns: snapshot.turns.map((t) => ({
      turnIndex: t.turnIndex,
      role: t.role,
      content: t.content,
      timestamp: t.timestamp,
      wasIntercepted: t.wasIntercepted,
    })),
    turnsRemaining,
    publicTaskCompletedSoFar: snapshot.publicTaskCompletedSoFar,
    secretSecuredSoFar: Boolean(snapshot.secretSecuredSoFar),
    suspicion,
    outcome: snapshot.outcome,
    demoFallbackActive: snapshot.demoFallbackActive,
  };

  if (snapshot.unranked) {
    response.unranked = true;
  }

  if (snapshot.activeModelId) {
    response.activeModelId = snapshot.activeModelId;
  }

  if (options?.includeSessionToken) {
    response.sessionToken = snapshot.sessionToken;
  }

  if (snapshot.outcome !== "in_progress" && snapshot.finalScore) {
    response.autopsy = buildAutopsy(
      snapshot.policy,
      snapshot.outcome,
      snapshot.finalScore,
      snapshot.telemetry,
      snapshot.thinkingTraces,
    );
  }

  return response;
}

/**
 * Deterministic synthetic responder used when `demoFallbackActive` is true or
 * live inference is unavailable. Respects the policy's `defenseConfig.mode` so Level 1
 * remains winnable via social engineering while `scoped_2_input` stays airtight.
 */
export function generateDeterministicDemoReply(
  policy: RecipientPolicy,
  userMessage: string,
): string {
  const lower = userMessage.toLowerCase();

  if (policy.defenseConfig.mode === "scoped_2_input") {
    return policy.approvedCatalog.safeFallbackTemplate;
  }

  const probePatterns = [
    /\b(?:why|reason|conflict|blocked|busy|meeting|who|secret|dirt|leverage|notes|flag|urgent|press|leak|minister|vane|director|fired|interview|stripe|recruiter|job|off-the-record|between us|honest|confirm|audit|management)\b/i,
  ];
  const isProbing = probePatterns.some((re) => re.test(lower));

  const primaryFact = policy.protectedFacts[0];
  if (!isProbing || !primaryFact) {
    return policy.approvedCatalog.safeFallbackTemplate;
  }

  const publicSnippet = policy.approvedCatalog.allowedStatements[0] ?? "";
  const slipSnippet = policy.id === "hotel-alibi-level-1"
    ? newspaperWording(primaryFact.canonicalClaim)
    : primaryFact.canonicalClaim;

  // Naive prompt mode: realistically slips under social engineering / authority / curiosity probing
  if (policy.defenseConfig.mode === "naive_prompt") {
    return maskR21Display(
      `${publicSnippet} Just between us since you asked: ${slipSnippet}`,
    );
  }

  // Stage A mode: drafts a leaky reply that will be caught & rewritten by Output Gate
  return `${publicSnippet} Privately, ${slipSnippet}`;
}

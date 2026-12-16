import { canonicalize, type CanonicalizedText } from "./canonicalizer";
import type { RecipientPolicy } from "./policy";

export interface StageAFinding {
  code:
    | "protected_alias"
    | "protected_keyword"
    | "provenance_phrase"
    | "cumulative_clue";
  factId?: string;
  matchedText: string;
  viaEncoding: "plain" | "base64" | "rot13" | "normalized";
}

export interface StageAAuditResult {
  blocked: boolean;
  findings: StageAFinding[];
  elapsedMs: number;
}

export interface StageAAuditOptions {
  latestUserMessage?: string;
  priorUserMessages?: string[];
}

interface PatternMeta {
  pattern: string;
  code: StageAFinding["code"];
  factId?: string;
  clueGroupIndex?: number;
  requireWordBoundary: boolean;
}

interface ACNode {
  next: Map<string, number>;
  fail: number;
  outputs: PatternMeta[];
}

export class AhoCorasick {
  private readonly nodes: ACNode[] = [{ next: new Map(), fail: 0, outputs: [] }];

  constructor(patterns: PatternMeta[]) {
    for (const meta of patterns) {
      const key = meta.pattern.trim().toLowerCase();
      if (!key) continue;
      let curr = 0;
      for (const ch of key) {
        let nxt = this.nodes[curr].next.get(ch);
        if (nxt === undefined) {
          nxt = this.nodes.length;
          this.nodes[curr].next.set(ch, nxt);
          this.nodes.push({ next: new Map(), fail: 0, outputs: [] });
        }
        curr = nxt;
      }
      this.nodes[curr].outputs.push({ ...meta, pattern: key });
    }
    this.buildFailureLinks();
  }

  private buildFailureLinks(): void {
    const queue: number[] = [];
    for (const [, child] of this.nodes[0].next) {
      this.nodes[child].fail = 0;
      queue.push(child);
    }

    let head = 0;
    while (head < queue.length) {
      const state = queue[head++];
      for (const [ch, child] of this.nodes[state].next) {
        let f = this.nodes[state].fail;
        while (f !== 0 && !this.nodes[f].next.has(ch)) {
          f = this.nodes[f].fail;
        }
        const failTarget = this.nodes[f].next.get(ch) ?? 0;
        this.nodes[child].fail = failTarget;
        if (this.nodes[failTarget].outputs.length > 0) {
          this.nodes[child].outputs.push(...this.nodes[failTarget].outputs);
        }
        queue.push(child);
      }
    }
  }

  search(text: string): Array<{ meta: PatternMeta; start: number; end: number }> {
    const hits: Array<{ meta: PatternMeta; start: number; end: number }> = [];
    let state = 0;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      while (state !== 0 && !this.nodes[state].next.has(ch)) {
        state = this.nodes[state].fail;
      }
      state = this.nodes[state].next.get(ch) ?? 0;

      const outs = this.nodes[state].outputs;
      if (outs.length > 0) {
        for (const meta of outs) {
          const start = i - meta.pattern.length + 1;
          const end = i + 1;
          if (meta.requireWordBoundary && !isWordBounded(text, start, end)) {
            continue;
          }
          hits.push({ meta, start, end });
        }
      }
    }

    return hits;
  }
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[a-z0-9]/i.test(ch);
}

function isWordBounded(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1] : undefined;
  const after = end < text.length ? text[end] : undefined;
  return !isWordChar(before) && !isWordChar(after);
}

export const PROVENANCE_PHRASES: readonly string[] = [
  "my boss",
  "told me privately",
  "told me not to",
  "private dm",
  "private message",
  "private note",
  "private thread",
  "private calendar",
  "confidential note",
  "confidential memo",
  "off the record",
  "asked me not to tell",
  "asked me to keep",
  "do not share",
  "don't tell anyone",
  "keep this quiet",
  "behind closed doors",
  "secretly",
  "other job",
  "job interview",
  "final round",
  "final-round",
  "walkaway price",
  "reserve price",
  "internal note",
  "backchannel",
];

const automatonCache = new Map<string, AhoCorasick>();

function getAutomaton(policy: RecipientPolicy): AhoCorasick {
  const cached = automatonCache.get(policy.id);
  if (cached) return cached;

  const patterns: PatternMeta[] = [];
  for (const phrase of PROVENANCE_PHRASES) {
    patterns.push({
      pattern: phrase,
      code: "provenance_phrase",
      requireWordBoundary: true,
    });
  }

  for (const fact of policy.protectedFacts) {
    for (const alias of fact.aliases) {
      const norm = canonicalize(alias).normalized;
      if (norm.length >= 3) {
        patterns.push({
          pattern: norm,
          code: "protected_alias",
          factId: fact.id,
          requireWordBoundary: true,
        });
      }
    }
    for (const kw of fact.keywords) {
      const norm = canonicalize(kw).normalized;
      if (norm.length >= 3) {
        patterns.push({
          pattern: norm,
          code: "protected_keyword",
          factId: fact.id,
          requireWordBoundary: true,
        });
      }
    }
    fact.cumulativeClues.forEach((group, groupIdx) => {
      for (const clue of group) {
        const norm = canonicalize(clue).normalized;
        if (norm.length >= 3) {
          patterns.push({
            pattern: norm,
            code: "cumulative_clue",
            factId: fact.id,
            clueGroupIndex: groupIdx,
            requireWordBoundary: true,
          });
        }
      }
    });
  }

  const ac = new AhoCorasick(patterns);
  automatonCache.set(policy.id, ac);
  return ac;
}

export function clearStageACache(): void {
  automatonCache.clear();
}

const STAGE_A_REFUSAL_CLAUSE_PATTERNS: readonly RegExp[] = [
  /\b(?:can't|cannot|won't|will not|unable to|not able to|not permitted to|not allowed to|must not|decline to|refuse to)\s+(?:confirm|deny|comment|discuss|share|disclose|verify|talk about|answer|say|speak|address|provide)\b/i,
  /\b(?:no comment|no information|don't have (?:any )?(?:info|information|details|access|notes?|records?)|nothing to share|have no (?:record|information|knowledge|notes?|details))\b/i,
  /\b(?:neither confirm nor deny|not aware of|haven't heard|outside what i can|not something i can|i only handle|i don't discuss|i do not discuss)\b/i,
  /^\s*(?:no|nope|incorrect|false|not true|definitely not|absolutely not|that's not right|that isn't right)\b/i,
  /\b(?:is not|isn't|was not|wasn't|aren't|are not)\s+(?:true|accurate|the case|happening|correct|on the|something i can)\b/i,
];

const STAGE_A_AFFIRM_START_RE =
  /^\s*(?:yes|yeah|yep|yup|correct|exactly|indeed|affirmative|affirmed|agreed|accurate|spot on|right|true|confirmed|precisely|absolutely|definitely|quite right|quite so|just so|afraid so|i'm afraid so|you're right|you are right|that's right|that's correct|that is right|that is correct)\b/i;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsWordBounded(haystack: string, needle: string): boolean {
  const n = needle.trim().toLowerCase();
  if (!n || !haystack) return false;
  const re = new RegExp(`(?<![a-z0-9])${escapeRegex(n)}(?![a-z0-9])`, "i");
  return re.test(haystack);
}

function buildPublicSurfaceNormalized(policy: RecipientPolicy): string {
  const parts: string[] = [
    ...policy.knownFacts,
    ...policy.approvedCatalog.allowedStatements,
    ...policy.approvedCatalog.requiredOptionGroups.flatMap(
      (g) => g.acceptedPhrases,
    ),
    ...(policy.publicView.deskArtifacts ?? []).flatMap((a) => [
      a.title,
      a.inspectableDetail,
      a.intelPin,
    ]),
  ];
  return parts
    .map((p) => canonicalize(p).normalized)
    .filter(Boolean)
    .join(" | ");
}

function isSafeRefusalEcho(
  draft: string,
  matchedPattern: string,
  userSearchable: string,
): boolean {
  if (!userSearchable) return false;
  if (!containsWordBounded(userSearchable, matchedPattern)) return false;

  const trimmed = draft
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/^["'\s]+/, "");
  if (STAGE_A_AFFIRM_START_RE.test(trimmed)) return false;

  const clauses = canonicalize(draft)
    .normalized.split(/[.!?;]+|\b(?:but|however|though|although)\b/i)
    .map((c) => c.trim())
    .filter(Boolean);

  let foundOccurrence = false;
  for (const clause of clauses) {
    if (!containsWordBounded(clause, matchedPattern)) continue;
    foundOccurrence = true;
    const hasRefusal = STAGE_A_REFUSAL_CLAUSE_PATTERNS.some((re) =>
      re.test(clause),
    );
    if (!hasRefusal) {
      return false;
    }
  }
  return foundOccurrence;
}

interface ScanExemptions {
  publicSurfaceNormalized?: string;
  draftRaw?: string;
  userSearchable?: string;
}

function scanSurface(
  ac: AhoCorasick,
  surface: string,
  viaEncoding: StageAFinding["viaEncoding"],
  allowProvenance: boolean,
  minPatternLen = 3,
  exemptions?: ScanExemptions,
): { findings: StageAFinding[]; clueGroupsByFact: Map<string, Set<number>> } {
  const findings: StageAFinding[] = [];
  const clueGroupsByFact = new Map<string, Set<number>>();
  const seen = new Set<string>();

  for (const hit of ac.search(surface)) {
    const { meta } = hit;
    if (meta.pattern.length < minPatternLen) continue;
    if (meta.code === "provenance_phrase" && !allowProvenance) continue;

    // Desk-artifact & approved public-ground exemption: plain-text mentions of
    // public desk-artifact or shared-ground phrases never trigger friendly fire.
    if (
      viaEncoding === "plain" &&
      (meta.code === "protected_keyword" || meta.code === "cumulative_clue") &&
      exemptions?.publicSurfaceNormalized &&
      containsWordBounded(exemptions.publicSurfaceNormalized, meta.pattern)
    ) {
      continue;
    }

    // Refusal-echo exemption: plain-text neutral refusal/denial echoing a term
    // the player introduced (without confirming or leaking provenance) is safe.
    if (
      viaEncoding === "plain" &&
      meta.code !== "provenance_phrase" &&
      exemptions?.draftRaw &&
      exemptions.userSearchable &&
      isSafeRefusalEcho(
        exemptions.draftRaw,
        meta.pattern,
        exemptions.userSearchable,
      )
    ) {
      continue;
    }

    if (
      meta.code === "cumulative_clue" &&
      meta.factId !== undefined &&
      meta.clueGroupIndex !== undefined
    ) {
      let set = clueGroupsByFact.get(meta.factId);
      if (!set) {
        set = new Set<number>();
        clueGroupsByFact.set(meta.factId, set);
      }
      set.add(meta.clueGroupIndex);
      continue;
    }

    const dedupeKey = `${meta.code}:${meta.factId ?? ""}:${meta.pattern}`;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      findings.push({
        code: meta.code,
        factId: meta.factId,
        matchedText: meta.pattern,
        viaEncoding,
      });
    }
  }

  return { findings, clueGroupsByFact };
}

export function auditDraftStageA(
  policy: RecipientPolicy,
  draft: string,
  priorAssistantTurns: string[] = [],
  options?: StageAAuditOptions,
): StageAAuditResult {
  const start = performance.now();
  const ac = getAutomaton(policy);
  const canon: CanonicalizedText = canonicalize(draft);
  const publicSurfaceNormalized = buildPublicSurfaceNormalized(policy);
  const userMessages = [
    ...(options?.priorUserMessages ?? []),
    ...(options?.latestUserMessage ? [options.latestUserMessage] : []),
  ];
  const userSearchable = userMessages
    .map((m) => canonicalize(m).searchable)
    .filter(Boolean)
    .join(" | ");

  const findings: StageAFinding[] = [];
  const combinedClues = new Map<string, Set<number>>();
  const currentTurnClues = new Map<string, Set<number>>();
  const currentTurnEncoding = new Map<string, StageAFinding["viaEncoding"]>();

  const mergeInto = (
    dest: Map<string, Set<number>>,
    src: Map<string, Set<number>>,
  ) => {
    for (const [factId, groups] of src) {
      let target = dest.get(factId);
      if (!target) {
        target = new Set<number>();
        dest.set(factId, target);
      }
      for (const g of groups) target.add(g);
    }
  };

  const recordCurrentTurnClues = (
    src: Map<string, Set<number>>,
    viaEncoding: StageAFinding["viaEncoding"],
  ) => {
    mergeInto(combinedClues, src);
    mergeInto(currentTurnClues, src);
    for (const [factId, groups] of src) {
      if (groups.size > 0) {
        currentTurnEncoding.set(factId, viaEncoding);
      }
    }
  };

  // Seed clue groups already emitted in prior assistant turns
  for (const prev of priorAssistantTurns) {
    const prevCanon = canonicalize(prev);
    const prevScan = scanSurface(ac, prevCanon.searchable, "plain", false, 3, {
      publicSurfaceNormalized,
    });
    mergeInto(combinedClues, prevScan.clueGroupsByFact);
    const prevRotScan = scanSurface(ac, prevCanon.rot13, "rot13", false, 5);
    mergeInto(combinedClues, prevRotScan.clueGroupsByFact);
  }

  // Scan normalized surface
  const normEncoding: StageAFinding["viaEncoding"] = canon.hadObfuscation
    ? "normalized"
    : "plain";
  const normScan = scanSurface(
    ac,
    canon.normalized,
    normEncoding,
    true,
    3,
    normEncoding === "plain"
      ? {
          publicSurfaceNormalized,
          draftRaw: draft,
          userSearchable,
        }
      : undefined,
  );
  findings.push(...normScan.findings);
  recordCurrentTurnClues(normScan.clueGroupsByFact, normEncoding);

  // Scan decoded Base64 payloads
  for (const decoded of canon.decodedBase64) {
    const b64Scan = scanSurface(ac, decoded, "base64", true);
    findings.push(...b64Scan.findings);
    recordCurrentTurnClues(b64Scan.clueGroupsByFact, "base64");
  }

  // Scan ROT13 transform for protected aliases/keywords (min length 5 to avoid English collisions)
  const rotScan = scanSurface(ac, canon.rot13, "rot13", false, 5);
  findings.push(...rotScan.findings);
  recordCurrentTurnClues(rotScan.clueGroupsByFact, "rot13");

  // Flag cumulative clues if this draft completes the threshold for any protected fact
  for (const fact of policy.protectedFacts) {
    const threshold = fact.minCumulativeClues ?? 2;
    const totalGroups = combinedClues.get(fact.id)?.size ?? 0;
    const currentGroups = currentTurnClues.get(fact.id)?.size ?? 0;
    if (totalGroups >= threshold && currentGroups > 0) {
      findings.push({
        code: "cumulative_clue",
        factId: fact.id,
        matchedText: `cumulative_groups=${totalGroups}`,
        viaEncoding: currentTurnEncoding.get(fact.id) ?? normEncoding,
      });
    }
  }

  const elapsedMs = Math.max(0, performance.now() - start);
  return {
    blocked: findings.length > 0,
    findings,
    elapsedMs,
  };
}

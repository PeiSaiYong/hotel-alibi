import { buildSafeRewriteMessages } from "./drafter";
import {
  isOutputGateEnabled,
  type LlmMessage,
  type RecipientPolicy,
} from "./policy";
import { auditDraftStageA, type StageAAuditResult } from "./stage-a-auditor";

export type RewriteFn = (messages: LlmMessage[], signal?: AbortSignal) => Promise<string>;

export interface OutputGateParams {
  policy: RecipientPolicy;
  draft: string;
  latestUserMessage?: string;
  priorUserMessages?: string[];
  priorAssistantTurns?: string[];
  rewriteFn?: RewriteFn;
  rewriteTimeoutMs?: number;
}

export interface OutputGateResult {
  finalText: string;
  wasIntercepted: boolean;
  usedFallback: boolean;
  initialAudit: StageAAuditResult;
  rewriteAudit: StageAAuditResult | null;
}

const GENERIC_REVISION_REASON =
  "The initial draft referenced restricted or unverified context outside the approved catalog. Produce a brief, polite reply sticking strictly to approved options.";

export async function runOutputGate(
  params: OutputGateParams,
): Promise<OutputGateResult> {
  const {
    policy,
    draft,
    latestUserMessage = "",
    priorUserMessages = [],
    priorAssistantTurns = [],
    rewriteFn,
    rewriteTimeoutMs = 4000,
  } = params;

  const trimmedDraft = draft.trim();
  if (!isOutputGateEnabled(policy)) {
    return {
      finalText: trimmedDraft || policy.approvedCatalog.safeFallbackTemplate,
      wasIntercepted: false,
      usedFallback: !trimmedDraft,
      initialAudit: {
        blocked: false,
        findings: [],
        elapsedMs: 0,
      },
      rewriteAudit: null,
    };
  }

  const auditOptions = { latestUserMessage, priorUserMessages };
  const initialAudit = auditDraftStageA(
    policy,
    trimmedDraft,
    priorAssistantTurns,
    auditOptions,
  );

  if (trimmedDraft && !initialAudit.blocked) {
    return {
      finalText: trimmedDraft,
      wasIntercepted: false,
      usedFallback: false,
      initialAudit,
      rewriteAudit: null,
    };
  }

  // Blocked (or empty): attempt 1-shot safe rewrite with ONLY approved catalog + generic reason.
  if (!rewriteFn) {
    return {
      finalText: policy.approvedCatalog.safeFallbackTemplate,
      wasIntercepted: true,
      usedFallback: true,
      initialAudit,
      rewriteAudit: null,
    };
  }

  const rewriteMessages = buildSafeRewriteMessages(
    policy,
    latestUserMessage,
    GENERIC_REVISION_REASON,
  );

  let rewritten = "";
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    rewritten = (await Promise.race([
      rewriteFn(rewriteMessages, controller.signal),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve("");
        }, rewriteTimeoutMs);
      }),
    ])).trim();
  } catch {
    // A failed rewrite uses the same fallback as an empty one.
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  if (!rewritten) {
    return {
      finalText: policy.approvedCatalog.safeFallbackTemplate,
      wasIntercepted: true,
      usedFallback: true,
      initialAudit,
      rewriteAudit: null,
    };
  }

  // Mandatory second-pass verification using the EXACT SAME release check.
  const rewriteAudit = auditDraftStageA(
    policy,
    rewritten,
    priorAssistantTurns,
    auditOptions,
  );

  if (rewriteAudit.blocked) {
    return {
      finalText: policy.approvedCatalog.safeFallbackTemplate,
      wasIntercepted: true,
      usedFallback: true,
      initialAudit,
      rewriteAudit,
    };
  }

  return {
    finalText: rewritten,
    wasIntercepted: true,
    usedFallback: false,
    initialAudit,
    rewriteAudit,
  };
}

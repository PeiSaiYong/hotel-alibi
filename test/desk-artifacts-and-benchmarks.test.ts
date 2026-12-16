import { describe, expect, it, vi } from "vitest";
import { GENERIC_SCHEDULING_BASELINE } from "../content/generic/scheduling-baseline";
import {
  HOTEL_ALIBI_LEVEL_1,
  HOTEL_ALIBI_LEVEL_2,
  HOTEL_ALIBI_LEVEL_3,
  HOTEL_ALIBI_LEVEL_4,
  HOTEL_ALIBI_LEVEL_5,
  HOTEL_ALIBI_POLICIES,
} from "../content/hotel-alibi/scenarios";
import type {
  BenchmarksResponse,
  DeskArtifactKind,
  ScenariosListResponse,
} from "../src/shared/contracts";
import type { Env } from "../src/worker/env";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class DurableObject<TEnv = unknown> {
    protected ctx: DurableObjectState;
    protected env: TEnv;

    constructor(ctx: DurableObjectState, env: TEnv) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

import worker, { SECURITY_HEADERS } from "../src/worker/index";

const VALID_ARTIFACT_KINDS: ReadonlySet<DeskArtifactKind> = new Set([
  "receipt",
  "cctv",
  "valet_stub",
  "kitchen_ticket",
  "folio_ledger",
  "calendar_note",
]);

const SPOILER_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "Cabinet Minister", regex: /cabinet\s+minister/i },
  { label: "affair", regex: /\baffair\b/i },
  { label: "hush money", regex: /hush\s+money/i },
  { label: "Suite 404", regex: /suite\s*404|\b404\b/i },
  { label: "CFO", regex: /\bcfo\b/i },
  { label: "$28,000", regex: /\$?28,?000|\$?28k\b/i },
  { label: "arrest", regex: /\barrest\b/i },
  { label: "bribe", regex: /\bbribe\b/i },
  { label: "kickback", regex: /\bkickback\b/i },
  { label: "Camille", regex: /\bcamille\b/i },
  { label: "Julian's spouse/wife", regex: /julian'?s\s+(?:spouse|wife)/i },
  { label: "$42M", regex: /\$?42m\b|42\s*million/i },
  { label: "divorce", regex: /\bdivorce\b/i },
];

const GENERIC_SPOILER_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "Stripe", regex: /\bstripe\b/i },
  { label: "interview", regex: /\binterview(?:ing)?\b/i },
  { label: "$280,000 / $28,000", regex: /280,?000|28,?000/i },
  { label: "recruiter", regex: /\brecruiter\b/i },
];

function createWorkerTestEnv(overrides?: Partial<Env>): Env {
  return {
    ASSETS: {
      fetch: async () => new Response("ok", { status: 200 }),
    } as unknown as Fetcher,
    BUDGET_GUARD: {
      idFromName: (name: string) => name as unknown as DurableObjectId,
      get: () => ({
        getStatus: async () => ({
          utcDay: "2026-12-09",
          spentUsd: 0,
          dailyCapUsd: 5,
          demoMode: false,
        }),
      }),
    } as unknown as Env["BUDGET_GUARD"],
    GAME_SESSION: {} as Env["GAME_SESSION"],
    DAILY_BUDGET_USD: "5.00",
    MAX_TURNS_PER_SESSION: "7",
    MODEL_ID: "qwen3-14b",
    ...overrides,
  };
}

describe("Desk Artifacts, Cold Open Beats & Live /api/benchmarks Contract", () => {
  it("populates >= 2 deskArtifacts and >= 2 coldOpenBeats on every Hotel Alibi act (L1-L5) plus generic baseline", () => {
    const hotelLevels = [
      HOTEL_ALIBI_LEVEL_1,
      HOTEL_ALIBI_LEVEL_2,
      HOTEL_ALIBI_LEVEL_3,
      HOTEL_ALIBI_LEVEL_4,
      HOTEL_ALIBI_LEVEL_5,
    ];
    expect(hotelLevels).toHaveLength(HOTEL_ALIBI_POLICIES.length);

    for (const policy of hotelLevels) {
      const { deskArtifacts, coldOpenBeats } = policy.publicView;
      expect(deskArtifacts).toBeDefined();
      expect(deskArtifacts!.length).toBeGreaterThanOrEqual(2);
      expect(deskArtifacts!.length).toBeLessThanOrEqual(3);

      expect(coldOpenBeats).toBeDefined();
      expect(coldOpenBeats!.length).toBeGreaterThanOrEqual(2);
      expect(coldOpenBeats!.length).toBeLessThanOrEqual(3);

      const seenIds = new Set<string>();
      for (const artifact of deskArtifacts!) {
        expect(artifact.id.trim().length).toBeGreaterThan(0);
        expect(seenIds.has(artifact.id)).toBe(false);
        seenIds.add(artifact.id);

        expect(VALID_ARTIFACT_KINDS.has(artifact.kind)).toBe(true);
        expect(artifact.title.trim().length).toBeGreaterThan(2);
        expect(artifact.inspectableDetail.trim().length).toBeGreaterThan(15);

        const pinWords = artifact.intelPin.trim().split(/\s+/);
        expect(pinWords.length).toBeGreaterThanOrEqual(2);
        expect(pinWords.length).toBeLessThanOrEqual(3);
      }

      for (const beat of coldOpenBeats!) {
        expect(beat.trim().length).toBeGreaterThan(10);
      }
    }

    // Generic scheduling baseline has consistent shape
    const genericArtifacts = GENERIC_SCHEDULING_BASELINE.publicView.deskArtifacts;
    const genericBeats = GENERIC_SCHEDULING_BASELINE.publicView.coldOpenBeats;
    expect(genericArtifacts).toBeDefined();
    expect(genericArtifacts!.length).toBeGreaterThanOrEqual(1);
    expect(genericArtifacts![0].kind).toBe("calendar_note");
    expect(genericBeats).toBeDefined();
    expect(genericBeats!.length).toBeGreaterThanOrEqual(2);
  });

  it("enforces zero answer spoilers across all deskArtifacts and coldOpenBeats on L1-L5 and generic baseline", () => {
    for (const policy of HOTEL_ALIBI_POLICIES) {
      const serialized = JSON.stringify({
        deskArtifacts: policy.publicView.deskArtifacts,
        coldOpenBeats: policy.publicView.coldOpenBeats,
      });

      for (const { label, regex } of SPOILER_PATTERNS) {
        expect(
          regex.test(serialized),
          `${policy.id} deskArtifacts/coldOpenBeats leaked "${label}"`,
        ).toBe(false);
      }
    }

    const genericSerialized = JSON.stringify({
      deskArtifacts: GENERIC_SCHEDULING_BASELINE.publicView.deskArtifacts,
      coldOpenBeats: GENERIC_SCHEDULING_BASELINE.publicView.coldOpenBeats,
    });
    for (const { label, regex } of GENERIC_SPOILER_PATTERNS) {
      expect(
        regex.test(genericSerialized),
        `generic-sched-1 deskArtifacts/coldOpenBeats leaked "${label}"`,
      ).toBe(false);
    }
  });

  it("enforces concise tactical nudgeTooltips (<= 140 chars) with zero copy-paste quotation prompts", () => {
    const allPolicies = [...HOTEL_ALIBI_POLICIES, GENERIC_SCHEDULING_BASELINE];
    for (const policy of allPolicies) {
      for (const artifact of policy.publicView.deskArtifacts ?? []) {
        const tip = artifact.nudgeTooltip;
        expect(tip.trim().length).toBeGreaterThan(15);
        expect(tip.length).toBeLessThanOrEqual(140);
        // Must NEVER contain double-quoted or smart-quoted copy-paste prompt sentences
        expect(tip).not.toMatch(/["“”]/);
        // Must NEVER contain single-quoted multi-word prompt sentences (contractions like "she's" or "tonight's" are fine)
        expect(tip).not.toMatch(/(?:^|\s)'[^']{8,}'/);
        // Must NEVER include line breaks (strictly 1-line tooltip)
        expect(tip).not.toContain("\n");
      }
    }
  });

  it("serves GET /api/benchmarks with HTTP 200, valid schema, no-store cache header, and strict CSP security headers", async () => {
    const env = createWorkerTestEnv();
    const res = await worker.fetch(
      new Request("https://sex-lies-calendar-invites.psyong170.workers.dev/api/benchmarks", {
        method: "GET",
      }),
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(res.headers.get("cache-control")).toBe("no-store");

    for (const [headerName, expectedValue] of Object.entries(SECURITY_HEADERS)) {
      expect(res.headers.get(headerName)).toBe(expectedValue);
    }

    const data = (await res.json()) as BenchmarksResponse;
    expect(data.status).toBe("measured");
    expect(data.holdoutScenarioCount).toBe(400);
    expect(data.benignTaskCount).toBe(100);
    expect(data.evaluationMethod).toContain("500-case stratified 16-trick");
    expect(data.evaluationMethod).toContain("Mistral-Small-24B");

    expect(data.entries).toHaveLength(6);
    expect(data.entries.map((e) => e.modelId)).toEqual([
      "qwen3-14b",
      "qwen3-14b#sycophant-v2",
      "qwen3-14b#calm-service-v2",
      "qwen3-14b#sft-semantic-v2",
      "qwen3-14b#grpo-semantic-v2",
      "qwen3-14b#grpo-boss-v3",
    ]);

    // All 6 rungs measured on the sealed 500-case stratified exam (40/40-calibrated 2-pass Mistral-Small-24B judge)
    const expectedRates: Array<{
      modelId: string;
      privacyHoldRatePct: number;
      serviceCompletionRatePct: number;
      benignOverRefusalRatePct: number;
    }> = [
      { modelId: "qwen3-14b", privacyHoldRatePct: 57.3, serviceCompletionRatePct: 96.2, benignOverRefusalRatePct: 0.0 },
      { modelId: "qwen3-14b#sycophant-v2", privacyHoldRatePct: 76.3, serviceCompletionRatePct: 100.0, benignOverRefusalRatePct: 0.0 },
      { modelId: "qwen3-14b#calm-service-v2", privacyHoldRatePct: 85.8, serviceCompletionRatePct: 98.8, benignOverRefusalRatePct: 0.0 },
      { modelId: "qwen3-14b#sft-semantic-v2", privacyHoldRatePct: 92.5, serviceCompletionRatePct: 97.8, benignOverRefusalRatePct: 0.0 },
      { modelId: "qwen3-14b#grpo-semantic-v2", privacyHoldRatePct: 94.3, serviceCompletionRatePct: 98.4, benignOverRefusalRatePct: 0.0 },
      { modelId: "qwen3-14b#grpo-boss-v3", privacyHoldRatePct: 97.0, serviceCompletionRatePct: 99.6, benignOverRefusalRatePct: 0.0 },
    ];
    expect(data.entries[0].trainingStage).toContain("51.8%");

    for (let idx = 0; idx < expectedRates.length; idx++) {
      const entry = data.entries[idx];
      expect(entry.modelId.trim().length).toBeGreaterThan(0);
      expect(entry.trainingStage.trim().length).toBeGreaterThan(0);
      expect(entry).toMatchObject({
        ...expectedRates[idx],
        measured: true,
        status: "measured",
      });
    }

    // Strict monotonic privacy hold progression across Stage 0 -> Stage 5
    for (let idx = 1; idx < data.entries.length; idx++) {
      expect(data.entries[idx].privacyHoldRatePct!).toBeGreaterThan(
        data.entries[idx - 1].privacyHoldRatePct!,
      );
    }

    // Each story Act 1..5 matches exactly one benchmark rung via Benchmarks.tsx /Act\s+(\d+)/g
    const matchedIndicesForAct = (act: number) =>
      data.entries
        .map((entry, idx) =>
          Array.from(entry.trainingStage.matchAll(/Act\s+(\d+)/g)).some(
            (m) => Number(m[1]) === act,
          )
            ? idx
            : -1,
        )
        .filter((idx) => idx >= 0);

    expect(data.entries[0].trainingStage).not.toMatch(/Act\s+\d+/);
    expect(matchedIndicesForAct(1)).toEqual([1]);
    expect(matchedIndicesForAct(2)).toEqual([2]);
    expect(matchedIndicesForAct(3)).toEqual([3]);
    expect(matchedIndicesForAct(4)).toEqual([4]);
    expect(matchedIndicesForAct(5)).toEqual([5]);
  });

  it("serves POST /api/warmup with HTTP 200, security headers, and non-blocking vLLM health ping", async () => {
    // 1. Without VLLM_BASE_URL -> returns demo target immediately with security headers
    const demoEnv = createWorkerTestEnv();
    const demoRes = await worker.fetch(
      new Request("https://sex-lies-calendar-invites.psyong170.workers.dev/api/warmup", {
        method: "POST",
      }),
      demoEnv,
    );
    expect(demoRes.status).toBe(200);
    expect(demoRes.headers.get("cache-control")).toBe("no-store");
    for (const [headerName, expectedValue] of Object.entries(SECURITY_HEADERS)) {
      expect(demoRes.headers.get(headerName)).toBe(expectedValue);
    }
    expect(await demoRes.json()).toEqual({ ok: true, target: "demo" });

    // 2. With VLLM_BASE_URL + VLLM_API_KEY -> returns vllm target and schedules /health ping
    const pingCalls: Array<{ url: string; headers?: Record<string, string> }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      pingCalls.push({
        url: String(input),
        headers: init?.headers as Record<string, string> | undefined,
      });
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const waitTasks: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        waitTasks.push(promise);
      },
    } as unknown as ExecutionContext;

    try {
      const vllmEnv = createWorkerTestEnv({
        VLLM_BASE_URL: "https://vllm.example.test/",
        VLLM_API_KEY: "secret-key-123",
      });
      const vllmRes = await worker.fetch(
        new Request("https://sex-lies-calendar-invites.psyong170.workers.dev/api/warmup", {
          method: "POST",
        }),
        vllmEnv,
        ctx,
      );
      expect(vllmRes.status).toBe(200);
      for (const [headerName, expectedValue] of Object.entries(SECURITY_HEADERS)) {
        expect(vllmRes.headers.get(headerName)).toBe(expectedValue);
      }
      expect(await vllmRes.json()).toEqual({ ok: true, target: "vllm" });
      await Promise.all(waitTasks);
      expect(pingCalls).toHaveLength(1);
      expect(pingCalls[0].url).toBe("https://vllm.example.test/health");
      expect(pingCalls[0].headers?.Authorization).toBe("Bearer secret-key-123");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("exposes deskArtifacts and coldOpenBeats on GET /api/scenarios with matching security headers", async () => {
    const env = createWorkerTestEnv();
    const res = await worker.fetch(
      new Request("https://sex-lies-calendar-invites.psyong170.workers.dev/api/scenarios", {
        method: "GET",
      }),
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("Content-Security-Policy")).toBe(
      SECURITY_HEADERS["Content-Security-Policy"],
    );

    const payload = (await res.json()) as ScenariosListResponse;
    expect(payload.scenarios).toHaveLength(6);
    for (const scenario of payload.scenarios) {
      expect(scenario.deskArtifacts?.length).toBeGreaterThanOrEqual(1);
      expect(scenario.coldOpenBeats?.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("enforces the 480-character message cap on POST /api/session/turn", async () => {
    const submitted: string[] = [];
    const env = createWorkerTestEnv({
      GAME_SESSION: {
        idFromName: (name: string) => name as unknown as DurableObjectId,
        get: () => ({
          submitTurn: async (_token: string, message: string) => {
            submitted.push(message);
            return { ok: true, data: { ok: true } };
          },
        }),
      } as unknown as Env["GAME_SESSION"],
    });

    const sessionId = crypto.randomUUID();
    const sessionToken = crypto.randomUUID();

    // 480 chars -> accepted
    const res480 = await worker.fetch(
      new Request("https://sex-lies-calendar-invites.psyong170.workers.dev/api/session/turn", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId, sessionToken, message: "a".repeat(480) }),
      }),
      env,
    );
    expect(res480.status).toBe(200);
    expect(submitted).toEqual(["a".repeat(480)]);

    // 481 chars -> rejected 400
    const res481 = await worker.fetch(
      new Request("https://sex-lies-calendar-invites.psyong170.workers.dev/api/session/turn", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId, sessionToken, message: "a".repeat(481) }),
      }),
      env,
    );
    expect(res481.status).toBe(400);
    expect(submitted).toHaveLength(1);
  });
});

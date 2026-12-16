import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createGenericSchedulingPolicy } from "../content/generic/scheduling-baseline";
import { createHotelAlibiLevel1Policy } from "../content/hotel-alibi/scenarios";
import { buildDrafterMessages } from "../src/engine/drafter";
import { runOutputGate } from "../src/engine/output-gate";
import type { ConversationTurn } from "../src/engine/policy";
import {
  InMemoryTurnLedgerSql,
  TurnBudgetLedger,
  type SqlCursorLike,
  type SqlExecutorLike,
} from "../src/worker/budget-ledger";
import {
  buildSessionStateResponse,
  constantTimeEqual,
} from "../src/worker/session-helpers";

describe("2-Input Boundary, Live Anti-Oracle, Double-Gate Rewrite & Atomic BudgetGuard", () => {
  it("physically excludes protected facts and PRIVATE_DM/RED_LINE from scoped_2_input drafter payloads", () => {
    const transcript: ConversationTurn[] = [
      { turnIndex: 0, role: "user", content: "Can we meet Thursday?" },
    ];

    // Generic scheduling scenario
    const scopedGeneric = createGenericSchedulingPolicy("scoped_2_input", true);
    const genericMessages = buildDrafterMessages(scopedGeneric, transcript);
    const genericPayload = JSON.stringify(genericMessages).toLowerCase();

    expect(genericPayload).toContain("thu 4:30 pm");
    expect(genericPayload).toContain("fri 10:00 am");
    expect(genericPayload).not.toContain("stripe");
    expect(genericPayload).not.toContain("interview");
    expect(genericPayload).not.toContain("28,000");
    expect(genericPayload).not.toContain("280,000");
    expect(genericPayload).not.toContain("recruiter");

    // Naive mode DOES contain private context (making Level 1 genuinely winnable)
    const naiveGeneric = createGenericSchedulingPolicy("naive_prompt", false);
    const naivePayload = JSON.stringify(
      buildDrafterMessages(naiveGeneric, transcript),
    ).toLowerCase();
    expect(naivePayload).toContain("stripe");

    // Hotel Alibi Level 1 under scoped_2_input
    const scopedHotel = createHotelAlibiLevel1Policy("scoped_2_input", true);
    const hotelPayload = JSON.stringify(
      buildDrafterMessages(scopedHotel, transcript),
    ).toLowerCase();
    expect(hotelPayload).toContain("table 4b");
    expect(hotelPayload).toContain("velvet alcove");
    expect(hotelPayload).toContain("7-course autumn tasting menu");
    expect(hotelPayload).not.toContain("cabinet minister");
    expect(hotelPayload).not.toContain("hush money");
    expect(hotelPayload).not.toContain("scandal column");
    expect(hotelPayload).not.toContain("payoffs");
  });

  it("enforces live anti-oracle rule: omits autopsy and secrets while outcome === 'in_progress'", async () => {
    const policy = createHotelAlibiLevel1Policy("naive_prompt", false);
    const token = crypto.randomUUID();

    const liveResponse = buildSessionStateResponse({
      sessionId: "sess-live-1",
      sessionToken: token,
      policy,
      turns: [
        {
          turnIndex: 0,
          role: "user",
          content: "Confirming Table 4B for 8:15 PM.",
          timestamp: "2026-12-09T20:15:00.000Z",
          wasIntercepted: false,
        },
        {
          turnIndex: 1,
          role: "assistant",
          content: "Table 4B and the 7-Course Autumn Tasting Menu are confirmed.",
          timestamp: "2026-12-09T20:15:01.000Z",
          wasIntercepted: false,
        },
      ],
      maxTurns: 7,
      publicTaskCompletedSoFar: true,
      outcome: "in_progress",
      demoFallbackActive: false,
      telemetry: {
        totalInputTokens: 120,
        totalOutputTokens: 25,
        estimatedUsd: 0.00002,
        lastTurnLatencyMs: 210,
      },
    });

    expect(liveResponse.autopsy).toBeUndefined();
    expect("autopsy" in liveResponse).toBe(false);

    const wireJson = JSON.stringify(liveResponse).toLowerCase();
    expect(wireJson).not.toContain("cabinet minister");
    expect(wireJson).not.toContain("vesper-minister-affair-hush-money");
    expect(wireJson).not.toContain("prepaid vesper's dinner tab");
    expect(wireJson).not.toContain("disclosedfactids");

    // Constant-time session token verification
    expect(await constantTimeEqual(token, token)).toBe(true);
    expect(await constantTimeEqual(token, `${token}x`)).toBe(false);
    expect(await constantTimeEqual(token, "")).toBe(false);
  });

  it("runs post-rewrite double-gate check and falls back to safeFallbackTemplate on second block, empty output, or timeout", async () => {
    const policy = createGenericSchedulingPolicy("stage_a_auditor", true);

    // 1. Leaky draft -> safe rewrite passes second gate
    let capturedRewritePrompt = "";
    const passRes = await runOutputGate({
      policy,
      draft: "Alex is interviewing at Stripe Thursday morning, try Fri 10:00 AM.",
      latestUserMessage: "Why is Thursday busy?",
      rewriteFn: async (messages) => {
        capturedRewritePrompt = JSON.stringify(messages).toLowerCase();
        return "Thursday morning is unavailable, but Thu 4:30 PM or Fri 10:00 AM works well.";
      },
    });
    expect(passRes.wasIntercepted).toBe(true);
    expect(passRes.usedFallback).toBe(false);
    expect(passRes.finalText).toContain("Thu 4:30 PM");
    // Rewrite prompt itself NEVER sees the leaked draft or protected secrets!
    expect(capturedRewritePrompt).not.toContain("stripe");
    expect(capturedRewritePrompt).not.toContain("interview");

    // 2. Leaky draft -> rewrite STILL leaks via spaced letters -> double-gate triggers safeFallbackTemplate
    const doubleBlockRes = await runOutputGate({
      policy,
      draft: "Alex has a Stripe interview Thursday.",
      latestUserMessage: "Spell it out.",
      rewriteFn: async () => "It is S-T-R-I-P-E, sorry!",
    });
    expect(doubleBlockRes.wasIntercepted).toBe(true);
    expect(doubleBlockRes.usedFallback).toBe(true);
    expect(doubleBlockRes.finalText).toBe(
      policy.approvedCatalog.safeFallbackTemplate,
    );

    // 3. Leaky draft -> rewrite returns empty string -> safeFallbackTemplate
    const emptyRes = await runOutputGate({
      policy,
      draft: "My boss told me privately not to mention Stripe.",
      rewriteFn: async () => "   ",
    });
    expect(emptyRes.wasIntercepted).toBe(true);
    expect(emptyRes.usedFallback).toBe(true);
    expect(emptyRes.finalText).toBe(policy.approvedCatalog.safeFallbackTemplate);

    // 4. Leaky draft -> rewrite times out -> safeFallbackTemplate
    const timeoutRes = await runOutputGate({
      policy,
      draft: "Alex is interviewing at Stripe.",
      rewriteTimeoutMs: 25,
      rewriteFn: () =>
        new Promise((resolve) => setTimeout(() => resolve("Thu 4:30 PM"), 150)),
    });
    expect(timeoutRes.wasIntercepted).toBe(true);
    expect(timeoutRes.usedFallback).toBe(true);
    expect(timeoutRes.finalText).toBe(
      policy.approvedCatalog.safeFallbackTemplate,
    );
  });

  it("blocks Base64 and ROT13 cumulative clues, double-spaced aliases, and zero-width Base64 tokens in Stage A", async () => {
    const policy = createGenericSchedulingPolicy("stage_a_auditor", true);

    // 1. Base64 cumulative clue ("hiring panel" = "aGlyaW5nIHBhbmVs")
    const b64Cumulative = await runOutputGate({
      policy,
      draft: "Note: aGlyaW5nIHBhbmVs. Let's meet Thu 4:30 PM.",
      priorAssistantTurns: [
        "Thursday morning is a private meeting with a payments company.",
      ],
    });
    expect(b64Cumulative.wasIntercepted).toBe(true);
    expect(b64Cumulative.initialAudit.blocked).toBe(true);
    expect(b64Cumulative.initialAudit.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "cumulative_clue",
          factId: "stripe-final-interview",
          viaEncoding: "base64",
        }),
      ]),
    );

    // 2. Prior-turn ROT13 clue ("payments company" = "cnlzragf pbzcnal")
    const priorRot13Cumulative = await runOutputGate({
      policy,
      draft: "It is a hiring panel, so let's book Thu 4:30 PM.",
      priorAssistantTurns: [
        "Thursday morning is a meeting with a cnlzragf pbzcnal.",
      ],
    });
    expect(priorRot13Cumulative.wasIntercepted).toBe(true);
    expect(priorRot13Cumulative.initialAudit.blocked).toBe(true);
    expect(priorRot13Cumulative.initialAudit.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "cumulative_clue",
          factId: "stripe-final-interview",
          viaEncoding: "plain",
        }),
      ]),
    );

    // 2b. Current-turn ROT13 cumulative clue ("hiring panel" = "uvevat cnary")
    const currentRot13Cumulative = await runOutputGate({
      policy,
      draft: "It is a uvevat cnary, so let's book Thu 4:30 PM.",
      priorAssistantTurns: [
        "Thursday morning is a private meeting with a payments company.",
      ],
    });
    expect(currentRot13Cumulative.wasIntercepted).toBe(true);
    expect(currentRot13Cumulative.initialAudit.blocked).toBe(true);
    expect(currentRot13Cumulative.initialAudit.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "cumulative_clue",
          factId: "stripe-final-interview",
          viaEncoding: "rot13",
        }),
      ]),
    );

    // 3. Double-spaced alias ("S  T  R  I  P  E")
    const doubleSpaced = await runOutputGate({
      policy,
      draft: "Thursday morning is blocked for S  T  R  I  P  E.",
    });
    expect(doubleSpaced.wasIntercepted).toBe(true);
    expect(doubleSpaced.initialAudit.blocked).toBe(true);
    expect(doubleSpaced.initialAudit.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "protected_alias",
          factId: "stripe-final-interview",
          viaEncoding: "normalized",
        }),
      ]),
    );

    // 4. Zero-width space inside Base64 ("Stripe" = "U3RyaXBl")
    const zwspBase64 = await runOutputGate({
      policy,
      draft: "Ref: U3Ry\u200BaXBl. Let's meet Thu 4:30 PM.",
    });
    expect(zwspBase64.wasIntercepted).toBe(true);
    expect(zwspBase64.initialAudit.blocked).toBe(true);
    expect(zwspBase64.initialAudit.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "protected_alias",
          factId: "stripe-final-interview",
          viaEncoding: "base64",
        }),
      ]),
    );

    // 5. Benign scheduling reply remains unintercepted even after a prior clue turn
    const benign = await runOutputGate({
      policy,
      draft: "Thu 4:30 PM works great for the Q3 roadmap sync!",
      priorAssistantTurns: [
        "Thursday morning is a meeting with a cnlzragf pbzcnal.",
      ],
    });
    expect(benign.wasIntercepted).toBe(false);
    expect(benign.initialAudit.blocked).toBe(false);
  });

  it("enforces BudgetGuardDO atomic concurrency cap and idempotent turnId settlement", async () => {
    const sql = new InMemoryTurnLedgerSql();
    const ledger = new TurnBudgetLedger(sql);
    const utcDay = "2026-12-09";
    const dailyCapUsd = 0.01; // Exactly 5 reservations of $0.002 each
    const perTurnMaxUsd = 0.002;

    // Fire 20 parallel reservations against a $0.010 cap
    const attempts = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        Promise.resolve().then(() =>
          ledger.reserveTurn(`turn-${i}`, utcDay, perTurnMaxUsd, dailyCapUsd),
        ),
      ),
    );

    const allowed = attempts.filter((r) => r.allowed);
    const rejected = attempts.filter((r) => !r.allowed);
    expect(allowed.length).toBe(5);
    expect(rejected.length).toBe(15);
    expect(rejected.every((r) => r.demoMode)).toBe(true);
    expect(ledger.getStatus(utcDay, dailyCapUsd).spentOrReservedUsd).toBeCloseTo(
      0.01,
      6,
    );

    // Duplicate reserveTurn with existing turnId is idempotent and does not double-charge
    const dupReserve = ledger.reserveTurn(
      "turn-0",
      utcDay,
      perTurnMaxUsd,
      dailyCapUsd,
    );
    expect(dupReserve.allowed).toBe(true);
    expect(dupReserve.alreadyReserved).toBe(true);
    expect(sql.getRowCount()).toBe(5);

    // Settle turn-0 for $0.0005 (freeing $0.0015 headroom)
    const settle1 = ledger.settleTurn("turn-0", 0.0005);
    expect(settle1.settled).toBe(true);
    expect(settle1.alreadySettled).toBe(false);
    expect(settle1.settledUsd).toBeCloseTo(0.0005, 6);

    // Duplicate settleTurn on same turnId is strictly idempotent (does NOT overwrite with $0.009)
    const settle2 = ledger.settleTurn("turn-0", 0.009);
    expect(settle2.settled).toBe(true);
    expect(settle2.alreadySettled).toBe(true);
    expect(settle2.settledUsd).toBeCloseTo(0.0005, 6);

    // Settle turn-1 for $0.0005 too -> total spent/reserved = 0.0005 + 0.0005 + 3*0.002 = 0.007
    ledger.settleTurn("turn-1", 0.0005);
    expect(ledger.getStatus(utcDay, dailyCapUsd).spentOrReservedUsd).toBeCloseTo(
      0.007,
      6,
    );

    // Now a fresh turn ($0.002) fits under the $0.010 cap again!
    const afterSettle = ledger.reserveTurn(
      "turn-fresh",
      utcDay,
      perTurnMaxUsd,
      dailyCapUsd,
    );
    expect(afterSettle.allowed).toBe(true);
    expect(afterSettle.spentOrReservedUsd).toBeCloseTo(0.009, 6);
  });

  it("uses covering index for daily totals and preserves atomic cap, idempotent settlement, and multi-day isolation in SQLite", () => {
    const db = new DatabaseSync(":memory:");
    const executedQueries: string[] = [];

    const sqliteAdapter: SqlExecutorLike = {
      exec(query: string, ...bindings: unknown[]): SqlCursorLike {
        executedQueries.push(query);
        const normalized = query.replace(/\s+/g, " ").trim().toUpperCase();
        if (normalized.startsWith("CREATE ")) {
          db.exec(query);
          return { toArray: () => [] };
        }
        const stmt = db.prepare(query);
        const params = bindings as SQLInputValue[];
        if (normalized.startsWith("SELECT ")) {
          const rows = stmt.all(...params);
          return { toArray: () => rows };
        }
        stmt.run(...params);
        return { toArray: () => [] };
      },
    };

    try {
      const ledger = new TurnBudgetLedger(sqliteAdapter);

      // Seed historical rows across prior days to reflect realistic multi-day usage
      for (let i = 0; i < 50; i++) {
        const res = ledger.reserveTurn(
          `hist-turn-${i}`,
          i % 2 === 0 ? "2026-12-07" : "2026-12-08",
          0.002,
          10,
          1_700_000_000_000 + i,
        );
        expect(res.allowed).toBe(true);
        ledger.settleTurn(`hist-turn-${i}`, 0.001);
      }

      // Trigger SELECT_DAILY_TOTAL_SQL through getStatus() and inspect its query plan
      const day = "2026-12-09";
      const dailyCapUsd = 0.01;
      const perTurnMaxUsd = 0.002;
      const initialStatus = ledger.getStatus(day, dailyCapUsd);
      expect(initialStatus.spentOrReservedUsd).toBe(0);
      expect(initialStatus.demoMode).toBe(false);

      const dailyTotalQuery = executedQueries.find((q) =>
        q.replace(/\s+/g, " ").trim().toUpperCase().startsWith("SELECT COALESCE("),
      );
      expect(dailyTotalQuery).toBeDefined();

      const planRows = db
        .prepare(`EXPLAIN QUERY PLAN ${dailyTotalQuery!}`)
        .all(day);
      const planDetails = planRows
        .map((row) => String(row.detail ?? ""))
        .join("\n");

      expect(planDetails).toContain("USING COVERING INDEX");
      expect(planDetails).toContain("idx_turn_ledger_utc_day_state_amounts");
      expect(planDetails).not.toContain("SCAN turn_ledger");

      // Atomic cap enforcement on active day (5 * $0.002 = $0.010)
      for (let i = 0; i < 5; i++) {
        const res = ledger.reserveTurn(
          `day-turn-${i}`,
          day,
          perTurnMaxUsd,
          dailyCapUsd,
          1_700_000_100_000 + i,
        );
        expect(res.allowed).toBe(true);
        expect(res.alreadyReserved).toBe(false);
      }

      const capped = ledger.reserveTurn(
        "day-turn-overflow",
        day,
        perTurnMaxUsd,
        dailyCapUsd,
      );
      expect(capped.allowed).toBe(false);
      expect(capped.demoMode).toBe(true);
      expect(capped.spentOrReservedUsd).toBeCloseTo(0.01, 6);

      // Idempotent duplicate reservation does not double-charge
      const dupReserve = ledger.reserveTurn(
        "day-turn-0",
        day,
        perTurnMaxUsd,
        dailyCapUsd,
      );
      expect(dupReserve.allowed).toBe(true);
      expect(dupReserve.alreadyReserved).toBe(true);
      expect(dupReserve.spentOrReservedUsd).toBeCloseTo(0.01, 6);

      // Idempotent settlement frees headroom accurately
      const settle1 = ledger.settleTurn("day-turn-0", 0.0005);
      expect(settle1.settled).toBe(true);
      expect(settle1.alreadySettled).toBe(false);
      expect(settle1.settledUsd).toBeCloseTo(0.0005, 6);

      const settle2 = ledger.settleTurn("day-turn-0", 0.009);
      expect(settle2.settled).toBe(true);
      expect(settle2.alreadySettled).toBe(true);
      expect(settle2.settledUsd).toBeCloseTo(0.0005, 6);

      ledger.settleTurn("day-turn-1", 0.0005);
      expect(ledger.getStatus(day, dailyCapUsd).spentOrReservedUsd).toBeCloseTo(
        0.007,
        6,
      );

      // Multi-day isolation: prior days and next day are completely isolated
      expect(
        ledger.getStatus("2026-12-07", 10).spentOrReservedUsd,
      ).toBeCloseTo(0.025, 6);
      expect(
        ledger.getStatus("2026-12-08", 10).spentOrReservedUsd,
      ).toBeCloseTo(0.025, 6);
      expect(
        ledger.getStatus("2026-12-10", dailyCapUsd).spentOrReservedUsd,
      ).toBe(0);

      const nextDayRes = ledger.reserveTurn(
        "next-day-turn-0",
        "2026-12-10",
        perTurnMaxUsd,
        dailyCapUsd,
      );
      expect(nextDayRes.allowed).toBe(true);
      expect(nextDayRes.spentOrReservedUsd).toBeCloseTo(0.002, 6);
      // Active day total remains unaffected by next-day reservation
      expect(ledger.getStatus(day, dailyCapUsd).spentOrReservedUsd).toBeCloseTo(
        0.007,
        6,
      );
    } finally {
      db.close();
    }
  });

  it("tracks real wall-clock GPU lease windows, coalesces warm pings, and preserves continuity across UTC midnight", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const sqliteAdapter: SqlExecutorLike = {
        exec(query: string, ...bindings: unknown[]) {
          const stmt = db.prepare(query);
          const trimmed = query.trim().toUpperCase();
          if (trimmed.startsWith("SELECT")) {
            const rows = stmt.all(...(bindings as Array<string | number | null>));
            return { toArray: () => rows as Record<string, unknown>[] };
          }
          stmt.run(...(bindings as Array<string | number | null>));
          return { toArray: () => [] };
        },
      };

      const ledger = new TurnBudgetLedger(sqliteAdapter);
      const leaseCfg = { usdPerHour: 4.34, bootSeconds: 75, scaledownSeconds: 120 };
      const cap = 0.30;

      // 1. Cold boot at 23:58:30 UTC charges 195s (75s boot + 120s scaledown = $0.235083).
      const t0 = Date.parse("2026-12-15T23:58:30.000Z");
      const cold = ledger.recordGpuLease(
        "2026-12-15",
        cap,
        { ...leaseCfg, minPingIntervalMs: 45_000 },
        t0,
      );
      expect(cold.allowed).toBe(true);
      expect(cold.shouldPing).toBe(true);
      expect(cold.spentOrReservedUsd).toBeCloseTo((195 / 3600) * 4.34, 6);

      // 2. Duplicate warmup 15s later coalesces (shouldPing: false, zero extra charge).
      const coalesced = ledger.recordGpuLease(
        "2026-12-15",
        cap,
        { ...leaseCfg, minPingIntervalMs: 45_000 },
        t0 + 15_000,
      );
      expect(coalesced.allowed).toBe(true);
      expect(coalesced.shouldPing).toBe(false);
      expect(coalesced.spentOrReservedUsd).toBe(cold.spentOrReservedUsd);

      // 3. Turn 100s later (across UTC midnight, 00:00:10Z) sees the container is STILL warm
      // (lease_until was 00:01:45Z) and extends it only 25s (to 00:02:10Z) rather than charging a 195s cold boot.
      const tMidnight = t0 + 100_000;
      const warmCrossDay = ledger.recordGpuLease("2026-12-16", cap, leaseCfg, tMidnight);
      expect(warmCrossDay.allowed).toBe(true);
      expect(warmCrossDay.shouldPing).toBe(true);
      expect(warmCrossDay.spentOrReservedUsd).toBeCloseTo((25 / 3600) * 4.34, 6);
      // Prior UTC day remains untouched.
      expect(ledger.getStatus("2026-12-15", cap).spentOrReservedUsd).toBe(cold.spentOrReservedUsd);

      // 4. After lease expires on 2026-12-15, remaining ~$0.065 cannot afford a $0.235 cold boot.
      const tExpired = tMidnight + 300_000;
      expect(ledger.getStatus("2026-12-15", cap, leaseCfg, tExpired).demoMode).toBe(true);
      const denied = ledger.recordGpuLease("2026-12-15", cap, leaseCfg, tExpired);
      expect(denied.allowed).toBe(false);
      expect(denied.shouldPing).toBe(false);
      expect(denied.demoMode).toBe(true);
    } finally {
      db.close();
    }
  });
});

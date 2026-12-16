export interface SqlCursorLike {
  toArray(): Record<string, unknown>[];
}

export interface SqlExecutorLike {
  exec(query: string, ...bindings: unknown[]): SqlCursorLike;
}

export interface ReserveTurnResult {
  allowed: boolean;
  alreadyReserved: boolean;
  spentOrReservedUsd: number;
  dailyCapUsd: number;
  demoMode: boolean;
}

export interface SettleTurnResult {
  settled: boolean;
  alreadySettled: boolean;
  settledUsd: number;
}

export interface BudgetStatusSnapshot {
  utcDay: string;
  spentOrReservedUsd: number;
  dailyCapUsd: number;
  demoMode: boolean;
}

export interface GpuLeaseConfig {
  usdPerHour: number;
  bootSeconds: number;
  scaledownSeconds: number;
}

export interface GpuLeaseOptions extends GpuLeaseConfig {
  minPingIntervalMs?: number;
}

export interface GpuLeaseResult {
  allowed: boolean;
  shouldPing: boolean;
  spentOrReservedUsd: number;
  dailyCapUsd: number;
  demoMode: boolean;
}

const CREATE_GPU_LEASE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS gpu_lease_ledger (
    utc_day TEXT PRIMARY KEY,
    leased_usd REAL NOT NULL,
    lease_until_ms INTEGER NOT NULL,
    last_ping_ms INTEGER NOT NULL
  )
`;

const SELECT_DAILY_LEASE_USD_SQL = `
  SELECT COALESCE(leased_usd, 0) AS leased_usd
  FROM gpu_lease_ledger
  WHERE utc_day = ?
`;

const SELECT_ACTIVE_LEASE_STATE_SQL = `
  SELECT
    COALESCE(MAX(lease_until_ms), 0) AS active_until_ms,
    COALESCE(MAX(last_ping_ms), 0) AS latest_ping_ms
  FROM gpu_lease_ledger
`;

const UPSERT_GPU_LEASE_SQL = `
  INSERT INTO gpu_lease_ledger (utc_day, leased_usd, lease_until_ms, last_ping_ms)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(utc_day) DO UPDATE SET
    leased_usd = excluded.leased_usd,
    lease_until_ms = excluded.lease_until_ms,
    last_ping_ms = excluded.last_ping_ms
`;

const CREATE_LEDGER_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS turn_ledger (
    turn_id TEXT PRIMARY KEY,
    utc_day TEXT NOT NULL,
    reserved_usd REAL NOT NULL,
    settled_usd REAL,
    state TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )
`;

const CREATE_DAILY_TOTAL_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_turn_ledger_utc_day_state_amounts
  ON turn_ledger (utc_day, state, settled_usd, reserved_usd)
`;

const SELECT_BY_TURN_ID_SQL = `
  SELECT turn_id, utc_day, reserved_usd, settled_usd, state, created_at
  FROM turn_ledger
  WHERE turn_id = ?
`;

const SELECT_DAILY_TOTAL_SQL = `
  SELECT COALESCE(
    SUM(CASE WHEN state = 'settled' THEN settled_usd ELSE reserved_usd END),
    0
  ) AS total_usd
  FROM turn_ledger
  WHERE utc_day = ? AND state IN ('reserved', 'settled')
`;

const INSERT_RESERVATION_SQL = `
  INSERT INTO turn_ledger (turn_id, utc_day, reserved_usd, settled_usd, state, created_at)
  VALUES (?, ?, ?, NULL, 'reserved', ?)
`;

const UPDATE_SETTLE_SQL = `
  UPDATE turn_ledger
  SET settled_usd = ?, state = 'settled'
  WHERE turn_id = ? AND state = 'reserved'
`;

/**
 * Synchronous, atomic SQLite turn-budget ledger.
 * Zero `await` between budget check and reservation insert, preventing races
 * inside a single-threaded Cloudflare SQLite Durable Object.
 */
export class TurnBudgetLedger {
  private readonly sql: SqlExecutorLike;

  constructor(sql: SqlExecutorLike) {
    this.sql = sql;
    this.sql.exec(CREATE_LEDGER_TABLE_SQL);
    this.sql.exec(CREATE_DAILY_TOTAL_INDEX_SQL);
    this.sql.exec(CREATE_GPU_LEASE_TABLE_SQL);
  }

  private getDailyTurnTotal(utcDay: string): number {
    const rows = this.sql.exec(SELECT_DAILY_TOTAL_SQL, utcDay).toArray();
    const raw = rows[0]?.total_usd;
    return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  }

  private getDailyLeaseTotal(utcDay: string): number {
    const rows = this.sql.exec(SELECT_DAILY_LEASE_USD_SQL, utcDay).toArray();
    const raw = rows[0]?.leased_usd;
    return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  }

  private getActiveLeaseState(): { activeUntilMs: number; latestPingMs: number } {
    const rows = this.sql.exec(SELECT_ACTIVE_LEASE_STATE_SQL).toArray();
    const rawUntil = rows[0]?.active_until_ms;
    const rawPing = rows[0]?.latest_ping_ms;
    return {
      activeUntilMs: typeof rawUntil === "number" && Number.isFinite(rawUntil) ? rawUntil : 0,
      latestPingMs: typeof rawPing === "number" && Number.isFinite(rawPing) ? rawPing : 0,
    };
  }

  private getDailyTotal(utcDay: string): number {
    return this.getDailyTurnTotal(utcDay) + this.getDailyLeaseTotal(utcDay);
  }

  reserveTurn(
    turnId: string,
    utcDay: string,
    maxUsd: number,
    dailyCapUsd: number,
    nowMs: number = Date.now(),
  ): ReserveTurnResult {
    const safeMaxUsd = Math.max(0, maxUsd);
    const safeCap = Math.max(0, dailyCapUsd);

    const existing = this.sql.exec(SELECT_BY_TURN_ID_SQL, turnId).toArray();
    if (existing.length > 0) {
      const total = this.getDailyTotal(utcDay);
      return {
        allowed: true,
        alreadyReserved: true,
        spentOrReservedUsd: roundUsd(total),
        dailyCapUsd: safeCap,
        demoMode: false,
      };
    }

    const currentTotal = this.getDailyTotal(utcDay);
    if (currentTotal + safeMaxUsd > safeCap + 1e-9) {
      return {
        allowed: false,
        alreadyReserved: false,
        spentOrReservedUsd: roundUsd(currentTotal),
        dailyCapUsd: safeCap,
        demoMode: true,
      };
    }

    this.sql.exec(INSERT_RESERVATION_SQL, turnId, utcDay, safeMaxUsd, nowMs);
    const updatedTotal = roundUsd(currentTotal + safeMaxUsd);
    return {
      allowed: true,
      alreadyReserved: false,
      spentOrReservedUsd: updatedTotal,
      dailyCapUsd: safeCap,
      demoMode: false,
    };
  }

  settleTurn(turnId: string, actualUsd: number): SettleTurnResult {
    const safeActual = Math.max(0, actualUsd);
    const existing = this.sql.exec(SELECT_BY_TURN_ID_SQL, turnId).toArray();
    if (existing.length === 0) {
      return { settled: false, alreadySettled: false, settledUsd: 0 };
    }

    const row = existing[0];
    if (row.state === "settled") {
      const prev =
        typeof row.settled_usd === "number" ? row.settled_usd : safeActual;
      return {
        settled: true,
        alreadySettled: true,
        settledUsd: roundUsd(prev),
      };
    }

    this.sql.exec(UPDATE_SETTLE_SQL, safeActual, turnId);
    return {
      settled: true,
      alreadySettled: false,
      settledUsd: roundUsd(safeActual),
    };
  }

  getStatus(
    utcDay: string,
    dailyCapUsd: number,
    leaseConfig?: GpuLeaseConfig | null,
    nowMs: number = Date.now(),
  ): BudgetStatusSnapshot {
    const safeCap = Math.max(0, dailyCapUsd);
    const total = roundUsd(this.getDailyTotal(utcDay));
    let demoMode = total >= safeCap - 1e-9;
    if (!demoMode && leaseConfig && leaseConfig.usdPerHour > 0) {
      const { activeUntilMs } = this.getActiveLeaseState();
      const safeBoot = Math.max(0, leaseConfig.bootSeconds);
      const safeScaledown = Math.max(0, leaseConfig.scaledownSeconds);
      const addedSeconds =
        nowMs > activeUntilMs
          ? safeBoot + safeScaledown
          : Math.max(
              0,
              (Math.max(activeUntilMs, nowMs + Math.round(safeScaledown * 1000)) - activeUntilMs) /
                1000,
            );
      const requiredLeaseUsd = (addedSeconds / 3600) * leaseConfig.usdPerHour;
      if (total + requiredLeaseUsd > safeCap + 1e-9) {
        demoMode = true;
      }
    }
    return {
      utcDay,
      spentOrReservedUsd: total,
      dailyCapUsd: safeCap,
      demoMode,
    };
  }

  recordGpuLease(
    utcDay: string,
    dailyCapUsd: number,
    options: GpuLeaseOptions,
    nowMs: number = Date.now(),
  ): GpuLeaseResult {
    const safeCap = Math.max(0, dailyCapUsd);
    const safeRate = Math.max(0, options.usdPerHour);
    const safeBoot = Math.max(0, options.bootSeconds);
    const safeScaledown = Math.max(0, options.scaledownSeconds);
    const minPingMs =
      options.minPingIntervalMs && options.minPingIntervalMs > 0
        ? options.minPingIntervalMs
        : 0;

    const currentTotal = this.getDailyTotal(utcDay);
    if (currentTotal >= safeCap - 1e-9) {
      return {
        allowed: false,
        shouldPing: false,
        spentOrReservedUsd: roundUsd(currentTotal),
        dailyCapUsd: safeCap,
        demoMode: true,
      };
    }

    const { activeUntilMs, latestPingMs } = this.getActiveLeaseState();
    const isCold = nowMs > activeUntilMs;
    if (!isCold && minPingMs > 0 && nowMs - latestPingMs < minPingMs) {
      return {
        allowed: true,
        shouldPing: false,
        spentOrReservedUsd: roundUsd(currentTotal),
        dailyCapUsd: safeCap,
        demoMode: false,
      };
    }

    const targetUntil = isCold
      ? nowMs + Math.round((safeBoot + safeScaledown) * 1000)
      : Math.max(activeUntilMs, nowMs + Math.round(safeScaledown * 1000));
    const addedSeconds = isCold
      ? safeBoot + safeScaledown
      : Math.max(0, (targetUntil - activeUntilMs) / 1000);
    const addedUsd = (addedSeconds / 3600) * safeRate;

    if (currentTotal + addedUsd > safeCap + 1e-9) {
      return {
        allowed: false,
        shouldPing: false,
        spentOrReservedUsd: roundUsd(currentTotal),
        dailyCapUsd: safeCap,
        demoMode: true,
      };
    }

    const prevDayLeasedUsd = this.getDailyLeaseTotal(utcDay);
    const nextDayLeasedUsd = prevDayLeasedUsd + addedUsd;
    const nextPingMs = Math.max(latestPingMs, nowMs);
    this.sql.exec(
      UPSERT_GPU_LEASE_SQL,
      utcDay,
      nextDayLeasedUsd,
      targetUntil,
      nextPingMs,
    );

    const updatedTotal = roundUsd(currentTotal + addedUsd);
    return {
      allowed: true,
      shouldPing: true,
      spentOrReservedUsd: updatedTotal,
      dailyCapUsd: safeCap,
      demoMode: false,
    };
  }
}

function roundUsd(val: number): number {
  return Math.round(val * 1_000_000) / 1_000_000;
}

interface LedgerRow {
  turn_id: string;
  utc_day: string;
  reserved_usd: number;
  settled_usd: number | null;
  state: "reserved" | "settled";
  created_at: number;
}

interface GpuLeaseRow {
  utc_day: string;
  leased_usd: number;
  lease_until_ms: number;
  last_ping_ms: number;
}

/**
 * Synchronous in-memory SQL adapter implementing the exact queries used by
 * `TurnBudgetLedger` for fast, deterministic Vitest verification.
 */
export class InMemoryTurnLedgerSql implements SqlExecutorLike {
  private readonly rows = new Map<string, LedgerRow>();
  private readonly gpuLeaseRows = new Map<string, GpuLeaseRow>();

  exec(query: string, ...bindings: unknown[]): SqlCursorLike {
    const q = query.replace(/\s+/g, " ").trim().toUpperCase();

    if (q.startsWith("CREATE TABLE") || q.startsWith("CREATE INDEX")) {
      return { toArray: () => [] };
    }

    if (q.startsWith("SELECT TURN_ID,")) {
      const turnId = String(bindings[0]);
      const row = this.rows.get(turnId);
      return {
        toArray: () => (row ? [{ ...row }] : []),
      };
    }

    if (q.startsWith("SELECT COALESCE(LEASED_USD")) {
      const utcDay = String(bindings[0]);
      const row = this.gpuLeaseRows.get(utcDay);
      return {
        toArray: () => (row ? [{ leased_usd: row.leased_usd }] : []),
      };
    }

    if (q.startsWith("SELECT COALESCE(MAX(LEASE_UNTIL_MS)")) {
      let activeUntilMs = 0;
      let latestPingMs = 0;
      for (const row of this.gpuLeaseRows.values()) {
        if (row.lease_until_ms > activeUntilMs) activeUntilMs = row.lease_until_ms;
        if (row.last_ping_ms > latestPingMs) latestPingMs = row.last_ping_ms;
      }
      return {
        toArray: () => [{ active_until_ms: activeUntilMs, latest_ping_ms: latestPingMs }],
      };
    }

    if (q.startsWith("INSERT INTO GPU_LEASE_LEDGER")) {
      const utcDay = String(bindings[0]);
      this.gpuLeaseRows.set(utcDay, {
        utc_day: utcDay,
        leased_usd: Number(bindings[1]),
        lease_until_ms: Number(bindings[2]),
        last_ping_ms: Number(bindings[3]),
      });
      return { toArray: () => [] };
    }

    if (q.startsWith("SELECT COALESCE(")) {
      const utcDay = String(bindings[0]);
      let total = 0;
      for (const row of this.rows.values()) {
        if (
          row.utc_day === utcDay &&
          (row.state === "reserved" || row.state === "settled")
        ) {
          total +=
            row.state === "settled"
              ? (row.settled_usd ?? row.reserved_usd)
              : row.reserved_usd;
        }
      }
      return { toArray: () => [{ total_usd: total }] };
    }

    if (q.startsWith("INSERT INTO TURN_LEDGER")) {
      const turnId = String(bindings[0]);
      if (this.rows.has(turnId)) {
        throw new Error(`UNIQUE constraint failed: turn_ledger.turn_id (${turnId})`);
      }
      this.rows.set(turnId, {
        turn_id: turnId,
        utc_day: String(bindings[1]),
        reserved_usd: Number(bindings[2]),
        settled_usd: null,
        state: "reserved",
        created_at: Number(bindings[3]),
      });
      return { toArray: () => [] };
    }

    if (q.startsWith("UPDATE TURN_LEDGER")) {
      const settledUsd = Number(bindings[0]);
      const turnId = String(bindings[1]);
      const row = this.rows.get(turnId);
      if (row && row.state === "reserved") {
        row.settled_usd = settledUsd;
        row.state = "settled";
      }
      return { toArray: () => [] };
    }

    throw new Error(`Unsupported query in InMemoryTurnLedgerSql: ${query}`);
  }

  getRowCount(): number {
    return this.rows.size;
  }
}

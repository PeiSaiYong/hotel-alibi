import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import {
  TurnBudgetLedger,
  type BudgetStatusSnapshot,
  type GpuLeaseConfig,
  type GpuLeaseOptions,
  type GpuLeaseResult,
  type ReserveTurnResult,
  type SettleTurnResult,
} from "./budget-ledger";

export class BudgetGuardDO extends DurableObject<Env> {
  private readonly ledger: TurnBudgetLedger;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ledger = new TurnBudgetLedger(ctx.storage.sql);
  }

  /**
   * Synchronous atomic reservation — zero `await` between check and write.
   */
  reserveTurn(
    turnId: string,
    utcDay: string,
    maxUsd: number,
    dailyCapUsd: number,
  ): ReserveTurnResult {
    return this.ledger.reserveTurn(turnId, utcDay, maxUsd, dailyCapUsd);
  }

  /**
   * Idempotent settlement — duplicate `turnId` calls do not overwrite or double-count.
   */
  settleTurn(turnId: string, actualUsd: number): SettleTurnResult {
    return this.ledger.settleTurn(turnId, actualUsd);
  }

  getStatus(
    utcDay: string,
    dailyCapUsd: number,
    leaseConfig?: GpuLeaseConfig | null,
  ): BudgetStatusSnapshot {
    return this.ledger.getStatus(utcDay, dailyCapUsd, leaseConfig);
  }

  recordGpuLease(
    utcDay: string,
    dailyCapUsd: number,
    options: GpuLeaseOptions,
  ): GpuLeaseResult {
    return this.ledger.recordGpuLease(utcDay, dailyCapUsd, options);
  }
}

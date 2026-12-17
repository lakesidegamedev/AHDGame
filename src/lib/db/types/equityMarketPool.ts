import type { CurrencyCode } from "@/lib/constants/currencyCodes";

export const EQUITY_MARKET_POOLS_COLLECTION = "equityMarketPools";

/**
 * Auditable cash-flow counters for the cash side of the equity public float.
 * `In` raises pool cash and `Out` lowers it.
 */
export type EquityMarketPoolFlowKind =
  | "purchasesIn"
  | "salesOut"
  | "dividendsIn"
  | "issuanceOut"
  | "inflowIn"
  | "sweepOut"
  | "householdPayoutOut";

/**
 * The real counterparty behind every corporation's `publicFloat`.
 *
 * A corporation keeps the inventory count on its own document. One pool per
 * currency keeps the other side of that balance sheet: local-currency cash.
 * Market buys pay the pool; market sells are limited to what it can pay.
 */
export interface EquityMarketPool {
  _id: CurrencyCode;
  cashLocal: number;
  /** Cash carried below the main balance increment. Cleared with the world pool. */
  cashRemainderLocal?: number;
  targetCashLocal: number;
  m2Local?: number;
  /** Accounting method of the cached M2 observation; missing means legacy v1. */
  poolAccountingVersion?: number;
  /**
   * Cash the pool was created with, in local currency.
   *
   * Without this the conservation identity cannot be evaluated: there is no
   * way to tell an opening balance from created money. Absent on legacy pools,
   * which `poolConservationResidual` reports as NaN.
   */
  seedLocal?: number;
  lastTurn?: number;
  lifetime: Partial<Record<EquityMarketPoolFlowKind, number>>;
  createdAt: Date;
  updatedAt: Date;
}

import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import type { CountryId } from "@/lib/constants/countriesCoreTables";

export const BOND_MARKET_POOLS_COLLECTION = "bondMarketPools";

/**
 * Lifetime flow counters on a pool, one per direction a unit of cash can
 * travel. `In` flows raise `cashLocal`, `Out` flows lower it. They exist so the
 * audit script can reconcile a pool's cash against the sum of its flows
 * without replaying the financial ledger.
 */
export type BondMarketPoolFlowKind =
  | "purchasesIn"
  | "salesOut"
  | "couponsIn"
  | "maturitiesIn"
  | "issuanceOut"
  | "qeIn"
  | "qtOut"
  | "retiredIn"
  | "estateOut"
  | "recoveriesIn"
  | "openingAllocationIn"
  | "depositAllocationIn"
  | "depositReturnOut"
  | "inflowIn"
  | "sweepOut"
  | "householdPayoutOut";

/**
 * The counterparty for every bond trade against the AI market maker. One pool
 * per currency. `publicFloat` on a bond is the number of units this pool holds
 * of that issue; this document is the cash side of the same balance sheet.
 *
 * Cash is in the pool's own currency (LOCAL, never anchor). A buy from the
 * float credits `cashLocal`; a sale to the float debits it and is refused when
 * the pool cannot pay, which is what makes secondary liquidity finite. Coupons
 * and maturity face value on pool-held units are paid into the pool by the
 * issuer, so returns feed the pool.
 */
export interface BondMarketPool {
  _id: CurrencyCode;
  cashLocal: number;
  /** Coupon cash smaller than the increment representable in cashLocal. */
  cashRemainderLocal?: number;
  /**
   * Where the pool's cash is steered toward over time. Seeded from a share of
   * the currency's broad money on migration; the turn engine nudges cash
   * toward it (phase 2) so a pool neither drains to zero nor hoards without
   * bound.
   */
  targetCashLocal: number;
  /** Latest broad money for the currency, copied from the money supply snapshot each turn. */
  m2Local?: number;
  /** Accounting method of the cached M2 observation; missing means legacy v1. */
  poolAccountingVersion?: number;
  /** Calibrated secondary liquidity, excluding temporary sovereign rollover needs. */
  liquidityTargetLocal?: number;
  lastTurn?: number;
  /** Last turn a conserved external-deposit allocation or return settled on this pool. */
  lastDepositAllocationTurn?: number;
  /**
   * Sovereign demand ratio per issuer country whose paper trades in this
   * currency, refreshed each turn from the sovereign-default demand model.
   * 1 is neutral; below 1 the pool discounts that country's bonds.
   */
  appetiteByCountry?: Partial<Record<CountryId, number>>;
  lifetime: Partial<Record<BondMarketPoolFlowKind, number>>;
  createdAt: Date;
  updatedAt: Date;
}

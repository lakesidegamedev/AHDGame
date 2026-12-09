import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { MoneyAggregates } from "@/lib/moneySupply/rules/calculate";

export interface MoneySupplySnapshot extends MoneyAggregates {
  /**
   * Observation contract version: 1 pre-method, 2 comparable-window, 3 with
   * bond-pool settlement inventory outside observed M2. Absent on
   * legacy demographic/weighted observations. Growth is only comparable
   * between snapshots on the same version; `excludedBondPoolCash` /
   * `observedBondPoolCash` are absent before v3.
   */
  accountingVersion?: number;
  _id: string;
  turn: number;
  countryId: CountryId;
  bankId: string;
  currencyCode: CurrencyCode;
  /** Null when the observation window is shorter than a game-quarter. */
  annualizedM2GrowthPct: number | null;
  netMoneyCreatedLifetime: number;
  /**
   * New household income minted in this currency (newHouseholdIncomeRules):
   * on the snapshot's turn and since the world began. Absent on older rows.
   */
  newHouseholdIncomeTurn?: number;
  newHouseholdIncomeLifetime?: number;
  /** The population-times-wage top-up (householdSpendingPowerRules), same terms. */
  householdSpendingPowerTurn?: number;
  householdSpendingPowerLifetime?: number;
  /** Liquidity sterilized in the central bank's ON RRP facility (outside observed M2). */
  overnightRepoBalance?: number;
  createdAt: Date;
}

export type MonetaryOperationType = "qe" | "qt" | "treasury_advance" | "liquidity_injection";

export interface MonetaryOperationRecord {
  type: MonetaryOperationType;
  turn: number;
  amount: number;
  moneySupplyDelta: number;
  reserveDelta: number;
  bondId?: string;
  units?: number;
  /** Maturity bucket for auto-routed QE/QT operations. */
  maturityBucket?: "short" | "medium" | "long" | "all";
  /** Number of sovereign bond legs filled by a routed QE/QT operation. */
  legsCount?: number;
  actorName: string;
  reason?: string;
  createdAt: Date;
  /**
   * Chartered banks that took a share of a liquidity injection. Zero means no
   * bank could take it and the cash buffered the central bank's reserve pool
   * instead (the pre-1.1 behaviour, now the fallback).
   */
  banksCredited?: number;
}

export type MonetaryPolicyDecision = MonetaryOperationType | "hold";

export interface MonetaryPolicyEvaluation {
  accountingVersion?: number;
  turn: number;
  decision: MonetaryPolicyDecision;
  rationale: string;
  inflation: number;
  targetInflation: number;
  gdpGrowth: number;
  annualizedM2GrowthPct: number | null;
  moneyGrowthReliable: boolean;
  bankReserves: number;
  gdp: number;
  createdAt: Date;
}

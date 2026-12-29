import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";

/**
 * v3 observation boundary: bond-market-pool settlement
 * inventory sits OUTSIDE observed M2, except QE-created money still parked
 * at the dealer.
 *
 * The pool is a dealer, not an end holder. Its cash mixes conserved legs
 * (secondary purchases/sales, corporate underwriting/coupons/maturities —
 * both sides inside M2, so they net to zero) with legs that have no M2
 * counterparty at all: sovereign maturities/coupons credit the pool without
 * debiting the treasury, sovereign underwriting debits it without crediting
 * one, and `sweepOut` burns hoarded cash back down. (`inflowIn`, a target
 * top-up with no payer, is retired; old pools still carry it in `lifetime`.)
 * Counting the raw pool balance therefore turns every 48-turn sovereign
 * maturity wave into explosive money creation followed by near-total
 * destruction (HU 6.36M% then -99.9% at raw turn 96), while the real
 * economy — corporate liquid 61.3M to 62.0M — moves smoothly underneath.
 *
 * Netting rule: observed M2 keeps `min(poolCash, max(0, qeIn - qtOut))` —
 * the QE-parked portion, which IS created base money awaiting transmission —
 * and reports the rest as `excludedBondPoolCash`. Under this rule every
 * pool-only leg (maturity/coupon mint, issuance burn, sweep) leaves
 * observed M2 exactly unchanged, and QE/QT still move it once. Conserved
 * legs move observed M2 at the holder side instead of netting inside it: a
 * bond purchase lowers observed M2 at once (deposits became a security) and
 * the matching sale raises it back; corporate issuance arrival raises it as
 * the proceeds land in liquid cash. The full cycle still nets to zero, but
 * the timing differs from v2, where the dealer leg kept both sides inside
 * M2. Version 4 keeps the same ledger totals but measures policy growth
 * outside the treasury, so a change of cash ledger cannot imply printing.
 * Version 5 also excludes unspent international funds from growth. Dues
 * and aid transfers between public accounts leave private money unchanged.
 */
export const MONEY_ACCOUNTING_VERSION = 5;

export interface MoneySupplyComponents {
  /** Population-income estimates, excluded from M1 and M2. */
  estimatedHouseholdLiquid?: number;
  estimatedHouseholdSavings?: number;
  householdLiquid: number;
  campaignLiquid: number;
  nppLiquid: number;
  corporateLiquid: number;
  partyLiquid: number;
  governmentLiquid: number;
  fundLiquid: number;
  organizationLiquid: number;
  householdSavings: number;
  /** Deposits belonging to the simulated population/businesses outside player documents. */
  externalBroadMoney: number;
  /**
   * Deposits sitting on chartered private-bank books.
   *
   * Capturing an NPC deposit debits `externalBroadMoney` and credits the bank's
   * book. Counting only the first leg made measured M2 shrink as private banking
   * grew, which reads as monetary tightening that never happened and can trip
   * the NPP policy engine into a QT it should not want.
   */
  bankDeposits: number;
  /** A bank asset/capacity measure. Reported separately; never double-counted in M1/M2. */
  bankReserves: number;
  /** Central-bank forex income held as cash, reported separately and excluded from M1/M2. */
  centralBankForexRevenue?: number;
  /** Foreign-currency central-bank spread reserves, reported raw and excluded from M1/M2. */
  centralBankSpreadReserves?: number;
  /** Raw bank vault and durable cash-escrow stock, excluded from M1/M2 reserve backing. */
  bankVaultCash?: number;
  creditOutstanding: number;
  sovereignBondsOutstanding: number;
  centralBankBondHoldings: number;
  /**
   * Cash held by the currency's bond market pool: the banks, insurers and
   * funds that stand behind `Bond.publicFloat`. A raw audit component only:
   * settlement inventory in transit, NOT observed money (see the v3 boundary
   * above). Never M1.
   */
  bondPoolCash: number;
  /**
   * Lifetime QE considerations credited to the currency's bond pool. Paired
   * with `bondPoolQeOut` to net the QE-parked portion back into observed M2.
   * Absent on legacy pools without flow counters: treated as zero, so their
   * whole balance reads as settlement inventory.
   */
  bondPoolQeIn?: number;
  /** Lifetime QT considerations debited from the currency's bond pool. */
  bondPoolQeOut?: number;
  /** Opening liquidity transferred from deposits already counted in M2. */
  bondPoolOpeningAllocationIn?: number;
  /** Lifetime conserved allocations transferred from same-currency external deposits. */
  bondPoolDepositAllocationIn?: number;
  /** Lifetime conserved excess sweeps returned back to same-currency external deposits. */
  bondPoolDepositReturnOut?: number;
  /** Cash held by the finite public-equity market pool. Institutional M2, not M1. */
  equityPoolCash?: number;
}

export interface MoneyAggregates extends MoneySupplyComponents {
  m1: number;
  /** Observed M2 under the v3 boundary: pool settlement inventory excluded. */
  m2: number;
  /**
   * Bond-pool cash counted inside observed M2: only QE-created money still
   * parked at the dealer, `min(poolCash, max(0, qeIn - qtOut))`.
   */
  observedBondPoolCash?: number;
  /** Bond-pool cash outside observed M2: `bondPoolCash - observedBondPoolCash`. */
  excludedBondPoolCash?: number;
}

function money(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function calculateMoneyAggregates(input: MoneySupplyComponents): MoneyAggregates {
  const normalized: MoneySupplyComponents = {
    estimatedHouseholdLiquid:
      input.estimatedHouseholdLiquid === undefined
        ? undefined
        : money(input.estimatedHouseholdLiquid),
    estimatedHouseholdSavings:
      input.estimatedHouseholdSavings === undefined
        ? undefined
        : money(input.estimatedHouseholdSavings),
    householdLiquid: money(input.householdLiquid),
    campaignLiquid: money(input.campaignLiquid),
    nppLiquid: money(input.nppLiquid),
    corporateLiquid: money(input.corporateLiquid),
    partyLiquid: money(input.partyLiquid),
    governmentLiquid: money(input.governmentLiquid),
    fundLiquid: money(input.fundLiquid),
    organizationLiquid: money(input.organizationLiquid),
    householdSavings: money(input.householdSavings),
    externalBroadMoney: money(input.externalBroadMoney),
    bankDeposits: money(input.bankDeposits),
    bankReserves: money(input.bankReserves),
    centralBankForexRevenue:
      input.centralBankForexRevenue === undefined
        ? undefined
        : money(input.centralBankForexRevenue),
    centralBankSpreadReserves:
      input.centralBankSpreadReserves === undefined
        ? undefined
        : money(input.centralBankSpreadReserves),
    bankVaultCash: input.bankVaultCash === undefined ? undefined : money(input.bankVaultCash),
    creditOutstanding: money(input.creditOutstanding),
    sovereignBondsOutstanding: money(input.sovereignBondsOutstanding),
    centralBankBondHoldings: money(input.centralBankBondHoldings),
    bondPoolCash: money(input.bondPoolCash),
    bondPoolQeIn: input.bondPoolQeIn === undefined ? undefined : money(input.bondPoolQeIn),
    bondPoolQeOut: input.bondPoolQeOut === undefined ? undefined : money(input.bondPoolQeOut),
    bondPoolOpeningAllocationIn:
      input.bondPoolOpeningAllocationIn === undefined
        ? undefined
        : money(input.bondPoolOpeningAllocationIn),
    bondPoolDepositAllocationIn:
      input.bondPoolDepositAllocationIn === undefined
        ? undefined
        : money(input.bondPoolDepositAllocationIn),
    bondPoolDepositReturnOut:
      input.bondPoolDepositReturnOut === undefined
        ? undefined
        : money(input.bondPoolDepositReturnOut),
    equityPoolCash: input.equityPoolCash === undefined ? undefined : money(input.equityPoolCash),
  };
  const m1 =
    normalized.householdLiquid +
    normalized.campaignLiquid +
    normalized.nppLiquid +
    normalized.corporateLiquid +
    normalized.partyLiquid +
    normalized.governmentLiquid +
    normalized.fundLiquid +
    normalized.organizationLiquid;
  const poolCash = money(normalized.bondPoolCash ?? 0);
  const qeFunded = Math.max(
    0,
    money(normalized.bondPoolQeIn ?? 0) - money(normalized.bondPoolQeOut ?? 0)
  );
  const openingAllocation = money(normalized.bondPoolOpeningAllocationIn ?? 0);
  const netDepositAllocation = Math.max(
    0,
    openingAllocation +
      money(normalized.bondPoolDepositAllocationIn ?? 0) -
      money(normalized.bondPoolDepositReturnOut ?? 0)
  );
  const observedBondPoolCash = Math.min(poolCash, qeFunded + netDepositAllocation);
  const excludedBondPoolCash = poolCash - observedBondPoolCash;
  return {
    ...normalized,
    m1,
    m2:
      m1 +
      normalized.householdSavings +
      normalized.externalBroadMoney +
      normalized.bankDeposits +
      observedBondPoolCash +
      (normalized.equityPoolCash ?? 0),
    observedBondPoolCash,
    excludedBondPoolCash,
  };
}

/**
 * Minimum observation window before annualized M2 growth is defined.
 * Only observations with the same accounting version may form this window.
 */
export const MIN_MONEY_GROWTH_BASE_TURNS = 12;

/**
 * Preferred half-year lookback window for annualized M2 growth so transient
 * quarter-to-quarter swings do not amplify via a fourth-power exponent.
 */
export const M2_GROWTH_LOOKBACK_TURNS = 24;

/**
 * Broad money stock including temporarily sterilized ON RRP cash.
 * Used as the base for annualized M2 growth so ON RRP drain/unwind does not
 * register as money destruction or money printing; active sterilization acts
 * through its dedicated policy-pressure channel instead.
 */
export function unsterilizedBroadMoney(m2: number, overnightRepoBalance?: number | null): number {
  const base = Number.isFinite(m2) && m2 > 0 ? m2 : 0;
  const repo =
    typeof overnightRepoBalance === "number" &&
    Number.isFinite(overnightRepoBalance) &&
    overnightRepoBalance > 0
      ? overnightRepoBalance
      : 0;
  return base + repo;
}

/**
 * Annualized M2 growth in percent, or `null` when the rate is not defined.
 *
 * Returns null (not 0) for a missing/short base so consumers that already
 * treat non-finite values as "fall back to gdpGrowth" ; notably
 * inflationRecalc's `finiteOr` ; get a zero monetary impulse rather than a
 * false "money supply is frozen" reading. A cosmetic clamp on the output is
 * deliberately not applied: if the components are wrong, fix the components.
 */
export function annualizedMoneyGrowthPct(
  opening: number,
  closing: number,
  turnsElapsed: number
): number | null {
  if (opening <= 0 || closing <= 0 || turnsElapsed < MIN_MONEY_GROWTH_BASE_TURNS) return null;
  const growth = (closing / opening) ** (TURNS_PER_YEAR / turnsElapsed) - 1;
  if (!Number.isFinite(growth)) return null;
  return growth * 100;
}

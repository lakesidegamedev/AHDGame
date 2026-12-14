import {
  annualizedMoneyGrowthPct,
  M2_GROWTH_LOOKBACK_TURNS,
  MIN_MONEY_GROWTH_BASE_TURNS,
  MONEY_ACCOUNTING_VERSION,
  unsterilizedBroadMoney,
} from "./calculate";

export const POLICY_STOCK_VERSIONS = [3, 4, MONEY_ACCOUNTING_VERSION];
export const SMOOTHING_TURNS = 4;
export const POLICY_HISTORY_TURNS = M2_GROWTH_LOOKBACK_TURNS + SMOOTHING_TURNS - 1;

export interface PolicyMoneyObservation {
  turn: number;
  m2: number;
  governmentLiquid?: number;
  organizationLiquid?: number;
  overnightRepoBalance?: number;
  accountingVersion?: number;
}

/** Moving public cash between treasuries and international funds leaves the signal unchanged. */
export function policyMoneyStock(row: Omit<PolicyMoneyObservation, "turn">): number {
  return (
    unsterilizedBroadMoney(row.m2, row.overnightRepoBalance) -
    (row.governmentLiquid ?? 0) -
    (row.organizationLiquid ?? 0)
  );
}

/** Older rates are unusable. Require both components to reconstruct the stock. */
export function hasComparablePublicBalances(row: PolicyMoneyObservation): boolean {
  return (
    row.accountingVersion === MONEY_ACCOUNTING_VERSION ||
    (Number.isFinite(row.governmentLiquid) && Number.isFinite(row.organizationLiquid))
  );
}

/** Old growth rates are incompatible, but the component balances are comparable. */
export function policyStockHistory(rows: readonly PolicyMoneyObservation[]): Map<number, number> {
  const stocks = new Map<number, number>();
  for (const row of rows) {
    if (!POLICY_STOCK_VERSIONS.includes(row.accountingVersion ?? -1)) continue;
    if (!hasComparablePublicBalances(row)) continue;
    if (!Number.isFinite(row.m2) || row.m2 < 0) continue;
    const stock = policyMoneyStock(row);
    if (Number.isFinite(stock) && stock >= 0) stocks.set(row.turn, stock);
  }
  return stocks;
}

/** Average adjacent annualized comparisons so both endpoints phase in over four turns. */
export function policyMoneyGrowth(
  stocks: ReadonlyMap<number, number>,
  turn: number
): number | null {
  let total = 0;
  let count = 0;
  for (let offset = 0; offset < SMOOTHING_TURNS; offset++) {
    const end = turn - offset;
    const closing = stocks.get(end);
    if (closing == null) break;
    const span = stocks.has(end - M2_GROWTH_LOOKBACK_TURNS)
      ? M2_GROWTH_LOOKBACK_TURNS
      : MIN_MONEY_GROWTH_BASE_TURNS;
    const opening = stocks.get(end - span);
    if (opening == null) break;
    const growth = annualizedMoneyGrowthPct(opening, closing, span);
    if (growth == null) break;
    total += growth;
    count++;
  }
  return count ? total / count : null;
}

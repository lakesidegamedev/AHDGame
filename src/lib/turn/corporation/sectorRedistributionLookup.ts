import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { computeSectorRedistributionPool } from "@/lib/corporations/rules/sectorDiversificationRebalance";
import { fxRateForCurrencyFromMap } from "@/lib/currency/corporationCapital";

type ExchangeRates = Parameters<typeof fxRateForCurrencyFromMap>[1];

export interface SectorRedistributionRow {
  sectorId: string;
  countryId: string;
  sectorType: string;
  /** Realised revenue for one game day, in the host country's local currency. */
  revenueLocal: number;
  isStateOwned: boolean;
  /** Older monopoly charges for this site, as a share of revenue (0..1). */
  extraChargeRate?: number;
  /** Currency this row is stored in, when it is not the country's default. */
  currency?: CurrencyCode;
  groupId?: string;
  receivesAid?: boolean;
}

export interface SectorRedistributionLookupInput {
  rows: readonly SectorRedistributionRow[];
  nationalSharePctBySectorId: ReadonlyMap<string, number>;
  currencyByCountry: (countryId: string) => CurrencyCode | undefined;
  exchangeRatesByCurrency: ExchangeRates;
}

export interface SectorRedistributionLookup {
  surchargeBySectorId: Map<string, number>;
  creditBySectorId: Map<string, number>;
}

/**
 * Builds the zero-sum distributed cost pool per (country, sectorType).
 * Revenue is converted from a daily local figure into per-turn base units
 * before the pool runs, so charges and credits share the units the turn uses.
 */
export function buildSectorRedistributionLookup(
  input: SectorRedistributionLookupInput
): SectorRedistributionLookup {
  const byCell = new Map<
    string,
    Array<{
      sectorId: string;
      hourlyRevenue: number;
      nationalSharePct: number;
      isStateOwned: boolean;
      extraChargeRate?: number;
      groupId?: string;
      receivesAid?: boolean;
    }>
  >();
  for (const row of input.rows) {
    const currency = row.currency ?? input.currencyByCountry(row.countryId);
    const fx = currency ? fxRateForCurrencyFromMap(currency, input.exchangeRatesByCurrency) : 1;
    const perTurnLocal = Math.max(0, row.revenueLocal) / TURNS_PER_DAY;
    const hourlyRevenue = fx > 0 ? perTurnLocal / fx : 0;
    if (hourlyRevenue <= 0) continue;
    const key = `${row.countryId}::${row.sectorType}`;
    let list = byCell.get(key);
    if (!list) {
      list = [];
      byCell.set(key, list);
    }
    list.push({
      sectorId: row.sectorId,
      hourlyRevenue,
      nationalSharePct: input.nationalSharePctBySectorId.get(row.sectorId) ?? 0,
      isStateOwned: row.isStateOwned,
      extraChargeRate: row.extraChargeRate,
      groupId: row.groupId,
      receivesAid: row.receivesAid,
    });
  }
  const surchargeBySectorId = new Map<string, number>();
  const creditBySectorId = new Map<string, number>();
  for (const members of byCell.values()) {
    const pool = computeSectorRedistributionPool(members);
    for (const [sid, charge] of pool.surchargeBySectorId) surchargeBySectorId.set(sid, charge);
    for (const [sid, credit] of pool.creditBySectorId) creditBySectorId.set(sid, credit);
  }
  return { surchargeBySectorId, creditBySectorId };
}

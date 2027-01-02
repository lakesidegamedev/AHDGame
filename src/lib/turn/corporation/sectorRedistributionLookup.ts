import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  computeSectorRedistributionPool,
  shareLeftoverAcrossCountry,
  type SectorRedistributionMember,
} from "@/lib/corporations/rules/sectorDiversificationRebalance";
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
 * Shares the monopoly charge with smaller companies: first a monopoly's own
 * rivals, then small companies in the country's other industries.
 * Revenue is converted from a daily local figure into per-turn base units
 * before the pool runs, so charges and credits share the units the turn uses.
 */
export function buildSectorRedistributionLookup(
  input: SectorRedistributionLookupInput
): SectorRedistributionLookup {
  const byCountry = new Map<string, Map<string, SectorRedistributionMember[]>>();
  for (const row of input.rows) {
    const currency = row.currency ?? input.currencyByCountry(row.countryId);
    const fx = currency ? fxRateForCurrencyFromMap(currency, input.exchangeRatesByCurrency) : 1;
    const perTurnLocal = Math.max(0, row.revenueLocal) / TURNS_PER_DAY;
    const hourlyRevenue = fx > 0 ? perTurnLocal / fx : 0;
    if (hourlyRevenue <= 0) continue;
    const byIndustry = byCountry.get(row.countryId) ?? new Map();
    byCountry.set(row.countryId, byIndustry);
    const list = byIndustry.get(row.sectorType) ?? [];
    byIndustry.set(row.sectorType, list);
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
  for (const byIndustry of byCountry.values()) {
    let leftover = 0;
    for (const members of byIndustry.values()) {
      const pool = computeSectorRedistributionPool(members);
      leftover += pool.unspentRemainder;
      for (const [sid, charge] of pool.surchargeBySectorId) surchargeBySectorId.set(sid, charge);
      for (const [sid, credit] of pool.creditBySectorId) creditBySectorId.set(sid, credit);
    }
    const extra = shareLeftoverAcrossCountry(
      leftover,
      [...byIndustry.values()].flat(),
      creditBySectorId
    );
    for (const [sid, credit] of extra)
      creditBySectorId.set(sid, (creditBySectorId.get(sid) ?? 0) + credit);
  }
  return { surchargeBySectorId, creditBySectorId };
}

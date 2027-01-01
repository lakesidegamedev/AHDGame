import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import { controlGroupRootByCorpId } from "@/lib/corporations/groups/controlGroups";
import { dominanceCostPct, monopolyChargePct } from "@/lib/corporations/rules/dominanceCharges";
import {
  computeSectorPortfolioBookMultiplier,
  portfolioBookCenter,
} from "@/lib/corporations/rules/sectorDiversificationRebalance";
import {
  fxRateForCurrencyFromMap,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import type { ProcessSectorsStageContext } from "./sectorCalculations";
import {
  buildSectorRedistributionLookup,
  type SectorRedistributionRow,
} from "./sectorRedistributionLookup";
import { getSectorTurnCache } from "./sectorTurn/turnCache";

/** Share of company groups, by sales, that may receive from the pool. The rest only pay. */
export const POOL_AID_GROUP_QUANTILE = 0.95;

/** Group sales above which a group pays into the pool but never receives from it. */
export function aidCutoff(groupRevenue: ReadonlyMap<string, number>): number {
  const sizes = [...groupRevenue.values()].filter((v) => v > 0).sort((a, b) => a - b);
  if (sizes.length === 0) return Infinity;
  return sizes[Math.round((sizes.length - 1) * POOL_AID_GROUP_QUANTILE)];
}

/**
 * What smaller rivals receive this turn. The sites take the one monopoly charge
 * (see sectorTurn/marginStack.ts); this sizes the payout from the same rates.
 */
export function buildTurnSectorRedistribution(context: ProcessSectorsStageContext) {
  const { lookups } = context;
  const { techEffectsFor } = getSectorTurnCache(context.sectorTurnEnv);
  const running = lookups.dominanceRunningCost;

  const rootByCorpId = controlGroupRootByCorpId(lookups.corporations);
  const groupRevenue = new Map<string, number>();
  const centerRows: { value: number; multiplier: number }[] = [];

  // No monopoly charge at the sites means there is nothing to pay out.
  const chargeOn = lookups.revenueEffects?.monopolyCharge === true;
  const rows = lookups.corporations.flatMap((corp) => {
    const stateOwned = Boolean(corp.countryOwnerId);
    const corpId = String(corp._id);
    const groupId = rootByCorpId.get(corpId) ?? corpId;
    const books: { sectorType: string; value: number; nationalSharePct: number }[] = [];
    const corpRows = (lookups.sectorsByCorp.get(corpId) ?? []).flatMap(
      (sector): SectorRedistributionRow[] => {
        const countryId = sector.countryId ?? lookups.stateCountryMap.get(sector.stateId) ?? "";
        if (!countryId) return [];
        const sectorId = String(sector._id);
        const shares = {
          localSharePct: Math.max(
            lookups.marketShareBySectorId.get(sectorId) ?? 0,
            running?.localShareBySectorId.get(sectorId) ?? 0
          ),
          nationalSharePct: Math.max(
            lookups.nationalDominanceShareBySectorId?.get(sectorId) ?? 0,
            running?.nationalShareBySectorId.get(sectorId) ?? 0
          ),
          shield: techEffectsFor(corp, sector).dominanceShield,
          stateOwned,
        };
        books.push({
          sectorType: sector.sectorType,
          value: sector.capitalBookAnchor ?? sector.capacityBookAnchor ?? 0,
          nationalSharePct: running?.nationalShareBySectorId.get(sectorId) ?? 0,
        });
        const chargePct =
          monopolyChargePct(shares) +
          (lookups.revenueEffects?.dominanceCost ? dominanceCostPct(shares) : 0);
        // A foreign-owned site is stored in another code than a home-owned one.
        const currency = resolveSectorHostCurrencyCode({ countryId }, corp);
        const revenueLocal = Number(sector.realizedRevenue ?? sector.revenue ?? 0);
        const rate = fxRateForCurrencyFromMap(currency, lookups.exchangeRatesByCurrency);
        if (!stateOwned && revenueLocal > 0)
          groupRevenue.set(groupId, (groupRevenue.get(groupId) ?? 0) + revenueLocal / rate);
        return [
          {
            sectorId,
            countryId,
            sectorType: sector.sectorType,
            revenueLocal,
            currency,
            groupId,
            isStateOwned: stateOwned,
            extraChargeRate: chargePct / 100,
            nationalSharePct: shares.nationalSharePct,
          } as SectorRedistributionRow & { nationalSharePct: number },
        ];
      }
    );
    const value = books.reduce((sum, b) => sum + Math.max(0, b.value), 0);
    if (value > 0)
      centerRows.push({
        value,
        multiplier: computeSectorPortfolioBookMultiplier(books).netMultiplier,
      });
    return corpRows;
  }) as (SectorRedistributionRow & { nationalSharePct: number })[];

  const cutoff = aidCutoff(groupRevenue);
  const pooled = chargeOn ? rows : [];
  for (const row of pooled) row.receivesAid = (groupRevenue.get(row.groupId ?? "") ?? 0) < cutoff;

  return {
    ...buildSectorRedistributionLookup({
      rows: pooled,
      nationalSharePctBySectorId: new Map(rows.map((r) => [r.sectorId, r.nationalSharePct])),
      currencyByCountry: (countryId) =>
        (COUNTRY_CURRENCY_MAP as Record<string, CurrencyCode | undefined>)[countryId],
      exchangeRatesByCurrency: lookups.exchangeRatesByCurrency,
    }),
    bookCenter: portfolioBookCenter(centerRows),
  };
}

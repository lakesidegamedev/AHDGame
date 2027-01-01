import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import { dominanceCostPct, monopolyChargePct } from "@/lib/corporations/rules/dominanceCharges";
import type { ProcessSectorsStageContext } from "./sectorCalculations";
import { buildSectorRedistributionLookup } from "./sectorRedistributionLookup";
import { getSectorTurnCache } from "./sectorTurn/turnCache";

/**
 * What smaller rivals receive this turn. The sites take the one monopoly charge
 * (see sectorTurn/marginStack.ts); this sizes the payout from the same rates.
 */
export function buildTurnSectorRedistribution(context: ProcessSectorsStageContext) {
  const { lookups } = context;
  const { techEffectsFor } = getSectorTurnCache(context.sectorTurnEnv);
  const running = lookups.dominanceRunningCost;

  // No monopoly charge at the sites means there is nothing to pay out.
  const chargeOn = lookups.revenueEffects?.monopolyCharge === true;
  const rows = (chargeOn ? lookups.corporations : []).flatMap((corp) => {
    const stateOwned = Boolean(corp.countryOwnerId);
    return (lookups.sectorsByCorp.get(String(corp._id)) ?? []).flatMap((sector) => {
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
      const chargePct =
        monopolyChargePct(shares) +
        (lookups.revenueEffects?.dominanceCost ? dominanceCostPct(shares) : 0);
      return [
        {
          sectorId,
          countryId,
          sectorType: sector.sectorType,
          revenueLocal: Number(sector.realizedRevenue ?? sector.revenue ?? 0),
          isStateOwned: stateOwned,
          extraChargeRate: chargePct / 100,
          nationalSharePct: shares.nationalSharePct,
        },
      ];
    });
  });

  return buildSectorRedistributionLookup({
    rows,
    nationalSharePctBySectorId: new Map(rows.map((r) => [r.sectorId, r.nationalSharePct])),
    currencyByCountry: (countryId) =>
      (COUNTRY_CURRENCY_MAP as Record<string, CurrencyCode | undefined>)[countryId],
    exchangeRatesByCurrency: lookups.exchangeRatesByCurrency,
  });
}

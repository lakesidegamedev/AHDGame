import type { Db } from "mongodb";
import type { GameState } from "@/lib/db/types/gameState";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getRegisteredCountryIds } from "@/lib/country/registeredCountries";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { loadCountrySovereignSnapshot } from "@/lib/sovereignDefault/snapshotLoader";
import { computeMarketDemand } from "@/lib/sovereignDefault/marketDemand";
import { computeDsa } from "@/lib/sovereignDefault/debtSustainability";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { loadNationalGdpGrowth } from "@/lib/country/nationalGdpGrowth";
import { federalSurplus } from "@/lib/budget/federalSurplus";
import { resolveRatioGdp } from "@/lib/budget/rules/gdpDenominator";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

function demandBand(ratio: number): "subscribed" | "undersubscribed" | "failed" {
  return ratio >= 1 ? "subscribed" : ratio >= 0.7 ? "undersubscribed" : "failed";
}

export async function querySovereignWatch(db: Db) {
  const currentTurn = await getCurrentTurn(db);
  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentYear: 1 } }
  );

  // Registered, not the raw static list: a country dissolved by a merge keeps
  // its budget doc as a stamped husk, and a public watchlist that kept quoting
  // a dead sovereign's zeroed book would be reporting an issuer that no longer
  // exists.
  const registered = await getRegisteredCountryIds(db);
  const countries = await Promise.all(
    registered.map(async (countryId: CountryId) => {
      const [snapshot, budget, liveGdpGrowth] = await Promise.all([
        loadCountrySovereignSnapshot(db, countryId, currentTurn),
        federalBudgetCollection(db).findOne({ _id: getNationalBudgetId(countryId) }),
        loadNationalGdpGrowth(db, countryId, gameState?.currentYear),
      ]);

      if (!snapshot || !budget) {
        return {
          countryId,
          countryName: COUNTRY_CONFIGS[countryId].name,
          found: false,
          crisisState: budget?.sovereignCrisisState ?? "normal",
        };
      }

      const demand = computeMarketDemand(snapshot);
      const ratioGdp = resolveRatioGdp(budget);
      // Real annual growth: the DSA reads output, not prices, so inflation
      // cannot look like an improving credit score.
      const realGdpGrowthPct = liveGdpGrowth ?? budget.economicFactors?.gdpGrowth ?? 0;
      const dsa = computeDsa({
        debtToGdp: snapshot.debtToGdp,
        primarySurplusToGdp: ratioGdp > 0 ? federalSurplus(budget) / ratioGdp : 0,
        fxDepreciation10t: snapshot.fxDepreciationRate10t,
        annualGdpGrowth: realGdpGrowthPct / 100,
      });

      return {
        countryId,
        countryName: COUNTRY_CONFIGS[countryId].name,
        found: true,
        crisisState: budget.sovereignCrisisState ?? "normal",
        creditRating: budget.creditRating,
        failedAuctionConsecutiveCount: budget.failedAuctionConsecutiveCount ?? 0,
        turnsSinceLastDefault: snapshot.turnsSinceLastDefault,
        debtToGdpRatio: snapshot.debtToGdp,
        inflationRate: snapshot.inflationRate * 100,
        /** Real annual GDP growth, percent, inflation excluded. */
        realGdpGrowthPct,
        /** Deprecated alias of `realGdpGrowthPct`, same value and units. */
        annualGdpGrowth: realGdpGrowthPct,
        trust: snapshot.trust,
        sovereignCouponRate: snapshot.sovereignCouponRate,
        fxDepreciation10Turn: snapshot.fxDepreciationRate10t,
        entityHoldings: snapshot.entityHoldings,
        requiredIssuance: snapshot.requiredIssuance,
        demand: {
          ratio: demand.demandRatio,
          band: demandBand(demand.demandRatio),
          components: demand.components,
        },
        sustainability: dsa,
      };
    })
  );

  return { found: countries.some((country) => country.found), currentTurn, countries };
}

import { AsyncLocalStorage } from "node:async_hooks";
import type { Db } from "mongodb";
import { decodeSectorSnapshots, decodeCorporationSnapshots } from "@/lib/db/sectorSnapshot";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getSeedCurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { writeGovBudgetLocal } from "@/lib/currency/govBudgetFields";
import { getActiveSubsidies, corpQualifiesForSubsidy } from "@/lib/subsidies/subsidyEffects";
import {
  SUBSIDY_COST_MULTIPLIER,
  annualSubsidyCostFromDailyRevenue,
} from "@/lib/subsidies/rules/subsidyCost";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import {
  fxRateForSectorHostFromMap,
  loadFxRatesByCurrency,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { sumRealizedRevenue } from "@/lib/turn/gdpGrowth";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

export { SUBSIDY_COST_MULTIPLIER };

export interface AnnualSubsidyCostMaps {
  nationalCostByBudgetId: Map<string, number>;
  stateCostByStateId: Map<string, number>;
}

const subsidyCostMapsCache = new AsyncLocalStorage<{
  db: Db;
  costs?: Promise<AnnualSubsidyCostMaps>;
}>();

/** Scope the lazy snapshot to work started by this group, even when the
 * caller returns its individual promises before they have settled. */
export function withAnnualSubsidyCostMapsCache<T>(db: Db, start: () => T): T {
  return subsidyCostMapsCache.run({ db }, start);
}

/**
 * Build annualized subsidy-cost maps shared by budget writers and budget readers.
 *
 * Sector revenue is stored on a daily basis in each sector's host-market currency,
 * so we normalize every qualifying sector contribution to anchor (₳) via its host
 * FX rate before summing across corporations, then annualize from daily to yearly
 * (`TURNS_PER_YEAR / TURNS_PER_DAY`) and re-denominate into the granting country's
 * currency.
 */
export async function loadAnnualSubsidyCostMaps(db: Db): Promise<AnnualSubsidyCostMaps> {
  const cache = subsidyCostMapsCache.getStore();
  if (cache && cache.db === db) return (cache.costs ??= computeAnnualSubsidyCostMaps(db));
  return computeAnnualSubsidyCostMaps(db);
}

async function computeAnnualSubsidyCostMaps(db: Db): Promise<AnnualSubsidyCostMaps> {
  const grants = getActiveSubsidies(db);
  const [subsidies, corporations, sectors, fxByCurrency, marketMode, gameState] = await Promise.all(
    [
      grants,
      corporationsCollection(db)
        .find<Buffer>(
          {},
          {
            raw: true,
            batchSize: 4000,
            projection: { headquartersState: 1, countryId: 1, liquidCurrencyCode: 1 },
          }
        )
        .toArray()
        .then(decodeCorporationSnapshots),
      grants.then((active) => {
        if (!active.length) return [];
        // A state grant follows the site, regardless of its owner's country.
        // Keep the full eligibility check below, including for legacy grants.
        const states = new Set<string>();
        const countries = new Set<(typeof active)[number]["countryId"]>();
        let complete = true;
        for (const grant of active) {
          if (grant.scope === "state" && typeof grant.stateId === "string")
            states.add(grant.stateId);
          else if (grant.scope !== "state" && typeof grant.countryId === "string")
            countries.add(grant.countryId);
          else complete = false;
        }
        const filter = complete
          ? { $or: [{ stateId: { $in: [...states] } }, { countryId: { $in: [...countries] } }] }
          : {};
        return corporateSectorsCollection(db)
          .find<Buffer>(filter, {
            // Preserve collection order for fractional sums even when a
            // territory index could visit the same sectors in a different order.
            hint: { $natural: 1 },
            raw: true,
            batchSize: 20000,
            projection: {
              _id: 0,
              corporationId: 1,
              stateId: 1,
              countryId: 1,
              sectorType: 1,
              revenue: 1,
              realizedRevenue: 1,
              strategyId: 1,
            },
          })
          .toArray()
          .then(decodeSectorSnapshots);
      }),
      loadFxRatesByCurrency(db),
      getMarketSystemModeForDb(db),
      Promise.resolve()
        .then(() => {
          const col = gameStateCollection<{ _id: string; preset?: string }>(db);
          return typeof col.findOne === "function"
            ? col.findOne({ _id: "current" }, { projection: { preset: 1 } })
            : null;
        })
        .catch(() => null),
    ]
  );
  const preset = gameState?.preset ?? DEFAULT_SEED_PRESET;
  // P3.5: under plants, bill the subsidy off the basis its benefit lands on.
  const plantsEnabled = marketAtLeast(marketMode, "plants");

  const corpById = new Map<
    string,
    {
      hq: string;
      countryId: (typeof corporations)[number]["countryId"];
      liquidCurrencyCode?: CurrencyCode;
    }
  >();
  for (const corp of corporations) {
    corpById.set(corp._id.toString(), {
      hq: corp.headquartersState ?? "",
      countryId: corp.countryId,
      liquidCurrencyCode: corp.liquidCurrencyCode as CurrencyCode | undefined,
    });
  }

  // Group in cursor order so each subsidy still sums the same rows in
  // the same order. The shared eligibility rule checks all restrictions.
  const byState = subsidies.some((s) => s.scope === "state")
    ? Map.groupBy(sectors, (s): string | undefined => s.stateId)
    : undefined;
  const byCountry = subsidies.some((s) => s.scope !== "state")
    ? Map.groupBy(sectors, (s) => s.countryId)
    : undefined;

  const nationalCostByBudgetId = new Map<string, number>();
  const stateCostByStateId = new Map<string, number>();

  for (const subsidy of subsidies) {
    let totalSubsidizedRevenue = 0;

    const candidates =
      subsidy.scope === "state" ? byState?.get(subsidy.stateId) : byCountry?.get(subsidy.countryId);
    if (!candidates) continue;
    for (const sector of candidates) {
      const corp = corpById.get(sector.corporationId.toString());
      // State-owned corps have an empty headquartersState. Do NOT skip them here:
      // the benefit side (getSubsidyMarginModifier) evaluates them via
      // corpQualifiesForSubsidy with the same empty hqState, so skipping them on
      // the COST side alone let SOE sectors collect subsidy margin for free.
      // Pass the empty string through so cost and benefit stay symmetric.
      const corpHqState = corp?.hq ?? "";

      if (
        corpQualifiesForSubsidy(
          subsidy,
          corpHqState,
          sector.sectorType,
          sector.stateId,
          sector.strategyId,
          sector.countryId,
          corp?.countryId
        )
      ) {
        const basis = sumRealizedRevenue([sector], plantsEnabled);
        const hostCode = resolveSectorHostCurrencyCode(sector, corp);
        const hostRate = fxRateForSectorHostFromMap(sector, corp, fxByCurrency);
        totalSubsidizedRevenue += readCorpEconomicAnchor(basis, hostCode, hostRate);
      }
    }

    if (totalSubsidizedRevenue === 0) continue;

    const annualCostAnchor = annualSubsidyCostFromDailyRevenue(
      totalSubsidizedRevenue,
      subsidy.intensityPercent ?? 100
    );
    // Budget spending fields are country-currency; a raw ₳ write would land
    // 1/fxRate of the true cost in weak-currency countries. Missing currency
    // or rate (forex off / unseeded) passes through unchanged.
    const countryCurrency = getSeedCurrencyCode(subsidy.countryId as CountryId, preset);
    const annualCost = writeGovBudgetLocal(
      annualCostAnchor,
      countryCurrency,
      (countryCurrency ? fxByCurrency.get(countryCurrency) : undefined) ?? 0
    );
    if (subsidy.scope === "state" && subsidy.stateId) {
      stateCostByStateId.set(
        subsidy.stateId,
        (stateCostByStateId.get(subsidy.stateId) ?? 0) + annualCost
      );
      continue;
    }

    const budgetId = getNationalBudgetId(subsidy.countryId);
    nationalCostByBudgetId.set(budgetId, (nationalCostByBudgetId.get(budgetId) ?? 0) + annualCost);
  }

  return { nationalCostByBudgetId, stateCostByStateId };
}

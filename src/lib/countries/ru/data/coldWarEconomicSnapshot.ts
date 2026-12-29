import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { computeStateGdpScalars } from "@/lib/admin/seed/reconcileStateGdp";
import { ruRegions1953 } from "./ruRegions1953";
import { ruRegions } from "./ruRegions";
import { isUnionRepublicIn } from "./coldWarRepublicAggregation";
import { buildColdWarRepublicPreset, type ColdWarRepublicPreset } from "./coldWarRepublicPresets";

export const SOURCE_COUNTRIES = ["RU", "UKR", "BLR", "BAL"] as const;

/** Snapshot of existing seed inputs after their current per-country GDP reconciliation. */
export function buildColdWarEconomicSnapshot(
  preset: ColdWarRepublicPreset,
  budgets: readonly NationalBudgetSeedConfig[],
  sourceDetails: Readonly<
    Record<
      (typeof SOURCE_COUNTRIES)[number],
      { metrics: readonly StateMetrics[]; householdPriceIndex: number }
    >
  >
) {
  const members = SOURCE_COUNTRIES.filter(
    (countryId) => countryId === "RU" || isUnionRepublicIn(preset, countryId)
  );
  const selected = members.map((countryId) => {
    const matching = budgets.filter((budget) => budget.countryId === countryId);
    if (matching.length !== 1 || matching[0].currencyCode !== "SUR") {
      throw new Error(`Missing, duplicated, or non-SUR budget: ${countryId}`);
    }
    return matching[0];
  });
  const russianRegions = preset === "1953-default" ? ruRegions1953 : ruRegions;
  const republicRegions = buildColdWarRepublicPreset(preset);
  const rows = [
    ...russianRegions.map((region) => ({
      id: region._id,
      sourceCountryId: "RU" as const,
      population: region.population,
      gdp: region.gdp,
    })),
    ...republicRegions.map((region) => ({
      id: region.id,
      sourceCountryId: region.sourceCountryId,
      population: region.population,
      gdp: region.gdp,
    })),
  ];
  const scalars = computeStateGdpScalars(
    rows.map((row) => ({ _id: row.id, countryId: row.sourceCountryId, gdp: row.gdp })),
    new Map(selected.map((budget) => [budget.countryId, budget.gdp]))
  );
  if (scalars.length !== members.length) throw new Error("Invalid GDP source inputs");
  const scalarByCountry = new Map(scalars.map(({ countryId, scalar }) => [countryId, scalar]));
  return {
    currencyCode: "SUR" as const,
    population: rows.reduce((sum, row) => sum + row.population, 0),
    nationalGdp: selected.reduce((sum, budget) => sum + budget.gdp, 0),
    regions: rows.map((row) => ({
      ...row,
      gdp: row.gdp * scalarByCountry.get(row.sourceCountryId)!,
    })),
    sourceBudgets: selected,
    sourceDetails: Object.fromEntries(
      members.map((countryId) => [countryId, sourceDetails[countryId]])
    ) as Partial<typeof sourceDetails>,
    sourceGdpScalars: scalars,
  };
}

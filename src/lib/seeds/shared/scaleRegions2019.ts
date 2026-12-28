import type { State } from "@/lib/db/types/state";
import { allocatePopulationTotal } from "@/lib/seeds/rules/populationAllocation";

/**
 * Project a region table onto the 2019-default national population and GDP
 * anchors while preserving its relative regional shares. `gdp` is stored in
 * millions of local currency; population is whole people.
 */
export function scaleRegions2019(
  regions: readonly State[],
  nationalPopulation: number,
  nationalGdpMillions: number
): State[] {
  if (regions.length === 0) return [];
  const withPopulation = allocatePopulationTotal(
    regions.map((region) => ({
      ...region,
      population: Math.max(1, Math.round(region.population ?? 0)),
    })),
    nationalPopulation
  );
  const gdpWeights = regions.map((region, index) => ({
    _id: String(region._id),
    population: Math.max(1, Math.round(region.gdp ?? 0)),
    index,
  }));
  const allocatedGdp = allocatePopulationTotal(gdpWeights, nationalGdpMillions);
  return withPopulation.map((region, index) => ({
    ...region,
    gdp: allocatedGdp.find((row) => row._id === String(region._id))?.population ?? region.gdp,
  }));
}

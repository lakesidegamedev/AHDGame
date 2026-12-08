import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { getUaSeedConfig } from "@/lib/countries/ukr/data/uaSeed";
import { getBlrSeedConfig } from "@/lib/countries/blr/data/blrSeed";
import { getBalSeedConfig } from "@/lib/countries/bal/data/balSeed";
import { COLD_WAR_REPUBLIC_SOURCES } from "./coldWarRepublicAggregation";
import type { ColdWarRepublicPreset } from "./coldWarRepublicPresets";

const CATEGORIES = [
  "economic",
  "education",
  "healthcare",
  "infrastructure",
  "publicSafety",
  "environment",
  "social",
  "governance",
  "population",
  "mediaInformation",
] as const;

/** Prepare population-weighted source indicators for each Union republic. */
export function buildColdWarRepublicMetrics(preset: ColdWarRepublicPreset): StateMetrics[] {
  const configs = {
    UKR: getUaSeedConfig(preset),
    BLR: getBlrSeedConfig(preset),
    BAL: getBalSeedConfig(preset),
  };
  return COLD_WAR_REPUBLIC_SOURCES.map((republic) => {
    const config = configs[republic.countryId];
    const sources = republic.regions.map((id) => {
      const state = config.regions.find((row) => row._id === id);
      const metrics = config.metrics.find((row) => row._id === id);
      if (!state || !metrics || state.population <= 0)
        throw new Error(`Missing republic metrics: ${id}`);
      return { population: state.population, metrics };
    });
    const total = sources.reduce((sum, source) => sum + source.population, 0);
    const categories = Object.fromEntries(
      CATEGORIES.map((category) => {
        const fields = [
          ...new Set(sources.flatMap((source) => Object.keys(source.metrics[category]))),
        ];
        const values = Object.fromEntries(
          fields.map((field) => {
            const sum = sources.reduce((subtotal, source) => {
              const entry = Object.entries(source.metrics[category]).find(([key]) => key === field);
              const value = (entry?.[1] as StateMetricValue | undefined)?.value;
              if (typeof value !== "number" || !Number.isFinite(value))
                throw new Error(`Missing metric ${category}.${field}`);
              return subtotal + source.population * value;
            }, 0);
            return [field, { value: sum / total }];
          })
        );
        return [category, values];
      })
    );
    return {
      _id: republic.id,
      countryId: "RU",
      ...categories,
      lastUpdated: new Date(0),
    } as StateMetrics;
  });
}

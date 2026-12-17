import type { State } from "@/lib/db/types/state";
import type { IntlRegionCensus } from "@/lib/seeds/regionCensusData";
import { getUaModel } from "@/lib/seeds/international/ua";
import { getBlrModel } from "@/lib/seeds/international/blr";
import { getBalModel } from "@/lib/seeds/international/bal";
import { uaRegions1953 } from "@/lib/countries/ukr/data/uaRegions1953";
import { uaRegions } from "@/lib/countries/ukr/data/uaRegions";
import { blrRegions1953 } from "@/lib/countries/blr/data/blrRegions1953";
import { blrRegions } from "@/lib/countries/blr/data/blrRegions";
import { balRegions1953 } from "@/lib/countries/bal/data/balRegions1953";
import { balRegions } from "@/lib/countries/bal/data/balRegions";
import { COLD_WAR_REPUBLIC_SOURCES } from "./coldWarRepublicAggregation";
import type { ColdWarRepublicPreset } from "./coldWarRepublicPresets";

type RepublicCensus = Record<keyof IntlRegionCensus, Record<string, number>>;

/** Weight the source census by population, mapping ethnicity into Union buckets. */
export function buildColdWarRepublicCensus(
  preset: ColdWarRepublicPreset
): Record<string, RepublicCensus> {
  const era = preset === "1953-default" ? "1953" : "1979";
  const states: State[] =
    era === "1953"
      ? [...uaRegions1953, ...blrRegions1953, ...balRegions1953]
      : [...uaRegions, ...blrRegions, ...balRegions];
  const byId = new Map(states.map((row) => [row._id, row]));
  const models = { UKR: getUaModel(era), BLR: getBlrModel(era), BAL: getBalModel(era) };
  const result: Record<string, RepublicCensus> = {};
  for (const republic of COLD_WAR_REPUBLIC_SOURCES) {
    const weighted: Record<string, Record<string, number>> = {
      ethnicity: { russian: 0, ukrainian: 0, central_asian: 0, caucasian: 0, other: 0 },
    };
    let population = 0;
    for (const id of republic.regions) {
      const state = byId.get(id);
      const census = models[republic.countryId].census[id];
      if (!state || !census || state.population <= 0)
        throw new Error(`Missing republic census: ${id}`);
      population += state.population;
      for (const [dimension, buckets] of Object.entries(census)) {
        const target = (weighted[dimension] ??= {});
        for (const [bucket, share] of Object.entries(buckets)) {
          const key =
            dimension === "ethnicity" && bucket !== "russian" && bucket !== "ukrainian"
              ? "other"
              : bucket;
          target[key] = (target[key] ?? 0) + share * state.population;
        }
      }
    }
    const normalize = (dimension: string): Record<string, number> => {
      const buckets = weighted[dimension];
      if (!buckets) throw new Error(`Missing census dimension: ${dimension}`);
      return Object.fromEntries(
        Object.entries(buckets).map(([bucket, total]) => [bucket, total / population])
      );
    };
    result[republic.id] = {
      ethnicity: normalize("ethnicity"),
      age: normalize("age"),
      education: normalize("education"),
      income: normalize("income"),
      urbanization: normalize("urbanization"),
    };
  }
  return result;
}

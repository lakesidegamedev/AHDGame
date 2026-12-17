import type { CountryLayer1Model } from "./types";
import type { EraId } from "@/lib/seeds/presetSelector";
import { easternBlocEraKey, makeEasternBlocModel } from "@/lib/seeds/shared/easternBlocModel";
import { blrRegionCensusData } from "@/lib/seeds/blr/blrRegionCensusData";
import { blrRegionCensusData1953 } from "@/lib/seeds/blr/blrRegionCensusData1953";

import { censusRecords } from "./convertLayer1Census";

const ERA_CENSUS: Record<"1953" | "1979", CountryLayer1Model["census"]> = {
  "1953": censusRecords(blrRegionCensusData1953),
  "1979": censusRecords(blrRegionCensusData),
};

/**
 * Belarus Layer-1 model — standard planned-economy archetypes over the era's own
 * census. Two authored eras (1953 / 1979); post-Soviet eras never seed this
 * country, so anything else resolves to the 1979 bundle.
 */
export function getBlrModel(era: EraId): CountryLayer1Model {
  const key = easternBlocEraKey(era);
  return makeEasternBlocModel(
    "BLR",
    "blr_voterGroups",
    ["belarusian", "russian", "other"],
    ERA_CENSUS[key],
    era
  );
}

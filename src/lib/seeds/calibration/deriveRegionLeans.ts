import {
  groupConfigFromSeed,
  groupLeanUs,
  groupConfigFromCountryModel,
  groupLeanGeneric,
} from "./groupModelLeans";
import { stateCensusData } from "@/lib/countries/us/data/usStateCensusData";
import { stateCensusData1953 } from "@/lib/countries/us/data/usStateCensusData1953";
import { stateCensusData1979 } from "@/lib/countries/us/data/usStateCensusData1979";
import { stateCensusData1991 } from "@/lib/countries/us/data/usStateCensusData1991";
import { stateCensusData1999 } from "@/lib/countries/us/data/usStateCensusData1999";
import { stateCensusData2007 } from "@/lib/countries/us/data/usStateCensusData2007";
import { stateCensusData2023 } from "@/lib/countries/us/data/usStateCensusData2023";
import { stateCensusData2027 } from "@/lib/countries/us/data/usStateCensusData2027";
import { getCountryLayer1Model } from "@/lib/seeds/international";
import type { Layer1Config } from "@/lib/seeds/stateDemographics";
import type { EraId } from "@/lib/seeds/presetSelector";
import type { RegionLean } from "./types";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

const US_CENSUS: Record<EraId, Record<string, Layer1Config>> = {
  // 1953: 1979 shares proxy with the 1979-authored positions blocks stripped.
  "1953": stateCensusData1953,
  "1979": stateCensusData1979,
  "1991": stateCensusData1991,
  "1999": stateCensusData1999,
  "2007": stateCensusData2007,
  "2019": stateCensusData,
  "2023": stateCensusData2023,
  "2027": stateCensusData2027,
};

/**
 * Derive per-region econ/social/display leans using the authored voter-group
 * composition model, which the calibration anchors were written against.
 */
export function deriveRegionLeans(country: string, era: EraId): RegionLean[] {
  if (countryHasFeature("usSeeds", country)) {
    return Object.entries(US_CENSUS[era]).map(([stateId, cfg]) => {
      const ed = groupConfigFromSeed(stateId, "US", era, cfg);
      const d = groupLeanUs(ed);
      return {
        regionId: stateId,
        economic: d.stateEconomicLean,
        social: d.stateSocialLean,
        display: d.stateDisplayLean,
      };
    });
  }
  const model = getCountryLayer1Model(country, era);
  if (!model) return [];
  return Object.keys(model.census).map((regionId) => {
    const ed = groupConfigFromCountryModel(model, regionId, era, {});
    const d = groupLeanGeneric(ed);
    return {
      regionId,
      economic: d.stateEconomicLean,
      social: d.stateSocialLean,
      display: d.stateDisplayLean,
    };
  });
}

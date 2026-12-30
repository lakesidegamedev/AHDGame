import { eraForPreset } from "@/lib/seeds/presetSelector";
import { getCountryLayer1Model } from "@/lib/seeds/international";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { US_STATES } from "@/lib/countries/us/usStateCodes";
import { RP_MACRO_REGIONS, isRpRegionId } from "./rpModeManifest";

/**
 * The census regions that make up a macro-region, or null when the id is not
 * one of the country's macro-regions. Votes and polls both read this list, so
 * they always count the same electorate.
 */
export function rpRegionMemberIds(
  countryId: string,
  stateId: string,
  preset: string | undefined
): string[] | null {
  const def = RP_MACRO_REGIONS[countryId]?.find((region) => region.id === stateId);
  if (!def) return null;
  let memberIds: string[];
  if (def.members !== "*") {
    memberIds = [...def.members];
  } else if (countryHasFeature("usLib", countryId)) {
    memberIds = [...US_STATES];
  } else {
    const model = getCountryLayer1Model(countryId, eraForPreset(preset ?? DEFAULT_SEED_PRESET));
    memberIds = model ? Object.keys(model.census) : [];
  }
  return memberIds.filter((id) => !isRpRegionId(id));
}

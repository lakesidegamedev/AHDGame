import { eraForPreset } from "@/lib/seeds/presetSelector";
import { getCountryLayer1Model } from "@/lib/seeds/international";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { US_STATES } from "@/lib/countries/us/usStateCodes";
import { states2027 } from "@/lib/countries/us/data/usStates2027";
import { cnRegions2027 } from "@/lib/countries/cn/data/cnRegions2027";
import { ruRegions2027 } from "@/lib/countries/ru/data/ruRegions2027";
import { RP_MACRO_REGIONS, isRpRegionId } from "./rpModeManifest";

const MULTI_REGION_POP_2027: Readonly<Record<string, ReadonlyMap<string, number>>> = {
  US: new Map(states2027.map((s) => [s._id, s.population])),
  CN: new Map(cnRegions2027.map((s) => [s._id, s.population])),
  RU: new Map(ruRegions2027.map((s) => [s._id, s.population])),
};

/**
 * Normalized population weights summing to 1 for the given member state IDs.
 * Uses 2027 authored populations for multi-region RP nations (US, CN, RU) so
 * small states like WY never carry the same weight as CA; falls back to equal
 * weights only when no authored population table is available.
 */
export function rpMemberPopulationWeights(
  countryId: string,
  memberIds: readonly string[]
): number[] {
  if (memberIds.length === 0) return [];
  const table = MULTI_REGION_POP_2027[countryId];
  if (table) {
    const raw = memberIds.map((id) => {
      const pop = table.get(id);
      return typeof pop === "number" && Number.isFinite(pop) && pop > 0 ? pop : 0;
    });
    const total = raw.reduce((sum, v) => sum + v, 0);
    if (total > 0) return raw.map((v) => v / total);
  }
  const even = 1 / memberIds.length;
  return memberIds.map(() => even);
}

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

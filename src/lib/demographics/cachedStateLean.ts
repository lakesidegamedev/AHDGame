import type { DemographicCategory, StateDemographics } from "@/lib/db/types/demographics";
import type { StateDemographicTurnout } from "@/lib/db/types/stateDemographicTurnout";
import { buildGranularElectorateSubstrate } from "@/lib/demographics/granularElectorate";
import { electorateMeanLean, type ElectorateLean } from "./electorateLean";
import { RP_MACRO_REGIONS, isRpRegionId } from "@/lib/world/rp/rpModeManifest";
import { rpMemberPopulationWeights } from "@/lib/world/rp/rpRegionMembers";
import { getCountryLayer1Model } from "@/lib/seeds/international";
import { US_STATES } from "@/lib/countries/us/usStateCodes";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { eraForPreset } from "@/lib/seeds/presetSelector";

export interface CachedStateLeanContext {
  countryId: string;
  stateId: string;
  preset?: string | null;
  turnoutDoc?: StateDemographicTurnout | null;
  demographicDefaults?: StateDemographics | null;
  year?: number | null;
  startingYear?: number | null;
}

function macroRegionMemberIds(
  countryId: string,
  stateId: string,
  preset?: string | null
): string[] {
  const def = RP_MACRO_REGIONS[countryId]?.find((region) => region.id === stateId);
  if (!def) return [];
  if (def.members !== "*") return [...def.members];
  if (countryHasFeature("usLib", countryId)) return [...US_STATES];
  const era = eraForPreset(preset ?? "2027-default");
  const model = getCountryLayer1Model(countryId, era);
  return model ? Object.keys(model.census) : [];
}

/**
 * The lean persisted on state cache documents, read from the region's census
 * electorate with the live drift and durable overlays folded in. For RP
 * macro-regions (`US_NE`, `UKR_ALL`, etc.), averages member-state census leans
 * so every Realpolitik Mode region surfaces a coarse general voter lean.
 * Null when the region has no census (background and economy-only countries).
 */
export function censusCachedStateLean(
  demographics: StateDemographics,
  context: CachedStateLeanContext
): ElectorateLean | null {
  const substrate = buildGranularElectorateSubstrate({
    countryId: context.countryId,
    stateId: context.stateId,
    preset: context.preset ?? undefined,
    turnoutDoc: context.turnoutDoc,
    statePopulation: 1,
    demographics,
    demographicDefaults: context.demographicDefaults,
    year: context.year,
    startingYear: context.startingYear,
    enriched: [],
  });
  if (substrate) return electorateMeanLean(substrate.electorate);

  if (isRpRegionId(context.stateId)) {
    const memberIds = macroRegionMemberIds(context.countryId, context.stateId, context.preset);
    const valid: Array<{ econ: number; social: number; memberId: string }> = [];
    for (const memberId of memberIds) {
      const memberSubstrate = buildGranularElectorateSubstrate({
        countryId: context.countryId,
        stateId: memberId,
        preset: context.preset ?? undefined,
        turnoutDoc: null,
        statePopulation: 1,
        demographics,
        demographicDefaults: null,
        year: context.year,
        startingYear: context.startingYear,
        enriched: [],
      });
      if (!memberSubstrate) continue;
      const memberLean = electorateMeanLean(memberSubstrate.electorate);
      if (!Number.isFinite(memberLean.economicLean) || !Number.isFinite(memberLean.socialLean)) {
        continue;
      }
      valid.push({
        econ: memberLean.economicLean,
        social: memberLean.socialLean,
        memberId,
      });
    }
    if (valid.length > 0) {
      const weights = rpMemberPopulationWeights(
        context.countryId,
        valid.map((v) => v.memberId)
      );
      let econSum = 0;
      let socialSum = 0;
      for (let i = 0; i < valid.length; i++) {
        econSum += valid[i]!.econ * weights[i]!;
        socialSum += valid[i]!.social * weights[i]!;
      }
      return {
        economicLean: Math.round(econSum * 100) / 100,
        socialLean: Math.round(socialSum * 100) / 100,
      };
    }
  }

  return null;
}

/** Same lean, but a region without a census is an error rather than a null. */
export function calculateStateLeanForCache(
  demographics: StateDemographics,
  _categories: DemographicCategory[],
  context: CachedStateLeanContext
): ElectorateLean {
  const lean = censusCachedStateLean(demographics, context);
  if (!lean) {
    throw new Error(`No census electorate for ${context.countryId} region ${context.stateId}`);
  }
  return lean;
}

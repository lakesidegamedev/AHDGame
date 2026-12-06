import type { AggregatedTechEffects } from "@/lib/constants/techTree";
import {
  getSectorTechEffects,
  getSectorTechEffectsForYear,
  NEUTRAL_TECH_EFFECTS,
} from "@/lib/constants/techTree";
import { sectorVintageYear } from "@/lib/energyTransition/policies";
import {
  NO_TRANSITION_POLICY,
  applyTransitionAdjustment,
  sectorTransitionAdjustment,
  type SectorTransitionAdjustment,
} from "@/lib/energyTransition/rules";
import { COMMODITY_TYPES } from "@/lib/constants/commodities";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { applySunsetPenalty, sunsetOperatingPenalty } from "@/lib/constants/techTree/sunset";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { SectorTurnEnv } from "../sectorTurnTypes";
import { legacyTechContextFromLookups } from "./legacyTechContext";

/**
 * Per-sector tech effects: Corporate-lane bonuses apply to every sector at
 * reduced strength; Sector-lane bonuses apply only to the corp's primary
 * sector type, full strength. Neutral when the feature gate is off.
 * A retired (sunset) method runs on with dearer inputs, so its penalty folds
 * into the same aggregate (techTree/sunset). Energy transition worlds also
 * fold plant age, climate laws and mineral recycling into the input rates.
 * Automation levies are not folded in here: this path has no settled input
 * purchases and no treasury-paired cash move, so a levy would have no payee.
 * The funded market collects them as a closing transfer to the treasury.
 */
export function createSectorTechEffectsResolver(
  env: Pick<SectorTurnEnv, "techTreesEnabled" | "currentYear"> & {
    lookups?: Pick<
      SectorTurnEnv["lookups"],
      "legacyTechStartingYear" | "legacyTechMode" | "energyTransition"
    >;
  }
) {
  const { lookups, techTreesEnabled, currentYear } = env;
  const legacy = legacyTechContextFromLookups(lookups ?? {});
  const byCorp = new WeakMap<Corporation, Map<boolean, AggregatedTechEffects>>();
  const adjustedByBase = new WeakMap<AggregatedTechEffects, Map<string, AggregatedTechEffects>>();
  const sunsetByStrategy = new Map<string, number>();
  const transitionBySector = new Map<string, SectorTransitionAdjustment>();
  return (corp: Corporation, sector: CorporateSector): AggregatedTechEffects => {
    let effects = NEUTRAL_TECH_EFFECTS;
    if (techTreesEnabled) {
      let byType = byCorp.get(corp);
      if (!byType) {
        byType = new Map();
        byCorp.set(corp, byType);
      }
      const primary = sector.sectorType === corp.type;
      let base = byType.get(primary);
      if (!base) {
        base =
          currentYear != null
            ? getSectorTechEffectsForYear(corp, sector.sectorType, currentYear, legacy)
            : getSectorTechEffects(corp, sector.sectorType, legacy);
        byType.set(primary, base);
      }
      effects = base;
    }
    let adjusted = adjustedByBase.get(effects);
    if (!adjusted) {
      adjusted = new Map();
      adjustedByBase.set(effects, adjusted);
    }
    const strategyKey = `${sector.sectorType}|${sector.strategyId ?? ""}`;
    const key = `${strategyKey}|${sector.countryId ?? ""}|${sector.capacityVintageYear ?? ""}`;
    const cached = adjusted.get(key);
    if (cached) return cached;
    let sunsetPenalty = sunsetByStrategy.get(strategyKey);
    if (sunsetPenalty === undefined) {
      const strategy = SECTOR_STRATEGIES[sector.sectorType]?.find(
        (candidate) => candidate.id === (sector.strategyId ?? "standard")
      );
      sunsetPenalty =
        techTreesEnabled && currentYear != null && strategy
          ? sunsetOperatingPenalty(strategy, currentYear)
          : 0;
      sunsetByStrategy.set(strategyKey, sunsetPenalty);
    }
    const context = lookups?.energyTransition;
    let transition = transitionBySector.get(key);
    if (!transition) {
      transition =
        context && currentYear != null
          ? sectorTransitionAdjustment({
              operatingType: sector.sectorType,
              strategyId: sector.strategyId,
              currentYear,
              policy: context.policyByCountry.get(sector.countryId ?? "") ?? NO_TRANSITION_POLICY,
              cleanShare: context.cleanShareByCountry.get(sector.countryId ?? "") ?? 1,
              vintageYear: sectorVintageYear(sector, sector.sectorType, context.startingYear),
            })
          : { inputPenalty: 0, rareEarthMult: 1 };
      transitionBySector.set(key, transition);
    }
    const result =
      sunsetPenalty === 0 && !(transition.inputPenalty > 0) && transition.rareEarthMult === 1
        ? effects
        : applyTransitionAdjustment(
            applySunsetPenalty(effects, sunsetPenalty, COMMODITY_TYPES),
            transition,
            COMMODITY_TYPES
          );
    adjusted.set(key, result);
    return result;
  };
}

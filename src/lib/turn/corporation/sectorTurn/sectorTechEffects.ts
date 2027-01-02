import { type AggregatedTechEffects, NEUTRAL_TECH_EFFECTS } from "@/lib/constants/techTree/effects";
import { getSectorTechEffects, getSectorTechEffectsForYear } from "@/lib/techTree/rules/selectors";
import { sectorVintageYear } from "@/lib/energyTransition/policies";
import {
  NO_TRANSITION_POLICY,
  applyTransitionAdjustment,
  rareEarthRecoveryShare,
  sectorTransitionAdjustment,
  type SectorTransitionAdjustment,
} from "@/lib/energyTransition/rules";
import { resolveCriticalMineralRecoveryPp } from "../lawLeverLookups";
import { COMMODITY_TYPES } from "@/lib/constants/commodities";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { applySunsetPenalty, sunsetOperatingPenalty } from "@/lib/constants/techTree/sunset";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { SectorTurnEnv } from "../sectorTurnTypes";
import { legacyTechContextFromLookups } from "./legacyTechContext";

/** Share tech aggregates within one turn while keeping sector adjustments distinct. */
export function createSectorTechEffectsResolver(
  env: Pick<SectorTurnEnv, "techTreesEnabled" | "currentYear"> & {
    lookups?: Pick<
      SectorTurnEnv["lookups"],
      | "legacyTechStartingYear"
      | "legacyTechMode"
      | "energyTransition"
      | "lawLeversByCountry"
      | "lawLeversByState"
    >;
  }
) {
  const { lookups, techTreesEnabled, currentYear } = env;
  const legacy = legacyTechContextFromLookups(lookups ?? {});
  const byCorp = new WeakMap<Corporation, Map<boolean, AggregatedTechEffects>>();
  // Starting technologies repeat across companies. Try the first list
  // with the same length and final node, then compare every id. Keep a
  // private copy so a reused input array cannot change an earlier match.
  const firstBySuffix = new Map<string, { ids: string[]; id: number }>();
  const techSets = new Map<string, number>();
  const techSetId = (unlocked: Corporation["unlockedTechNodeIds"]) => {
    const ids = unlocked ?? [];
    const key = `${ids.length}:${ids[ids.length - 1] ?? ""}`;
    const seen = firstBySuffix.get(key);
    if (seen) {
      let i = 0;
      while (i < ids.length && seen.ids[i] === ids[i]) i++;
      if (i === ids.length) return seen.id;
    }
    // Callers can supply duplicate or reordered node ids.
    const ordered = JSON.stringify(ids);
    const prior = techSets.get(ordered);
    if (prior !== undefined) return prior;
    const normalized = JSON.stringify([...new Set(ids)].sort());
    const id = techSets.get(normalized) ?? techSets.size;
    techSets.set(normalized, id);
    techSets.set(ordered, id);
    if (!seen) firstBySuffix.set(key, { ids: ids.slice(), id });
    return id;
  };
  const baseBySignature = new Map<string, AggregatedTechEffects>();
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
        // The tree is selected by corp type; year and legacy mode are fixed for this resolver.
        const key = JSON.stringify([
          corp.type,
          primary,
          techSetId(corp.unlockedTechNodeIds),
          primary ? (corp.frontierProgrammes?.output ?? 0) : 0,
          primary ? (corp.frontierProgrammes?.input ?? 0) : 0,
          primary ? Object.values(corp.frontierMethods ?? {}) : [],
        ]);
        base = baseBySignature.get(key);
        if (!base) {
          base =
            currentYear != null
              ? getSectorTechEffectsForYear(corp, sector.sectorType, currentYear, legacy)
              : getSectorTechEffects(corp, sector.sectorType, legacy);
          Object.freeze(base.inputRateMult);
          Object.freeze(base.outputRateMult);
          Object.freeze(base);
          baseBySignature.set(key, base);
        }
        byType.set(primary, base);
      }
      effects = base;
    }
    const strategyKey = `${sector.sectorType}|${sector.strategyId ?? ""}`;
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
    const lawRecoveryPp =
      lookups?.lawLeversByCountry || lookups?.lawLeversByState
        ? resolveCriticalMineralRecoveryPp(
            lookups.lawLeversByCountry?.get(sector.countryId ?? ""),
            lookups.lawLeversByState?.get(sector.stateId)
          )
        : 0;

    // Without a transition policy or critical-minerals law only strategy sunset can change these rates.
    if ((!context || currentYear == null) && sunsetPenalty === 0 && lawRecoveryPp === 0)
      return effects;
    let adjusted = adjustedByBase.get(effects);
    if (!adjusted) {
      adjusted = new Map();
      adjustedByBase.set(effects, adjusted);
    }
    const key = `${strategyKey}|${sector.countryId ?? ""}|${sector.capacityVintageYear ?? ""}|${lawRecoveryPp}`;
    const cached = adjusted.get(key);
    if (cached) return cached;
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
              lawRecoveryPp,
            })
          : { inputPenalty: 0, rareEarthMult: 1 - rareEarthRecoveryShare(0, lawRecoveryPp) };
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

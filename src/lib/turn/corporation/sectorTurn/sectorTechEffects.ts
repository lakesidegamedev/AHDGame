import type { AggregatedTechEffects } from "@/lib/constants/techTree";
import {
  getSectorTechEffects,
  getSectorTechEffectsForYear,
  withSunsetPenalty,
  NEUTRAL_TECH_EFFECTS,
} from "@/lib/constants/techTree";
import { withEnergyTransition } from "@/lib/energyTransition/policies";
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
  const byCorp = new WeakMap<
    Corporation,
    Map<CorporateSector["sectorType"], AggregatedTechEffects>
  >();
  const adjustedByBase = new WeakMap<AggregatedTechEffects, Map<string, AggregatedTechEffects>>();
  return (corp: Corporation, sector: CorporateSector): AggregatedTechEffects => {
    let effects = NEUTRAL_TECH_EFFECTS;
    if (techTreesEnabled) {
      let byType = byCorp.get(corp);
      if (!byType) {
        byType = new Map();
        byCorp.set(corp, byType);
      }
      let base = byType.get(sector.sectorType);
      if (!base) {
        base =
          currentYear != null
            ? getSectorTechEffectsForYear(corp, sector.sectorType, currentYear, legacy)
            : getSectorTechEffects(corp, sector.sectorType, legacy);
        byType.set(sector.sectorType, base);
      }
      effects = base;
    }
    let adjusted = adjustedByBase.get(effects);
    if (!adjusted) {
      adjusted = new Map();
      adjustedByBase.set(effects, adjusted);
    }
    const key = JSON.stringify([
      sector.sectorType,
      sector.strategyId,
      sector.countryId,
      sector.capacityVintageYear,
    ]);
    const cached = adjusted.get(key);
    if (cached) return cached;
    const sunset = techTreesEnabled
      ? withSunsetPenalty(effects, sector.sectorType, sector.strategyId, currentYear)
      : effects;
    const result = withEnergyTransition(
      sunset,
      lookups?.energyTransition,
      sector,
      sector.sectorType,
      currentYear
    );
    adjusted.set(key, result);
    return result;
  };
}

import type { Db } from "mongodb";
import type { EnergyPlant } from "@/lib/db/types/energyPlant";
import type { CountryId } from "@/lib/constants/countries";
import {
  aggregateMix,
  ENERGY_EFFECT,
  ENERGY_DISCRETIONARY_BASELINE,
  ENERGY_DISCRETIONARY_CAP,
  ENERGY_DISCRETIONARY_FRACTION,
  ENERGY_ENVELOPE_FALLBACK_GDP_FRACTION,
  ENERGY_UPKEEP_UNIT,
  resolveEnergyPosition,
  type MixAggregate,
} from "@/lib/constants/cabinetEnergy";
import { getEnergyPlantsCollection } from "@/lib/db/collections/energyPlants";
import { getCabinetMechanics } from "@/lib/constants/cabinetMechanics";
import { resolveMetricPath } from "@/lib/cabinet/resolveMetricPath";
import { resolveEnergyEnvelope } from "./energyEnvelope";
import {
  loadPoliticalMacroInputs,
  type PoliticalMacroInputs,
} from "@/lib/politicalLegislation/politicalMacroInputs";
import { legacyValueFromPoliticalScore } from "@/lib/politicalMetrics/derive/legacyInversion";
import { resolveGameYear } from "@/lib/era/era";
import type { FederalBudget, GameState } from "@/lib/db/types";
import { getGameStateCollection } from "@/lib/db/collections/gameState";

const CAP = 0.08; // matches MAX_PER_METRIC_MODIFIER_PER_TURN; the pipeline re-clamps too.
const clampCap = (v: number) => Math.max(-CAP, Math.min(CAP, v));

/** Region grid reliability target (0-100): firm capacity share + source diversity. */
export function reliabilityScore(mix: MixAggregate): number {
  if (mix.totalCapacity <= 0) return 0;
  const distinct = Object.values(mix.bySource).filter((c) => c > 0).length;
  const diversity = Math.min(1, distinct / 4); // 4+ sources = full diversity credit
  return Math.round(100 * (0.7 * mix.firmShare + 0.3 * diversity));
}

/**
 * Nudge regional metrics toward their plant mix targets. Convert reliability
 * quality to the same grid uptime units used by the current metric before
 * computing its delta.
 */
export function computeRegionEnergyDeltas(
  regionPlants: EnergyPlant[],
  current: { renewable: number; carbon: number; reliability: number },
  /** Opt-in era: convert the reliability target against that year's band. */
  era?: { countryId?: string | null; year?: number | null }
): Record<string, number> {
  if (regionPlants.length === 0) return {};
  const mix = aggregateMix(regionPlants);
  if (mix.totalCapacity <= 0) return {};
  const renewTarget = mix.renewableShare * 100;
  const carbonTarget = mix.carbonIntensity * ENERGY_EFFECT.carbonTargetMax;
  const relTarget =
    legacyValueFromPoliticalScore(
      "infrastructure",
      "powerGridReliability",
      reliabilityScore(mix),
      era
    ) ?? current.reliability;
  return {
    "environment.renewableEnergy": clampCap(
      (renewTarget - current.renewable) * ENERGY_EFFECT.renewableWeight
    ),
    "environment.carbonEmissions": clampCap(
      (carbonTarget - current.carbon) * ENERGY_EFFECT.carbonWeight
    ),
    "infrastructure.powerGridReliability": clampCap(
      (relTarget - current.reliability) * ENERGY_EFFECT.reliabilityWeight
    ),
  };
}

/**
 * Turn step for one (country, energy seat): per-region plant mixes nudge that region's energy metrics toward their mix targets (→ bucket.regional), and total fleet upkeep vs the energy envelope tilts national budgetBalance. Read-only budget.
 *
 * This step resolves `current` from the political board for any board country so the baseline is real rather than 0 (a stripped political half has no stateMetrics doc to read). The same broken read shape still exists in the sibling estate / infra / military cabinet steps; the fix belongs in one shared guard, not four one-off early returns.
 */
export async function applyEnergyEffects(
  db: Db,
  countryId: string,
  positionId: string,
  bucket: { national: Record<string, number>; regional: Record<string, Record<string, number>> },
  knownPoliticalInputs?: PoliticalMacroInputs,
  preloaded?: {
    energyPlants: EnergyPlant[];
    gameState: Pick<
      GameState,
      "currentYear" | "currentTurn" | "startingYear" | "worldEpochId" | "resetWorldId"
    > | null;
    budget: Pick<FederalBudget, "gdp"> | null;
  }
): Promise<void> {
  if (!resolveEnergyPosition(countryId, positionId)) return;
  const mechanics = getCabinetMechanics(countryId, positionId);
  if (!mechanics) return;

  const plants =
    preloaded?.energyPlants ??
    (await getEnergyPlantsCollection(db)
      .find({ countryId: countryId as CountryId, positionId })
      .toArray());
  if (plants.length === 0) return;

  const metrics = [...mechanics.nationalMetrics, ...mechanics.regionalMetrics];

  // Group plants by region, read current regional metrics, nudge toward mix targets.
  const byRegion = new Map<string, EnergyPlant[]>();
  for (const p of plants) {
    const arr = byRegion.get(p.regionId) ?? [];
    arr.push(p);
    byRegion.set(p.regionId, arr);
  }
  // Board countries resolve their CURRENT energy levels from the political
  // board instead of the legacy doc. All three paths have ADAPTER_TIER1 rows.
  // `legacyValue`, not `legacyUnit`: the deltas below are computed against real
  // legacy units (renewable %, tCO2/capita, grid reliability), and only
  // powerGridReliability has an authored Bridge A band - the other two would
  // come back null and silently pin `current` to 0. Which BAND each of the three
  // resolves against is decided per metric at the `current` construction below;
  // the rule is that it must match the band its target is expressed in.
  const political = knownPoliticalInputs ?? (await loadPoliticalMacroInputs(db));
  // Era-aware only while the era system is on, matching the dynamics phase: a
  // realistic 1953 grid never clears the modern band, so scoring it there reads
  // every early-Cold-War region as bottom-of-scale.
  const eraGameState = preloaded
    ? preloaded.gameState
    : await (
        await getGameStateCollection(db)
      ).findOne(
        { _id: "current" as GameState["_id"] },
        { projection: { currentYear: 1, currentTurn: 1, startingYear: 1 } }
      );
  const era = {
    countryId,
    year: eraGameState ? (resolveGameYear(eraGameState) ?? null) : null,
  };

  for (const [regionId, regionPlants] of byRegion) {
    // A region with no board reads all three as 0, which is what the legacy
    // branch removed here had already been returning: the store it queried has
    // been empty since every region gained a board.
    const fromBoard = (path: string, band?: typeof era) =>
      political.has(regionId) ? (political.legacyValue(regionId, path, band) ?? 0) : 0;
    const current = {
      // Renewable and carbon are compared against targets in the metric's OWN
      // natural units (a share × 100, an intensity × carbonTargetMax), which do
      // not move with the era - so their `current` must stay on the era-blind
      // band too. Reading these era-aware would be the same mistake in reverse:
      // 1958's renewable band bottoms out at −30%, and a coal plant measured
      // against a negative "current" would read as RAISING renewable share.
      renewable: fromBoard("environment.renewableEnergy"),
      carbon: fromBoard("environment.carbonEmissions"),
      // Reliability is the one target that is band-converted (score to uptime),
      // so it is the one `current` that must use the SAME band. Mixing an
      // era-aware target with an era-blind current makes the gap negative for
      // every mix, and this metric maps 1:1 onto `infrastructure.utilities`,
      // so the channel could only ever drag that family down.
      reliability: fromBoard("infrastructure.powerGridReliability", era),
    };
    const deltas = computeRegionEnergyDeltas(regionPlants, current, era);
    for (const [rawPath, v] of Object.entries(deltas)) {
      if (!v) continue;
      const path = resolveMetricPath(rawPath, metrics);
      (bucket.regional[regionId] ??= {})[path] = (bucket.regional[regionId][path] ?? 0) + v;
    }
  }

  // National budget tilt - fleet upkeep (millions) vs envelope (absolute → millions).
  const agg = aggregateMix(plants);
  const envelope = preloaded
    ? energyEnvelopeFromBudget(preloaded.budget)
    : await resolveEnergyEnvelope(db, countryId);
  const envelopeM = envelope / ENERGY_UPKEEP_UNIT;
  if (envelopeM > 0) {
    const gap = Math.max(-1, Math.min(1, (envelopeM - agg.totalUpkeep) / envelopeM));
    const bpath = resolveMetricPath("governance.budgetBalance", metrics);
    bucket.national[bpath] =
      (bucket.national[bpath] ?? 0) + +(gap * ENERGY_EFFECT.budgetWeight).toFixed(4);
  }
}

function energyEnvelopeFromBudget(budget: Pick<FederalBudget, "gdp"> | null): number {
  if (!budget) return 0;
  const gdp = budget.gdp;
  const slice =
    typeof gdp === "number" && gdp > 0
      ? gdp * ENERGY_ENVELOPE_FALLBACK_GDP_FRACTION * ENERGY_DISCRETIONARY_FRACTION
      : 0;
  return Math.min(
    Math.max(slice, ENERGY_DISCRETIONARY_BASELINE * ENERGY_UPKEEP_UNIT),
    ENERGY_DISCRETIONARY_CAP * ENERGY_UPKEEP_UNIT
  );
}

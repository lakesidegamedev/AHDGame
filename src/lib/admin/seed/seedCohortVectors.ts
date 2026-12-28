import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { GameState } from "@/lib/db/types/gameState";
import type { State } from "@/lib/db/types/state";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { RegionDemographics } from "@/lib/db/types/regionDemographics";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import { cohortAgeShares1991 } from "@/lib/seeds/rules/cohortAgeShares1991";
import { getRegionCensusData } from "@/lib/seeds/regionCensusData";
import { isRpRegionId } from "@/lib/world/rp/rpModeManifest";
import { presetUsesDemographicPaths } from "@/lib/demographics/rules/demographicPaths";
import { synthesizeAgeSexVector } from "@/lib/demographics/seedSynthesis";
import { wholePopulation } from "@/lib/demographics/rules/wholePopulation";
import {
  sexRatioFromVector,
  dependencyRatio,
  workingAgePopulation,
  votingAgePopulation,
} from "@/lib/demographics/cohortVector";
import { statesCollection } from "@/lib/db/repositories/states";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { regionDemographicsCollection } from "@/lib/db/repositories/regionDemographics";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { resolveVotingAgeEligible } from "@/lib/constants/votingAge";
import { resolveWorkingAgeEligible, resolveRetirementAgeEligible } from "@/lib/constants/laborAge";

/**
 * Stand up the per-region single-year age×sex cohort vector (`regionDemographics.ages`)
 * for a freshly seeded or reset world, and stamp seed-time population metrics onto
 * `stateMetrics.population` so the Live Population panel is populated at turn 0.
 *
 * Synthesizes from each region's preset-appropriate census age-shares plus seeded
 * `medianAge`/`birthRate`, using the same SSOT helpers as the turn engine so the
 * seeded stock matches engine output.
 *
 * `apply: false` computes coverage stats without writing. `replace: true` (reset path)
 * also deletes every stock this run did not rebuild, so no prior-world stock survives
 * a reset and overwrites the seeded population.
 */

const DEFAULT_MEDIAN_AGE = 38;
const DEFAULT_BIRTH_RATE = 50; // neutral 0-100 index

// Mirror the metric bounds the turn phase clamps these to (phase.ts METRIC_BOUNDS).
const SEX_RATIO_BOUNDS: readonly [number, number] = [0, 100];
const DEPENDENCY_BOUNDS: readonly [number, number] = [0, 3];
const REALIZED_MIGRATION_BOUNDS: readonly [number, number] = [-10, 10];

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export interface CohortSeedStats {
  covered: number;
  alreadySeeded: number;
  skipped: string[];
  totalPeople: number;
  totalTargetPop: number;
}

interface StateDoc {
  _id: string;
  countryId: CountryId;
  population?: number;
}
interface MetricValue {
  value?: number;
}
interface MetricsDoc {
  _id: string;
  population?: { medianAge?: MetricValue; birthRate?: MetricValue; migrationRate?: MetricValue };
}

export async function seedCohortVectors(
  db: Db,
  preset: string,
  log: (msg: string) => void,
  opts: { apply?: boolean; replace?: boolean; onlyMissing?: boolean } = {}
): Promise<CohortSeedStats> {
  const apply = opts.apply !== false;
  const onlyMissing = opts.onlyMissing === true;
  if (onlyMissing && opts.replace) {
    throw new Error("onlyMissing cannot be combined with replace");
  }

  const [states, metricsDocs, world] = await Promise.all([
    statesCollection<StateDoc>(db)
      .find({}, { projection: { _id: 1, countryId: 1, population: 1 } })
      .toArray(),
    macroMetricsCollection<MetricsDoc>(db)
      .find(
        {},
        {
          projection: {
            _id: 1,
            "population.medianAge": 1,
            "population.birthRate": 1,
            "population.migrationRate": 1,
          },
        }
      )
      .toArray(),
    gameStateCollection<
      GameState & { workingAgeEligible?: number; retirementAgeEligible?: number }
    >(db).findOne(
      { _id: "current" },
      {
        projection: {
          preset: 1,
          votingAgeEligible: 1,
          votingAgeEligibleByCountry: 1,
          workingAgeEligible: 1,
          retirementAgeEligible: 1,
        },
      }
    ),
  ]);
  const eligibility = world?.preset === preset ? world : undefined;
  const workingAge = resolveWorkingAgeEligible(eligibility);
  const retirementAge = resolveRetirementAgeEligible(eligibility);
  const openingYear = Number(preset.slice(0, 4));

  const metricsById = new Map(metricsDocs.map((m) => [String(m._id), m]));
  const realStates = states.filter((s) => !NATIONAL_SCOPE_IDS.has(String(s._id)));

  // RP consolidated regions have their own macro IDs; build their age profile
  // by population-weighting the full-resolution member regions' census.
  const rpAgeByState = new Map<string, Record<string, number>>();
  if (realStates.some((s) => isRpRegionId(String(s._id)))) {
    const { REGION_TABLES } = await import("@/lib/seeds/contract/regionTables");
    for (const state of realStates) {
      const id = String(state._id);
      if (!isRpRegionId(id)) continue;
      const sources =
        REGION_TABLES[state.countryId]?.table[
          preset as keyof (typeof REGION_TABLES)[string]["table"]
        ] ?? [];
      const totals: Record<string, number> = {};
      let weightSum = 0;
      for (const source of sources) {
        const census = getRegionCensusData(state.countryId, String(source._id), preset) as {
          age?: Record<string, number>;
        } | null;
        if (!census?.age) continue;
        const weight =
          typeof source.population === "number" && source.population > 0 ? source.population : 1;
        weightSum += weight;
        for (const [key, value] of Object.entries(census.age)) {
          if (typeof value === "number" && Number.isFinite(value)) {
            totals[key] = (totals[key] ?? 0) + value * weight;
          }
        }
      }
      if (weightSum > 0) {
        rpAgeByState.set(
          id,
          Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, value / weightSum]))
        );
      }
    }
  }
  const existingDemographicIds = onlyMissing
    ? new Set(
        (
          await regionDemographicsCollection<Pick<RegionDemographics, "_id">>(db)
            .find(
              { _id: { $in: realStates.map((state) => String(state._id)) } },
              { projection: { _id: 1 } }
            )
            .toArray()
        ).map((row) => String(row._id))
      )
    : new Set<string>();

  const stats: CohortSeedStats = {
    covered: 0,
    alreadySeeded: 0,
    skipped: [],
    totalPeople: 0,
    totalTargetPop: 0,
  };
  const now = new Date();
  const demoOps: AnyBulkWriteOperation<RegionDemographics>[] = [];
  const coveredIds: string[] = [];
  const metricOps: AnyBulkWriteOperation<StateMetrics>[] = [];
  const stateOps: AnyBulkWriteOperation<State>[] = [];

  for (const state of realStates) {
    const id = String(state._id);
    if (existingDemographicIds.has(id)) {
      stats.alreadySeeded++;
      continue;
    }

    const population = state.population ?? 0;
    // Age-only national proxies are sufficient for stocks. Do not invent the
    // other census dimensions or relabel 1979 census data as 1991 observations.
    const proxyAge = cohortAgeShares1991(state.countryId, id, preset);
    const census = proxyAge ? null : getRegionCensusData(state.countryId, id, preset);
    const age =
      proxyAge ?? rpAgeByState.get(id) ?? (census as { age: Record<string, number> } | null)?.age;
    if (!age || !(population > 0)) {
      stats.skipped.push(
        `${id} (${state.countryId}): ${!(population > 0) ? "no population" : "no census"}`
      );
      continue;
    }

    const metrics = metricsById.get(id);
    const medianAge = metrics?.population?.medianAge?.value ?? DEFAULT_MEDIAN_AGE;
    const birthRate = metrics?.population?.birthRate?.value ?? DEFAULT_BIRTH_RATE;
    const migrationRate = metrics?.population?.migrationRate?.value ?? 0;

    const vector = synthesizeAgeSexVector({
      adultShares: {
        young: age.young ?? 0,
        mid: age.mid ?? 0,
        mature: age.mature ?? 0,
        senior: age.senior ?? 0,
      },
      medianAge,
      birthRate,
      population,
      survivalSeniorTail: presetUsesDemographicPaths(preset),
    });

    // Allocate rounding remainders once across the entire population stock.
    const ages = wholePopulation(vector, population);
    const summed = ages.male.reduce((a, b) => a + b, 0) + ages.female.reduce((a, b) => a + b, 0);

    stats.covered++;
    coveredIds.push(id);
    stats.totalPeople += summed;
    stats.totalTargetPop += population;

    if (apply) {
      demoOps.push({
        updateOne: {
          filter: { _id: id },
          update: onlyMissing
            ? { $setOnInsert: { countryId: state.countryId, ages, lastUpdated: now } }
            : { $set: { countryId: state.countryId, ages, lastUpdated: now } },
          upsert: true,
        },
      });
      // Stamp the derived population metrics from the freshly built (rounded) vector so the
      // panel shows them at turn 0. realizedMigrationRate has no flow yet → seed the
      // configured migrationRate as the turn-0 readout.
      // Dotted paths, deliberately: this must touch only these three metric
      // leaves and leave the rest of the `population` subtree alone.
      if (!onlyMissing) {
        stateOps.push({
          updateOne: {
            filter: { _id: id, countryId: state.countryId },
            update: {
              $set: {
                workingAgePopulation: Math.round(
                  workingAgePopulation(ages, workingAge, retirementAge)
                ),
                votingEligiblePopulation: Math.round(
                  votingAgePopulation(
                    ages,
                    resolveVotingAgeEligible(eligibility, openingYear, state.countryId)
                  )
                ),
                militaryServicePopulation: 0,
              },
            },
          },
        });
        metricOps.push({
          updateOne: {
            filter: { _id: id },
            update: {
              $set: {
                "population.sexRatio.value": clamp(sexRatioFromVector(ages), ...SEX_RATIO_BOUNDS),
                "population.dependencyRatio.value": clamp(
                  dependencyRatio(ages),
                  ...DEPENDENCY_BOUNDS
                ),
                "population.realizedMigrationRate.value": clamp(
                  migrationRate,
                  ...REALIZED_MIGRATION_BOUNDS
                ),
              },
            },
          },
        });
      }
    }
  }

  // The demographic phase writes each cohort total back over states.population,
  // so a region without a stock silently drops out of population evolution and a
  // stale stock from an earlier world replaces the seeded population on turn one.
  // 1991 qualification therefore requires a stock for every populated region.
  if (preset === "1991-default") {
    const missing = stats.skipped.filter((row) => row.endsWith(": no census"));
    if (missing.length > 0) {
      throw new Error(
        `1991 cohort coverage incomplete: ${missing.length} populated region(s) have no ` +
          `dated age profile: ${missing.join(", ")}`
      );
    }
  }

  if (apply && opts.replace) {
    const stale = await regionDemographicsCollection(db).deleteMany({ _id: { $nin: coveredIds } });
    if (stale.deletedCount > 0) log(`Removed ${stale.deletedCount} stale region cohort vectors`);
  }

  if (demoOps.length > 0) {
    await regionDemographicsCollection(db).bulkWrite(demoOps, { ordered: true });
  }
  if (metricOps.length > 0) {
    await macroMetricsCollection(db).bulkWrite(metricOps, { ordered: true });
  }
  if (stateOps.length > 0) {
    await statesCollection(db).bulkWrite(stateOps, { ordered: true });
  }

  log(
    `Seeded ${stats.covered} region cohort vectors (${preset}; ${stats.alreadySeeded} already present; ${stats.skipped.length} skipped)`
  );
  return stats;
}

/**
 * Population flows advance age and sex cohorts, then conserve modeled bilateral migration.
 * runDemographicFlows freezes final vectors, regional totals and population readouts
 * before writing them, so the same world turn resumes without aging or moving people twice.
 */
import { loadPandemicSignal } from "@/lib/livingConflict/pandemicSignal";
import { loadPendingRefugeeReceptions } from "@/lib/livingConflict/refugeeReception";
import { loadPendingConflictCivilianLosses } from "@/lib/livingConflict/civilianLoss";
import { loadPendingCrisisPopulationOrders } from "@/lib/livingConflict/crisisPopulationOutbox";
import { planConflictCivilianLosses } from "@/lib/livingConflict/rules/civilianLoss";
import {
  planRefugeeReceptions,
  servingCohortsForReception,
} from "@/lib/livingConflict/rules/refugeeReception";
import { listBattleDead } from "@/lib/db/collections/battleReports";
import {
  battleDeathsCountedThrough,
  planBattleDeaths,
  uncountedBattleDead,
} from "./rules/battleDeaths";
import { pandemicMortality } from "@/lib/livingConflict/rules/pandemic";
import type { Db } from "mongodb";
import type { State } from "@/lib/db/types/state";
import {
  type StampedTarget,
  freezeAndApplyDemographicFlowPlan,
  resumeDemographicFlowReceipt,
  type DemographicFlowRegionProjection,
} from "./flowJournal";
import { ensureDemographicWorldEpoch } from "./worldEpoch";
import { COUNTY_COUNTRY_IDS } from "@/lib/counties/rules";
import { loadCountyPopulationInputs } from "./countyPlans";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import {
  RESET_V2_COUNTRIES,
  resetSystemVersionsForCountry,
  type ResetV2Readiness,
  type ResetVersionState,
} from "@/lib/resetVersions/rules";
import { dependencyBurden15To64 } from "@/lib/resetMetrics/rules/cohortOpening";
import { realizedTfrFromBirths } from "@/lib/resetMetrics/rules/realizedFertility";
import {
  calibratedMortalityRates,
  demographicRates,
  lifeFromMortalityRates,
  type FertilityBasis,
  type MortalityBasis,
} from "@/lib/resetMetrics/rules/demographicMeasurement";
import { inheritedCalibrationRegion } from "@/lib/resetMetrics/rules/conversionCalibration";
import { loadMetricLawDelivery } from "@/lib/resetMetrics/loadLawDelivery";
import { loadResetPolicyPressure } from "@/lib/resetMetrics/loadPolicyPressure";
import { fertilityPolicyIndex } from "@/lib/resetMetrics/rules/fertilityPolicy";
import {
  mortalityImprovementFactor,
  presetUsesDemographicPaths,
  regionPathTfr,
} from "./rules/demographicPaths";
import { persistAgingCostPressure } from "@/lib/societyPressures/shell";
import { presetUsesSocietyPressures } from "@/lib/societyPressures/preset";
import type { ResetMetricSnapshot } from "@/lib/resetMetrics/rules/snapshot";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { resolveVotingAgeEligible } from "@/lib/constants/votingAge";
import { resolveGameYear } from "@/lib/era/era";
import { resolveWorkingAgeEligible, resolveRetirementAgeEligible } from "@/lib/constants/laborAge";
import type { EmploymentState } from "@/lib/labour/rules/employment";
import {
  totalPopulation,
  votingAgePopulation,
  workingAgePopulation,
  type AgeSexVector,
} from "./cohortVector";
import { advanceCohort, type CohortInputs, type CohortFlowTallies } from "./cohortFlows";
import { derivePopulationMetrics } from "./populationMetrics";
import {
  migrantAgeSexProfile,
  MAX_NET_MIGRATION_PCT_PER_YEAR,
  economicPullFactor,
  applyEconomicPull,
  capNetMigrants,
  netMigrationInflowCap,
  worldMigrationScale,
  ECON_PULL_NEUTRAL,
  labourShortageMigrationBonusPct,
  entryAccessMigrationPct,
  labourMigrationPct,
  LABOUR_MIGRATION_RULES,
} from "./flows/internationalMigration";
import { loadMigrationLawPositions } from "./migrationLaws";
import { planBilateralMigration, transferBilateralCohorts } from "./flows/rules/bilateralMigration";
import { labourMigrationWageFactor } from "@/lib/labour/laborCost";
import { LIFE_EXPECTANCY_MID, PREVENTABLE_MORTALITY_MID } from "./flows/mortality";
import { loadPoliticalMacroInputs } from "@/lib/politicalLegislation/politicalMacroInputs";
import { modulateByPoliticalScore } from "@/lib/politicalLegislation/legacyUnitBands";
import {
  regionAttractiveness,
  computeInternalNetTargets,
  applyInternalMigration,
} from "./flows/internalMigration";
import { planJobsLedMigration, type JobsLedRegionInput } from "./flows/jobsLedMigration";
import { tiltInternationalArrivals } from "./flows/jobsLedArrivals";
import {
  resolveConscriptionPolicy,
  estimateConscriptionEffects,
  type ConscriptionPolicy,
} from "./conscription";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { resetMetricSnapshotsCollection } from "@/lib/db/repositories/resetMetricSnapshots";
import { regionDemographicsCollection } from "@/lib/db/repositories/regionDemographics";
import { climateFeedbackStateCollection } from "@/lib/db/repositories/climateFeedbackState";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { birthRateIndexToTFR } from "./flows/fertility";
import type { LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import {
  buildLawLeversByCountry,
  buildLawLeversByState,
  resolveFamilyLeaveFertilityBoost,
} from "@/lib/turn/corporation/lawLeverLookups";
import {
  climateExposureFromTags,
  internalClimatePushScore,
} from "@/lib/crises/rules/climateEffects";
import { getClimateExposureTags } from "@/lib/crises/regionHazards";

/** Per-region net internal-migration change capped per turn (circuit-breaker). */
const MAX_INTERNAL_CHANGE_FRACTION = 0.05;

/**
 * Replacement TFR anchoring the index→TFR map (from the Task-6 stationarity
 * calibration). Index 50 (neutral `birthRate`) → this TFR → flat population.
 * MUST stay in sync with `cohortFlows.sim.test.ts`'s REPLACEMENT_TFR.
 * Presets on country demography paths (2027) set births from the path
 * instead; see `rules/demographicPaths.ts`.
 */
const REPLACEMENT_TFR = 2.06;

type ResetOpeningSeed = typeof import("@/lib/resetMetrics/openingSeed1991");
let resetCohortOpeningCache: {
  life: ReturnType<ResetOpeningSeed["openingLifeCalibration1991"]>;
  fertility: ReturnType<ResetOpeningSeed["openingFertilityPolicyInputs1991"]>;
  migration: ReturnType<ResetOpeningSeed["openingMigrationPolicyInputs1991"]>;
} | null = null;

async function resetCohortOpeningCalibration() {
  if (resetCohortOpeningCache) return resetCohortOpeningCache;
  const {
    openingLifeCalibration1991,
    openingFertilityPolicyInputs1991,
    openingMigrationPolicyInputs1991,
  } = await import("@/lib/resetMetrics/openingSeed1991");
  return (resetCohortOpeningCache ??= {
    life: openingLifeCalibration1991(),
    fertility: openingFertilityPolicyInputs1991(),
    migration: openingMigrationPolicyInputs1991(),
  });
}

interface MetricsDoc {
  _id: string;
  resetCohortReading?: { fertilityPolicyIndex?: number };
  population?: { birthRate?: { value?: number }; migrationRate?: { value?: number } };
  healthcare?: { lifeExpectancy?: { value?: number }; preventableMortality?: { value?: number } };
  economic?: {
    gdpGrowth?: { value?: number };
    unemploymentRate?: { value?: number };
    potentialGrowth?: { value?: number };
    trendGrowth?: { value?: number };
    medianIncome?: { value?: number };
    costOfLiving?: { value?: number };
    labourWageIndex?: { value?: number };
    labourTightness?: { value?: number };
    laborForce?: { value?: number };
    labourDemand?: { value?: number };
    labourDemandWageIndex?: { value?: number };
  };
  labourEmployment?: EmploymentState;
}

/** Per-region work carried from the local-flow stage into the internal-migration stage. */
interface RegionWork {
  id: string;
  countryId: string;
  before: AgeSexVector;
  vector: AgeSexVector; // intermediate (post-local) → final (post-internal)
  flows: CohortFlowTallies;
  m: MetricsDoc | undefined;
  turnsPerStep: number;
  militaryServicePop: number; // active conscription withdrawal (§4.5)
  servingMaleByAge: readonly number[];
  servingFemaleByAge: readonly number[];
  realizedTfr: number | null;
  periodLifeExpectancy: number | null;
  fertility?: FertilityBasis;
  mortality?: MortalityBasis;
  fertilityPolicyIndex?: number;
}

const val = (x: { value?: number } | undefined, dflt: number): number =>
  typeof x?.value === "number" && Number.isFinite(x.value) ? (x.value as number) : dflt;

const numVal = (x: { value?: number } | undefined): number | null =>
  typeof x?.value === "number" && Number.isFinite(x.value) ? (x.value as number) : null;

const employedOf = (record: EmploymentState | undefined): number | null =>
  record && Number.isFinite(record.corporateEmployed) ? record.corporateEmployed : null;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Surfaced-metric display bounds (mirror of `metricDefinitions.ts` population
 * category). `state.population` is driven by the un-clamped flow; only the
 * surfaced VALUE is clamped so a rare out-of-range region saturates the
 * readout rather than feeding approval scoring. `medianAge` has no bound.
 *
 * The policy `migrationRate` is NOT overwritten: this phase reads it as the
 * international-flow input, and writing the realized rate back would erode
 * the policy signal and feed a clamp into the stock input. The realized rate
 * is surfaced separately as `population.realizedMigrationRate` (excluded from
 * approval scoring) so UI can show realized-vs-policy.
 */
const METRIC_BOUNDS = {
  populationGrowth: [-3, 5],
  sexRatio: [0, 100],
  dependencyRatio: [0, 3],
  demographicDecline: [0, 100],
  // Realized net migration (annualized %); a few % in normal play, bounded so a
  // rare surge saturates the readout rather than dominating a UI axis.
  realizedMigrationRate: [-10, 10],
} as const;

/**
 * Demographic-flows turn phase. Runs AFTER `metricEngine` (reads the `birthRate` /
 * healthcare / `migrationRate` metrics it produces). Advances each region's
 * age×sex vector one turn and persists into three collections:
 *   - the vector            → `regionDemographics`
 *   - `states`: `population` = Σ (SSOT level) + `votingEligiblePopulation` (Σ ages
 *     ≥ votingAgeEligible) + `workingAgePopulation`
 *   - the dynamic metrics    → `macroMetrics.population.*`
 * Skips NATIONAL_SCOPE synthetic docs. Two-stage: (1) per-region LOCAL flows
 * (aging/mortality/fertility/international, from `advanceCohort`), then (2) a
 * per-country INTERNAL migration pass (cross-region, zero-sum, circuit-breaker)
 * over the intermediate vectors; readouts are derived from the FINAL vectors.
 * International net is per-region from its own `migrationRate` metric. EU
 * membership pairs origin and destination demand through conserved age×sex
 * transfers; unmatched demand keeps the rest-of-world cap.
 * Returns the region count + internal-migration circuit-breaker trips.
 */
/**
 * Health boards are refreshed from this phase's own cohort receipts, so a single
 * failed demographic turn leaves them a turn behind and a strict `turn - 1`
 * check would then fail every later turn too. A few turns of lag is accepted so
 * the next successful run republishes receipts and the boards catch up.
 */
const HEALTH_INPUT_MAX_LAG_TURNS = 6;

export async function hasPendingDemographicFlows(
  db: Db,
  worldEpochId: string,
  turn: number
): Promise<boolean> {
  const [receptions, losses, crisis] = await Promise.all([
    loadPendingRefugeeReceptions(db, worldEpochId, turn),
    loadPendingConflictCivilianLosses(db, worldEpochId, turn),
    loadPendingCrisisPopulationOrders(db, worldEpochId, turn),
  ]);
  return (
    receptions.length > 0 ||
    losses.length > 0 ||
    crisis.reception.length > 0 ||
    crisis.civilianLoss.length > 0
  );
}

export interface DemographicFlowLawLevers {
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>;
  lawLeversByState?: ReadonlyMap<string, Partial<LawLevers>>;
}

export async function runDemographicFlows(
  db: Db,
  turn: number,
  suppliedWorldEpochId?: string,
  v2Ready: ResetV2Readiness = RESET_V2_READY,
  cadence = 1,
  scope: "all" | "v2" = "all",
  lawLevers?: DemographicFlowLawLevers
): Promise<{ regionsProcessed: number; circuitBreakerTrips: number }> {
  const worldEpochId = suppliedWorldEpochId ?? (await ensureDemographicWorldEpoch(db));
  // SP5: population/economic inputs live on macroMetrics; the healthcare
  // inputs (lifeExpectancy/preventableMortality) stay political - present for
  // non-playables on stateMetrics, absent for playables, which now resolve them
  // from the political board instead of falling to the neutral constants
  // (Bridge A, below). Both halves are projected identically and merged.
  const METRICS_PROJECTION = {
    populationFlowStamp: 1,
    "population.birthRate.value": 1,
    "resetCohortReading.fertilityPolicyIndex": 1,
    "population.migrationRate.value": 1,
    "healthcare.lifeExpectancy.value": 1,
    "healthcare.preventableMortality.value": 1,
    "economic.gdpGrowth.value": 1,
    "economic.unemploymentRate.value": 1,
    "economic.potentialGrowth.value": 1,
    "economic.trendGrowth.value": 1,
    "economic.medianIncome.value": 1,
    "economic.costOfLiving.value": 1,
    "economic.labourWageIndex.value": 1,
    "economic.labourTightness.value": 1,
    "economic.laborForce.value": 1,
    "economic.labourDemand.value": 1,
    "economic.labourDemandWageIndex.value": 1,
    labourEmployment: 1,
  } as Record<string, 1>;
  const gameStatePromise = gameStateCollection(db).findOne<
    {
      worldEpochId?: string;
      votingAgeEligible?: number;
      votingAgeEligibleByCountry?: Partial<Record<string, number>>;
      workingAgeEligible?: number;
      retirementAgeEligible?: number;
      currentYear?: number;
      currentTurn?: number;
      startingYear?: number;
      conscription?: Record<string, Partial<ConscriptionPolicy>>;
      preset?: string;
    } & ResetVersionState
  >(
    { _id: "current" },
    {
      projection: {
        worldEpochId: 1,
        votingAgeEligible: 1,
        votingAgeEligibleByCountry: 1,
        workingAgeEligible: 1,
        retirementAgeEligible: 1,
        currentYear: 1,
        currentTurn: 1,
        startingYear: 1,
        conscription: 1,
        preset: 1,
        resetWorldId: 1,
        resetVersionSeeds: 1,
        metricsSystemVersion: 1,
      },
    }
  );
  const prior = await resumeDemographicFlowReceipt(db, worldEpochId, turn, gameStatePromise);
  if (prior) return prior;
  // A missing receipt is safe to replan only when this marker proves the
  // interrupted phase used freeze-before-write rather than the legacy path.
  const attempt = await gameStateCollection(db).updateOne(
    { _id: "current", worldEpochId },
    { $set: { demographicFlowAttempt: { worldEpochId, turn } } }
  );
  if (attempt.matchedCount !== 1)
    throw new Error("Population world identity changed before planning");
  const scopedGameState = scope === "v2" ? await gameStatePromise : null;
  const scopedCountries =
    scope === "v2"
      ? new Set(
          RESET_V2_COUNTRIES.filter(
            (countryId) =>
              resetSystemVersionsForCountry(scopedGameState, v2Ready, countryId).metrics === "v2"
          )
        )
      : null;
  const countryFilter = scopedCountries ? { countryId: { $in: [...scopedCountries] } } : {};
  const demosPromise = regionDemographicsCollection(db)
    .find(countryFilter, {
      batchSize: 2_000,
      projection: { countryId: 1, ages: 1, populationFlowStamp: 1 },
    })
    .toArray();
  const macroMetricsPromise = scopedCountries
    ? demosPromise.then((rows) =>
        macroMetricsCollection<MetricsDoc>(db)
          .find(
            {
              $or: [countryFilter, { _id: { $in: rows.map((row) => row._id) } }],
            },
            { batchSize: 2_000 }
          )
          .project<MetricsDoc>(METRICS_PROJECTION)
          .toArray()
      )
    : macroMetricsCollection<MetricsDoc>(db)
        .find({}, { batchSize: 2_000 })
        .project<MetricsDoc>(METRICS_PROJECTION)
        .toArray();
  const v2SetupPromise = gameStatePromise.then((gs) => {
    const v2Set =
      scopedCountries ??
      new Set(
        RESET_V2_COUNTRIES.filter(
          (countryId) => resetSystemVersionsForCountry(gs, v2Ready, countryId).metrics === "v2"
        )
      );
    if (v2Set.size === 0 || typeof gs?.resetWorldId !== "string" || !gs.resetWorldId) {
      return null;
    }
    const worldId = gs.resetWorldId;
    const v2List = [...v2Set];
    const healthBoardsQuery = resetMetricSnapshotsCollection<ResetMetricSnapshot>(db)
      .find(
        { worldId, scope: "regional", countryId: { $in: v2List } },
        {
          projection: {
            _id: 1,
            worldId: 1,
            countryId: 1,
            regionId: 1,
            asOfTurn: 1,
            "observations.19.value": 1,
            "openingValues.19": 1,
            "history.19": { $slice: 1 },
            scope: 1,
            modeledOpening: 1,
          },
        }
      )
      .toArray();
    return {
      worldId,
      v2List,
      openingPromise: resetCohortOpeningCalibration(),
      lawsPromise: loadMigrationLawPositions(db, worldId, v2List),
      healthBoardsQuery,
    };
  });
  const climatePressurePromise = Promise.resolve()
    .then(() =>
      climateFeedbackStateCollection<{ _id: string; pressure?: number }>(db).findOne?.({
        _id: "world",
      })
    )
    .then((row) =>
      typeof row?.pressure === "number" && Number.isFinite(row.pressure) ? row.pressure : 0
    )
    .catch(() => 0);
  const federalLawLeversPromise: Promise<ReadonlyMap<string, Partial<LawLevers>>> = lawLevers
    ? Promise.resolve(lawLevers.lawLeversByCountry ?? new Map<string, Partial<LawLevers>>())
    : Promise.resolve()
        .then(() =>
          federalBudgetCollection(db)
            .find(countryFilter, { projection: { countryId: 1, lawLevers: 1 } })
            .toArray()
        )
        .then((rows) => buildLawLeversByCountry(rows))
        .catch(() => new Map<string, Partial<LawLevers>>());
  const stateLawLeversPromise: Promise<ReadonlyMap<string, Partial<LawLevers>>> = lawLevers
    ? Promise.resolve(lawLevers.lawLeversByState ?? new Map<string, Partial<LawLevers>>())
    : Promise.resolve()
        .then(() =>
          stateBudgetsCollection(db)
            .find(countryFilter, { projection: { _id: 1, stateId: 1, lawLevers: 1 } })
            .toArray()
        )
        .then((rows) => buildLawLeversByState(rows))
        .catch(() => new Map<string, Partial<LawLevers>>());

  const [
    demos,
    states,
    macroMetrics,
    gameState,
    politicalInputs,
    euMemberships,
    pandemic,
    conflictReceptions,
    conflictLosses,
    crisisOrders,
    countySnapshots,
    v2Setup,
    climatePressure,
    lawLeversByCountry,
    lawLeversByState,
  ] = await Promise.all([
    demosPromise,
    statesCollection(db)
      .find<Pick<State, "_id" | "countryId" | "population"> & StampedTarget>(countryFilter, {
        batchSize: 2_000,
        projection: { countryId: 1, population: 1, populationFlowStamp: 1 },
      })
      .toArray(),
    macroMetricsPromise,
    gameStatePromise,
    // Bridge A supplies the healthcare.* mortality inputs. The macro read
    // above carries no political values, so without this every region would
    // share one mortality curve.
    scope === "v2"
      ? Promise.resolve({ score: () => null, legacyUnit: () => null })
      : loadPoliticalMacroInputs(db, turn),
    organizationMembershipsCollection(db)
      .find({ organizationId: "EU" }, { projection: { countryId: 1, status: 1 } })
      .toArray(),
    loadPandemicSignal(db),
    loadPendingRefugeeReceptions(db, worldEpochId, turn),
    loadPendingConflictCivilianLosses(db, worldEpochId, turn),
    loadPendingCrisisPopulationOrders(db, worldEpochId, turn),
    !scopedCountries ||
    COUNTY_COUNTRY_IDS.some((id) => (scopedCountries as ReadonlySet<string>).has(id))
      ? loadCountyPopulationInputs(db)
      : [],
    v2SetupPromise,
    climatePressurePromise,
    federalLawLeversPromise,
    stateLawLeversPromise,
  ]);
  const receptionOrders = [...conflictReceptions, ...crisisOrders.reception];
  const civilianLossOrders = [...conflictLosses, ...crisisOrders.civilianLoss];

  // Configurable age thresholds (defaults 18 / 18 / 64; future laws write gameState).
  // Voting age is resolved per country because electoral-law enactment writes the
  // country map. Countries without a law still use the year fallback: 21 before
  // the 26th Amendment, 18 afterward.
  const gameYear = gameState ? resolveGameYear(gameState) : null;
  const votingAgeFor = (countryId: string) =>
    resolveVotingAgeEligible(gameState ?? undefined, gameYear, countryId);
  const workLo = resolveWorkingAgeEligible(gameState ?? undefined);
  const workHi = resolveRetirementAgeEligible(gameState ?? undefined);
  const stateById = new Map(states.map((s) => [s._id, s]));
  const v2Countries =
    scopedCountries ??
    new Set(
      RESET_V2_COUNTRIES.filter(
        (countryId) => resetSystemVersionsForCountry(gameState, v2Ready, countryId).metrics === "v2"
      )
    );
  const metricsById = new Map<string, MetricsDoc>(macroMetrics.map((m) => [m._id, m]));
  const real = demos.filter(
    (d) =>
      !NATIONAL_SCOPE_IDS.has(d._id) &&
      (scope === "all" || v2Countries.has(d.countryId as "US" | "UK" | "JP"))
  );
  if (real.length === 0) return { regionsProcessed: 0, circuitBreakerTrips: 0 };

  const v2HealthByRegion = new Map<string, ResetMetricSnapshot>();
  let v2Opening: Awaited<ReturnType<typeof resetCohortOpeningCalibration>> | undefined;
  let migrationLaws: Awaited<ReturnType<typeof loadMigrationLawPositions>> | undefined;
  let fertilityPressure = new Map<string, Record<string, number>>();
  if (v2Countries.size > 0) {
    if (!v2Setup) throw new Error("V2 cohorts lack their reset world identity");
    const { worldId, v2List, openingPromise, lawsPromise, healthBoardsQuery } = v2Setup;
    // Deliver this turn's paid laws against the lagged health observations.
    const lawDelivery = loadMetricLawDelivery(db, {
      worldId,
      turn,
      countryIds: v2List,
      regions: real.filter(({ countryId }) => v2Countries.has(countryId as "US" | "UK" | "JP")),
    });
    const [opening, laws, healthBoards, pressure] = await Promise.all([
      openingPromise,
      lawsPromise,
      healthBoardsQuery,
      Promise.all([healthBoardsQuery, lawDelivery]).then(([boards, laws]) =>
        loadResetPolicyPressure(db, { worldId, boards, turn, laws })
      ),
    ]);
    fertilityPressure = pressure;
    v2Opening = opening;
    migrationLaws = laws;
    for (const board of healthBoards) {
      if (v2HealthByRegion.has(board._id))
        throw new Error(`Duplicate v2 health board ${board._id}`);
      v2HealthByRegion.set(board._id, board);
    }
    for (const demo of real) {
      if (!v2Countries.has(demo.countryId as "US" | "UK" | "JP")) continue;
      const board = v2HealthByRegion.get(`${demo.countryId}:${demo._id}`);
      const preventable = board?.observations?.["19"]?.value;
      if (
        board?.countryId !== demo.countryId ||
        board.regionId !== demo._id ||
        board.worldId !== worldId ||
        typeof board.asOfTurn !== "number" ||
        board.asOfTurn > turn - 1 ||
        board.asOfTurn < turn - 1 - HEALTH_INPUT_MAX_LAG_TURNS ||
        typeof preventable !== "number" ||
        !Number.isFinite(preventable) ||
        !(() => {
          const ref = inheritedCalibrationRegion(demo.countryId, demo._id);
          return board?.modeledOpening
            ? board.modeledOpening.life
            : v2Opening!.life[ref.countryId as "US" | "UK" | "JP" | "IE"]?.[ref.regionId];
        })()
      ) {
        throw new Error(`V2 cohorts lack current health inputs for ${demo.countryId}:${demo._id}`);
      }
    }
  }

  // ── Stage 1: per-region LOCAL flows (aging/mortality/fertility/international) ──
  // Pass 1a: compute each region's net international migration (policy %, economic
  // pull, then per-region cap) and gather inputs. We need every region's net before
  // advancing any cohort so the global conservation bound (1b) can see the whole bloc.
  interface RegionPrep {
    demo: (typeof real)[number];
    before: AgeSexVector;
    m: ReturnType<typeof metricsById.get>;
    countryId: string;
    cappedNet: number;
    /** Region population this step (people); feeds the arrival tilt. */
    population: number;
    /** Per-turn inflow ceiling (people) the arrival tilt must respect. */
    inflowCap: number;
    turnsPerStep: number;
    conscription: ReturnType<typeof estimateConscriptionEffects>;
    conscriptionPolicy: ConscriptionPolicy;
  }
  const preps: RegionPrep[] = [];
  let blocPop = 0;
  let blocTurnExposure = 0;
  for (const demo of real) {
    const lastFlowTurn = (demo as typeof demo & { populationFlowStamp?: { turn?: number } })
      .populationFlowStamp?.turn;
    const elapsedTurns =
      lastFlowTurn === undefined ? 1 : Math.max(1, Math.min(cadence, turn - lastFlowTurn));
    const turnsPerStep = TURNS_PER_YEAR / elapsedTurns;
    const before = demo.ages as AgeSexVector;
    const state = stateById.get(demo._id);
    const m = metricsById.get(demo._id);
    const popNow = state?.population ?? totalPopulation(before);
    blocPop += popNow;
    blocTurnExposure += popNow * elapsedTurns;

    // Per-region international net from its migrationRate metric (annual % → per-turn migrants),
    // then scaled by ECONOMIC PULL: a stronger regional economy attracts
    // more foreign migrants (and a weaker one sheds more). Sign-aware + policy-gated; a neutral
    // economy / missing metrics → ×1.0 (parity). Capped per-region at ±MAX%/yr
    // AFTER the pull so a high-growth boom can't push net past the ceiling.
    // Bridge A - same shape as birthRate: the seeded rate is authored per
    // region. For legacy countries society.integration shifts it ±1.5 annual
    // percentage points at the board extremes, unchanged at 50. Playables read
    // the enacted migration laws below instead.
    const useResetMetrics = v2Countries.has(demo.countryId as "US" | "UK" | "JP");
    const seededMigrationPct = useResetMetrics
      ? (() => {
          const ref = inheritedCalibrationRegion(demo.countryId, demo._id);
          const model = v2HealthByRegion.get(`${demo.countryId}:${demo._id}`)?.modeledOpening;
          if (model) return model.migrationRate;
          return v2Opening!.migration[ref.countryId as "US" | "UK" | "JP" | "IE"]?.[ref.regionId];
        })()
      : val(m?.population?.migrationRate, 0);
    if (seededMigrationPct === undefined) {
      throw new Error(
        `V2 cohorts lack a 1991 migration policy input for ${demo.countryId}:${demo._id}`
      );
    }
    const integrationScore = useResetMetrics
      ? null
      : politicalInputs.score(demo._id, "society.integration");
    // V2 playables: the enacted Entry and residence law scales the policy
    // inflow and the Labour migration law sets work-visa intake for jobs the
    // state cannot staff. V1 keeps its legacy shortage pull.
    const lawPositions = useResetMetrics ? migrationLaws?.get(demo.countryId) : undefined;
    const migrationRatePct = useResetMetrics
      ? entryAccessMigrationPct(seededMigrationPct, lawPositions?.entry)
      : integrationScore == null
        ? seededMigrationPct
        : modulateByPoliticalScore(seededMigrationPct, integrationScore, 1.5);
    const labourVisaPct = useResetMetrics
      ? labourMigrationPct(
          lawPositions?.labour,
          val(m?.economic?.labourTightness, 0),
          val(m?.economic?.labourWageIndex, 1),
          migrationRatePct
        )
      : migrationRatePct > 0
        ? labourShortageMigrationBonusPct(
            val(m?.economic?.labourTightness, 0),
            val(m?.economic?.labourWageIndex, 1)
          )
        : 0;
    const baseNet = (((migrationRatePct + labourVisaPct) / 100) * popNow) / turnsPerStep;
    const gdpGrowthVal = val(m?.economic?.gdpGrowth, ECON_PULL_NEUTRAL.gdpGrowth);
    let econPull = economicPullFactor({
      gdpGrowth: gdpGrowthVal,
      unemployment: val(m?.economic?.unemploymentRate, ECON_PULL_NEUTRAL.unemployment),
      // Pull on growth vs the region's own measured trend (metricEngine/
      // outputTrend.ts; the engine writes it already blended from the legacy
      // potential across the cutover), so steady growth is migration-neutral.
      // Older docs without it use potential; with neither, THIS region's
      // gdpGrowth → gap 0 → pull 1 (parity), not the legacy 2.5-anchored pull.
      potential: val(m?.economic?.trendGrowth, val(m?.economic?.potentialGrowth, gdpGrowthVal)),
    });
    // Labour to macro: a region whose labour system pushed wages above
    // baseline attracts more migrants; below, fewer. Bounded so it modulates,
    // not dominates, the output-gap pull. Index 1.0 gives x1.0.
    const wageFactor = labourMigrationWageFactor(val(m?.economic?.labourWageIndex, 1));
    econPull = Math.max(0.5, Math.min(1.5, econPull * wageFactor));
    // Only the open labour-migration rows lift the ceiling; every other
    // setting keeps the general cap exactly as before.
    const visaHeadroomPct =
      useResetMetrics &&
      LABOUR_MIGRATION_RULES[lawPositions?.labour ?? "center"].recruitsIntoEmigration
        ? labourVisaPct
        : 0;
    const cappedNet = capNetMigrants(
      applyEconomicPull(baseNet, econPull),
      popNow,
      turnsPerStep,
      visaHeadroomPct
    );

    // Conscription (§4.5): resolve the country's policy and withdraw the serving
    // slice - serving women leave the childbearing pool (fertility ↓); the total
    // is exposed as militaryServicePopulation for the P1c labor subtraction.
    const policy = resolveConscriptionPolicy(
      demo.countryId,
      gameState?.conscription?.[demo.countryId]
    );
    const conscription = estimateConscriptionEffects(policy, before);

    preps.push({
      demo,
      before,
      m,
      countryId: demo.countryId,
      cappedNet,
      population: popNow,
      inflowCap: netMigrationInflowCap(popNow, turnsPerStep, visaHeadroomPct),
      turnsPerStep,
      conscription,
      conscriptionPolicy: policy,
    });
  }

  // ── Pass 1a-arrivals: tilt where each country's international arrivals settle ──
  // The nets above were sized per region by policy, laws and each regional
  // economy. This pass only redistributes a country's POSITIVE intake toward
  // regions whose employers are short-staffed and pay above the country's
  // going rate — the same gate as the Stage 2 jobs-led flow — so arrivals
  // follow the jobs. The national intake is conserved exactly, each region
  // stays inside its own inflow cap, regions taking no migrants keep taking
  // none (policy remains the master gate), and emigrating regions are
  // untouched: nothing here moves residents between regions.
  const prepsByCountry = new Map<string, RegionPrep[]>();
  for (const prep of preps) {
    const list = prepsByCountry.get(prep.countryId) ?? [];
    list.push(prep);
    prepsByCountry.set(prep.countryId, list);
  }
  for (const countryPreps of prepsByCountry.values()) {
    const tilted = tiltInternationalArrivals(
      countryPreps.map((p): JobsLedRegionInput => ({
        id: p.demo._id,
        population: p.population,
        laborForce: numVal(p.m?.economic?.laborForce),
        labourDemand: numVal(p.m?.economic?.labourDemand),
        demandWageIndex: numVal(p.m?.economic?.labourDemandWageIndex),
        corporateEmployed: employedOf(p.m?.labourEmployment),
        employment: p.m?.labourEmployment ?? null,
        unemploymentRate: numVal(p.m?.economic?.unemploymentRate),
      })),
      countryPreps.map((p) => ({
        id: p.demo._id,
        netMigrants: p.cappedNet,
        inflowCap: p.inflowCap,
      }))
    );
    for (const p of countryPreps) p.cappedNet = tilted.get(p.demo._id) ?? p.cappedNet;
  }

  // Member free movement pairs a modeled origin with a modeled destination.
  // Residual net demand retains the existing rest-of-world circuit breaker.
  const memberIds = new Set(
    euMemberships
      .filter((member) => member.status === "active" || member.status === "founding")
      .map((member) => member.countryId)
  );
  const memberPopulation = new Map<string, number>();
  for (const prep of preps) {
    if (!memberIds.has(prep.countryId)) continue;
    memberPopulation.set(
      prep.countryId,
      (memberPopulation.get(prep.countryId) ?? 0) +
        (stateById.get(prep.demo._id)?.population ?? totalPopulation(prep.before))
    );
  }
  const memberCountries = [...memberPopulation.keys()].sort();
  const stepByCountry = new Map(preps.map((prep) => [prep.countryId, prep.turnsPerStep]));
  const migrationPlan = planBilateralMigration(
    preps.map((prep) => ({
      regionId: prep.demo._id,
      countryId: prep.countryId,
      netPeople: prep.cappedNet,
    })),
    memberCountries.flatMap((originCountryId) =>
      memberCountries
        .filter((destinationCountryId) => destinationCountryId !== originCountryId)
        .map((destinationCountryId) => ({
          originCountryId,
          destinationCountryId,
          capacityPeople:
            (Math.min(
              memberPopulation.get(originCountryId)!,
              memberPopulation.get(destinationCountryId)!
            ) *
              MAX_NET_MIGRATION_PCT_PER_YEAR) /
            (100 *
              Math.max(
                stepByCountry.get(originCountryId) ?? TURNS_PER_YEAR,
                stepByCountry.get(destinationCountryId) ?? TURNS_PER_YEAR
              )),
        }))
    )
  );
  const migrationScale = worldMigrationScale(
    Object.values(migrationPlan.unmatchedByRegion),
    blocTurnExposure || blocPop,
    TURNS_PER_YEAR
  );

  // Country demography paths (2027 world): the national TFR follows the
  // country path and each region keeps its seeded spread around the
  // population-weighted country mean of the seeded birthRate index.
  const usePaths = presetUsesDemographicPaths(gameState?.preset) && gameYear !== null;
  const countryMeanBirthIndex = new Map<string, number>();
  if (usePaths) {
    const sums = new Map<string, { weighted: number; pop: number }>();
    for (const p of preps) {
      if (v2Countries.has(p.countryId as "US" | "UK" | "JP")) continue;
      const pop = totalPopulation(p.before);
      const acc = sums.get(p.countryId) ?? { weighted: 0, pop: 0 };
      acc.weighted += val(p.m?.population?.birthRate, 50) * pop;
      acc.pop += pop;
      sums.set(p.countryId, acc);
    }
    for (const [countryId, acc] of sums)
      countryMeanBirthIndex.set(countryId, acc.pop > 0 ? acc.weighted / acc.pop : 50);
  }

  // Pass 1c: advance each cohort with the bounded net.
  const works: RegionWork[] = [];
  for (const p of preps) {
    const turnsPerStep = p.turnsPerStep;
    const unmatched = migrationPlan.unmatchedByRegion[p.demo._id] ?? p.cappedNet;
    const netInternationalMigrants = unmatched >= 0 ? unmatched * migrationScale : unmatched;
    // Bridge A - mortality is SUBSTITUTED: healthcare.* is absent for playable
    // regions, so without this every playable country shares one curve.
    const politicalLife = politicalInputs.legacyUnit(p.demo._id, "healthcare.lifeExpectancy");
    const politicalPrev = politicalInputs.legacyUnit(p.demo._id, "healthcare.preventableMortality");
    // Fertility is MODULATED, not substituted: population.birthRate EXISTS on
    // macroMetrics with an authored regional seed, but no law moves it for
    // playables. Keep the seed as the base so authored regional character
    // survives; ±25 index points at the board extremes, unchanged at 50.
    const useResetMetrics = v2Countries.has(p.countryId as "US" | "UK" | "JP");
    const calibration = inheritedCalibrationRegion(p.countryId, p.demo._id);
    const seededBirthRate = useResetMetrics
      ? v2HealthByRegion.get(`${p.countryId}:${p.demo._id}`)?.modeledOpening
        ? v2HealthByRegion.get(`${p.countryId}:${p.demo._id}`)!.modeledOpening!.birthRateIndex
        : v2Opening!.fertility[calibration.countryId as "US" | "UK" | "JP" | "IE"]?.[
            calibration.regionId
          ]
      : val(p.m?.population?.birthRate, 50);
    if (seededBirthRate === undefined) {
      throw new Error(
        `V2 cohorts lack a 1991 fertility policy input for ${p.countryId}:${p.demo._id}`
      );
    }
    const demographyScore = useResetMetrics
      ? null
      : politicalInputs.score(p.demo._id, "society.demography");
    const familyLeaveBoost = resolveFamilyLeaveFertilityBoost(
      lawLeversByCountry.get(p.countryId),
      lawLeversByState.get(p.demo._id)
    );
    const birthRateIndex = useResetMetrics
      ? fertilityPolicyIndex(
          seededBirthRate,
          p.m?.resetCohortReading?.fertilityPolicyIndex,
          fertilityPressure.get(`${p.countryId}:${p.demo._id}`)?.["55"] ?? 0,
          REPLACEMENT_TFR,
          undefined,
          familyLeaveBoost
        )
      : demographyScore == null
        ? seededBirthRate
        : modulateByPoliticalScore(seededBirthRate, demographyScore, 25);

    const inputs: CohortInputs = {
      replacementTFR: REPLACEMENT_TFR,
      excessMortalityAnnual: pandemicMortality(pandemic, p.countryId),
      birthRateIndex,
      healthcare: useResetMetrics
        ? {
            lifeExpectancy: (
              v2HealthByRegion.get(`${p.countryId}:${p.demo._id}`)?.modeledOpening?.life ??
              v2Opening!.life[calibration.countryId as "US" | "UK" | "JP" | "IE"]![
                calibration.regionId
              ]!
            ).openingYears,
            preventableMortality: v2HealthByRegion.get(`${p.countryId}:${p.demo._id}`)!
              .observations["19"]!.value!,
          }
        : {
            // Real-unit neutral defaults (years / per-100k) - the 0-100/centered-50
            // defaults mis-fed healthcareMortalityModifier (P2b Task 0a).
            lifeExpectancy:
              politicalLife ?? val(p.m?.healthcare?.lifeExpectancy, LIFE_EXPECTANCY_MID),
            preventableMortality:
              politicalPrev ??
              val(p.m?.healthcare?.preventableMortality, PREVENTABLE_MORTALITY_MID),
          },
      netInternationalMigrants,
      migrantShareMale: 0.5,
      servingFemaleByAge: p.conscription.servingFemaleByAge,
    };
    if (usePaths && !useResetMetrics) {
      const pathTfr = regionPathTfr({
        countryId: p.countryId,
        year: gameYear!,
        demographyScore,
        regionIndex: seededBirthRate,
        countryMeanIndex: countryMeanBirthIndex.get(p.countryId) ?? seededBirthRate,
      });
      inputs.fertilityRate =
        familyLeaveBoost === 0 ? pathTfr : Math.max(0.5, pathTfr + familyLeaveBoost);
      inputs.mortalityImprovement = mortalityImprovementFactor(p.countryId, gameYear!);
    } else if (!useResetMetrics && familyLeaveBoost !== 0) {
      inputs.fertilityRate = Math.max(
        0.4 * REPLACEMENT_TFR,
        birthRateIndexToTFR(birthRateIndex, REPLACEMENT_TFR) + familyLeaveBoost
      );
    }
    if (useResetMetrics) {
      const board = v2HealthByRegion.get(`${p.countryId}:${p.demo._id}`)!;
      const reference =
        board.modeledOpening?.life ??
        v2Opening!.life[calibration.countryId as "US" | "UK" | "JP" | "IE"]![calibration.regionId]!;
      const openingPreventable = board.openingValues?.["19"] ?? board.history?.["19"]?.[0]?.value;
      if (typeof openingPreventable !== "number")
        throw new Error(`Missing mortality baseline ${board._id}`);
      inputs.mortalityRates = calibratedMortalityRates({
        openingYears: reference.openingYears,
        openingPreventable,
        currentPreventable: board.observations["19"]!.value!,
      });
    }

    const { vector, flows, fertility, mortality } = advanceCohort(
      p.before,
      inputs,
      turn,
      turnsPerStep
    );
    const serving =
      receptionOrders.length || civilianLossOrders.length
        ? servingCohortsForReception(
            vector,
            p.conscriptionPolicy.eligibleBand,
            p.conscription.servingMale,
            p.conscription.servingFemale
          )
        : { male: [], female: [] };
    works.push({
      id: p.demo._id,
      countryId: p.countryId,
      before: p.before,
      vector,
      flows,
      m: p.m,
      turnsPerStep,
      militaryServicePop: p.conscription.activeServingPop,
      servingMaleByAge: serving.male,
      servingFemaleByAge: serving.female,
      realizedTfr: v2Countries.has(p.countryId as "US" | "UK" | "JP")
        ? (demographicRates([fertility]) ??
          realizedTfrFromBirths(p.before, flows.births, turnsPerStep))
        : null,
      periodLifeExpectancy: v2Countries.has(p.countryId as "US" | "UK" | "JP")
        ? (demographicRates([mortality]) ?? lifeFromMortalityRates(inputs.mortalityRates!))
        : null,
      ...(useResetMetrics ? { fertility, mortality, fertilityPolicyIndex: birthRateIndex } : {}),
    });
  }

  // Paired country flows transfer identical age and sex cells, preserving modeled population.
  const profile = migrantAgeSexProfile(0.5);
  const workById = new Map(works.map((work) => [work.id, work]));
  for (const route of migrationPlan.routes) {
    const origin = workById.get(route.originRegionId);
    const destination = workById.get(route.destinationRegionId);
    if (!origin || !destination) continue;
    const moved = transferBilateralCohorts(
      origin.vector,
      destination.vector,
      route.people,
      profile
    );
    origin.vector = moved.origin;
    destination.vector = moved.destination;
    origin.flows.netMigration -= moved.moved;
    destination.flows.netMigration += moved.moved;
  }

  const civilianLosses: ReturnType<typeof planConflictCivilianLosses> = civilianLossOrders.length
    ? planConflictCivilianLosses(
        civilianLossOrders,
        works.map((work) => ({
          regionId: work.id,
          countryId: stateById.get(work.id)?.countryId ?? work.countryId,
          vector: work.vector,
          servingMaleByAge: work.servingMaleByAge,
          servingFemaleByAge: work.servingFemaleByAge,
        })),
        turn,
        worldEpochId
      )
    : { regions: [], results: [], deathsByRegion: {} };
  for (const region of civilianLosses.regions) {
    const work = workById.get(region.regionId)!;
    work.vector = region.vector;
    work.flows.deaths += civilianLosses.deathsByRegion[region.regionId] ?? 0;
  }

  const receptions: ReturnType<typeof planRefugeeReceptions> = receptionOrders.length
    ? planRefugeeReceptions(
        receptionOrders,
        works.map((work) => ({
          regionId: work.id,
          countryId: stateById.get(work.id)?.countryId ?? work.countryId,
          vector: work.vector,
          remainingMigrationCapacity: Math.max(
            0,
            capNetMigrants(Number.MAX_VALUE, totalPopulation(work.before), work.turnsPerStep) -
              Math.abs(work.flows.netMigration)
          ),
          servingMaleByAge: work.servingMaleByAge,
          servingFemaleByAge: work.servingFemaleByAge,
        })),
        turn,
        worldEpochId
      )
    : { regions: [], results: [], netByRegion: {} };
  for (const region of receptions.regions) {
    const work = workById.get(region.regionId)!;
    work.vector = region.vector;
    work.flows.netMigration += receptions.netByRegion[region.regionId] ?? 0;
  }

  // Battles are fought earlier in this same turn. Counting from each country's last
  // population stamp charges every battle once, even when this step skips turns.
  const sovereignOf = (regionId: string, fallback: string) =>
    stateById.get(regionId)?.countryId ?? fallback;
  const countedThrough = battleDeathsCountedThrough(
    real.map((demo) => ({
      countryId: sovereignOf(demo._id, demo.countryId),
      stamp: (demo as typeof demo & StampedTarget).populationFlowStamp,
    })),
    turn,
    worldEpochId
  );
  const battleDeaths = planBattleDeaths(
    uncountedBattleDead(
      await listBattleDead(db, Math.min(...countedThrough.values()), turn),
      countedThrough,
      turn
    ),
    preps.map((prep) => ({
      regionId: prep.demo._id,
      countryId: sovereignOf(prep.demo._id, prep.countryId),
      vector: workById.get(prep.demo._id)!.vector,
      sexEnabled: prep.conscriptionPolicy.sexEnabled,
    }))
  );
  for (const [regionId, vector] of battleDeaths.vectors) {
    const work = workById.get(regionId)!;
    work.vector = vector;
    work.flows.deaths += battleDeaths.deathsByRegion[regionId] ?? 0;
  }

  // ── Stage 2: per-country INTERNAL migration (cross-region, zero-sum, N1/F-B) ──
  let circuitBreakerTrips = 0;
  const jobsLedNetByRegion = new Map<string, number>();
  const byCountry = new Map<string, RegionWork[]>();
  for (const w of works) {
    const list = byCountry.get(w.countryId) ?? [];
    list.push(w);
    byCountry.set(w.countryId, list);
  }
  for (const countryWorks of byCountry.values()) {
    if (countryWorks.length < 2) continue; // no peers to reallocate between
    const incomes = countryWorks.map((w) => val(w.m?.economic?.medianIncome, 50000));
    const avgIncome = incomes.reduce((s, x) => s + x, 0) / incomes.length;
    const attract = new Map(
      countryWorks.map((w) => [
        w.id,
        regionAttractiveness(
          {
            gdpGrowth: val(w.m?.economic?.gdpGrowth, 2.5),
            unemployment: val(w.m?.economic?.unemploymentRate, 5),
            medianIncome: val(w.m?.economic?.medianIncome, 50000),
            costOfLiving: val(w.m?.economic?.costOfLiving, 100),
            labourTightness: val(w.m?.economic?.labourTightness, 0),
            labourWageIndex: val(w.m?.economic?.labourWageIndex, 1),
            climatePenalty:
              climatePressure > 0.25
                ? internalClimatePushScore(
                    climatePressure,
                    climateExposureFromTags(
                      getClimateExposureTags(w.countryId as State["countryId"], w.id)
                    )
                  )
                : 0,
          },
          avgIncome
        ),
      ])
    );
    const pop = new Map(countryWorks.map((w) => [w.id, totalPopulation(w.vector)]));
    const targets = computeInternalNetTargets(attract, pop, countryWorks[0].turnsPerStep);
    const vectorsMap = new Map(countryWorks.map((w) => [w.id, w.vector]));
    const { vectors: finalVectors, circuitBreakerTrips: trips } = applyInternalMigration(
      vectorsMap,
      targets,
      profile,
      MAX_INTERNAL_CHANGE_FRACTION
    );
    circuitBreakerTrips += trips;
    for (const w of countryWorks) {
      const finalVector = finalVectors.get(w.id) ?? w.vector;
      w.flows.netMigration += totalPopulation(finalVector) - (pop.get(w.id) ?? 0);
      w.vector = finalVector;
    }

    // Fast jobs-led relocation: a region whose employers together want more
    // workers than they have hired, and pay above the going rate offered
    // elsewhere in the country, draws jobless people from the country's
    // other regions. Bilateral cohort transfers keep each move zero-sum.
    const jobsLed = planJobsLedMigration(
      countryWorks.map((w): JobsLedRegionInput => ({
        id: w.id,
        population: totalPopulation(w.vector),
        laborForce: numVal(w.m?.economic?.laborForce),
        labourDemand: numVal(w.m?.economic?.labourDemand),
        demandWageIndex: numVal(w.m?.economic?.labourDemandWageIndex),
        corporateEmployed: employedOf(w.m?.labourEmployment),
        employment: w.m?.labourEmployment ?? null,
        unemploymentRate: numVal(w.m?.economic?.unemploymentRate),
      })),
      countryWorks[0].turnsPerStep,
      MAX_INTERNAL_CHANGE_FRACTION
    );
    for (const pair of jobsLed.pairs) {
      const origin = workById.get(pair.originId);
      const destination = workById.get(pair.destinationId);
      if (!origin || !destination) continue;
      const moved = transferBilateralCohorts(
        origin.vector,
        destination.vector,
        pair.people,
        profile
      );
      origin.vector = moved.origin;
      destination.vector = moved.destination;
      origin.flows.netMigration -= moved.moved;
      destination.flows.netMigration += moved.moved;
      jobsLedNetByRegion.set(
        pair.originId,
        (jobsLedNetByRegion.get(pair.originId) ?? 0) - moved.moved
      );
      jobsLedNetByRegion.set(
        pair.destinationId,
        (jobsLedNetByRegion.get(pair.destinationId) ?? 0) + moved.moved
      );
    }
  }

  // ── Stage 3: derive readouts from the FINAL vectors and persist ──
  const regions: DemographicFlowRegionProjection[] = [];

  for (const {
    id: regionId,
    countryId,
    before,
    vector,
    flows,
    militaryServicePop,
    realizedTfr,
    periodLifeExpectancy: lifeYears,
    fertility,
    mortality,
    fertilityPolicyIndex: policyIndex,
    turnsPerStep,
  } of works) {
    const rawPop = totalPopulation(vector);
    const newPop = Math.max(1, rawPop);
    const eligible = Math.round(votingAgePopulation(vector, votingAgeFor(countryId)));
    const working = Math.round(workingAgePopulation(vector, workLo, workHi));
    // populationGrowth spans the FULL turn: pre-local `before` → post-internal `vector`.
    const pm = derivePopulationMetrics(before, vector, flows, turnsPerStep, {
      workingAgeMin: workLo,
      retirementAge: workHi,
    });

    regions.push({
      regionId,
      agesAfter: vector,
      stateAfter: {
        population: Math.round(newPop),
        votingEligiblePopulation: eligible,
        workingAgePopulation: working,
        militaryServicePopulation: Math.round(militaryServicePop),
      },
      metricsAfter: {
        // Keep the enacted migrationRate input separate from realized flows.
        realizedMigrationRate: clamp(pm.migrationRate, ...METRIC_BOUNDS.realizedMigrationRate),
        populationGrowth: clamp(pm.populationGrowth, ...METRIC_BOUNDS.populationGrowth),
        medianAge: pm.medianAge,
        sexRatio: clamp(pm.sexRatio, ...METRIC_BOUNDS.sexRatio),
        dependencyRatio: clamp(pm.dependencyRatio, ...METRIC_BOUNDS.dependencyRatio),
        demographicDecline: clamp(pm.demographicDecline, ...METRIC_BOUNDS.demographicDecline),
        // Net jobs-led relocation this step (people, signed), for the labour readout.
        jobsLedMigration: jobsLedNetByRegion.get(regionId) ?? 0,
      },
      ...(v2Countries.has(countryId as "US" | "UK" | "JP")
        ? {
            resetCohortReadingAfter: {
              asOfTurn: turn,
              populationGrowthAnnualized: pm.populationGrowth,
              realizedTfr,
              periodLifeExpectancy: lifeYears,
              dependencyBurden15To64: dependencyBurden15To64(vector),
              fertility,
              mortality,
              fertilityPolicyIndex: policyIndex,
              populationBefore: totalPopulation(before),
              populationAfter: rawPop,
            },
          }
        : {}),
    });
  }

  const stats = await freezeAndApplyDemographicFlowPlan(db, {
    worldEpochId,
    turn,
    regions,
    stats: { regionsProcessed: real.length, circuitBreakerTrips },
    refugeeReceptions: receptions.results,
    civilianLosses: civilianLosses.results,
    targetSnapshots: { demographics: demos, states, metrics: macroMetrics },
    countySnapshots,
  });
  // 2027 world: pension and health cost pressure from this turn's national
  // age structures, read back by the federal budget.
  if (presetUsesSocietyPressures(gameState?.preset) && gameYear !== null) {
    await persistAgingCostPressure(db, {
      turn,
      year: gameYear,
      workingAge: workLo,
      retirementAge: workHi,
      regions: works.map((w) => ({ countryId: w.countryId, vector: w.vector })),
    });
  }
  return stats;
}

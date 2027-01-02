import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";
/**
 * Population receipts finish one world turn's vectors, totals and readouts once.
 * freezeAndApplyDemographicFlowPlan freezes all regions before publishing a receipt;
 * resumeDemographicFlowReceipt completes partial writes without recomputing flows.
 */
import { runInLanes } from "@/lib/turn/settlementLanes";
import { countyPopulationIdentity } from "@/lib/counties/projections";
import { freezeCountyPopulationPlans } from "./countyPlans";
import {
  COUNTY_COUNTRY_IDS,
  countyCountryForId,
  type CountyPopulation,
} from "@/lib/counties/rules";
import { randomUUID } from "node:crypto";
import { BSON, ObjectId } from "mongodb";
import { materializeRefugeeReceptionResults } from "@/lib/livingConflict/refugeeReception";
import { materializeConflictCivilianLossResults } from "@/lib/livingConflict/civilianLoss";
import type { ConflictCivilianLossResult } from "@/lib/livingConflict/rules/civilianLoss";
import type { RefugeeReceptionResult } from "@/lib/livingConflict/rules/refugeeReception";
import type { County } from "@/lib/db/types/county";
import type { Db, Filter } from "mongodb";
import type { AgeSexVector } from "./cohortVector";
import {
  validDemographicBasis,
  type FertilityBasis,
  type MortalityBasis,
} from "@/lib/resetMetrics/rules/demographicMeasurement";
import { demographicFlowBatchId, type DemographicFlowReceiptStatus } from "./rules/flowReceipt";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { countiesCollection } from "@/lib/db/repositories/counties";
import { regionDemographicsCollection } from "@/lib/db/repositories/regionDemographics";
import { demographicFlowProjectionsCollection } from "@/lib/db/repositories/demographicFlowProjections";
import { demographicFlowReceiptsCollection } from "@/lib/db/repositories/demographicFlowReceipts";
import type { Document } from "mongodb";

export const DEMOGRAPHIC_FLOW_RECEIPTS = "demographicFlowReceipts";
export const DEMOGRAPHIC_FLOW_PROJECTIONS = "demographicFlowProjections";
const DEMOGRAPHIC_FLOW_PENDING_INDEX = "demographic_flow_pending_epoch_turn";
const DEMOGRAPHIC_FLOW_PLAN_REGION_INDEX = "demographic_flow_plan_region_unique";

const STAMP_FIELD = "populationFlowStamp";

export interface DemographicFlowStats {
  regionsProcessed: number;
  circuitBreakerTrips: number;
}

export interface DemographicFlowStateProjection {
  population: number;
  votingEligiblePopulation: number;
  workingAgePopulation: number;
  militaryServicePopulation: number;
}

export interface DemographicFlowMetricsProjection {
  /** Net jobs-led relocation this step (people, signed). */
  jobsLedMigration?: number;
  realizedMigrationRate: number;
  populationGrowth: number;
  medianAge: number;
  sexRatio: number;
  dependencyRatio: number;
  demographicDecline: number;
}

/** Raw realized cohort outcomes for a seed-verified v2 metrics country. */
export interface DemographicFlowCohortReading {
  asOfTurn: number;
  populationGrowthAnnualized: number;
  realizedTfr: number | null;
  periodLifeExpectancy: number | null;
  dependencyBurden15To64: number | null;
  fertility?: FertilityBasis;
  mortality?: MortalityBasis;
  fertilityPolicyIndex?: number;
  populationBefore?: number;
  populationAfter?: number;
}

export interface DemographicFlowRegionInput {
  regionId: string;
  countyPopulationsAfter?: CountyPopulation[];
  agesAfter: AgeSexVector;
  stateAfter: DemographicFlowStateProjection;
  metricsAfter: DemographicFlowMetricsProjection;
  resetCohortReadingAfter?: DemographicFlowCohortReading;
}

export type DemographicFlowRegionProjection = DemographicFlowRegionInput;

export interface DemographicFlowReceipt {
  _id: string;
  worldEpochId: string;
  turn: number;
  planId: string;
  status: DemographicFlowReceiptStatus;
  expectedRegionCount: number;
  stats: DemographicFlowStats;
  createdAt: Date;
  completedAt?: Date;
  refugeeReceptions?: RefugeeReceptionResult[];
  civilianLosses?: ConflictCivilianLossResult[];
}

export interface DemographicFlowProjection extends DemographicFlowRegionInput {
  _id: string;
  planId: string;
  worldEpochId: string;
  turn: number;
  createdAt: Date;
}

interface FlowStamp {
  worldEpochId: string;
  turn: number;
  batchId: string;
}

export interface StampedTarget {
  _id: string;
  populationFlowStamp?: FlowStamp;
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function assertEpochId(worldEpochId: string): void {
  if (typeof worldEpochId !== "string" || worldEpochId.trim().length === 0) {
    throw new Error("A non-empty world epoch ID is required");
  }
}

function assertTurn(turn: number): void {
  if (!Number.isSafeInteger(turn) || turn < 1)
    throw new Error("A positive integer turn is required");
}

function assertFiniteRecord(record: object, label: string): void {
  for (const [key, value] of Object.entries(record)) {
    if (typeof value !== "number" || !Number.isFinite(value))
      throw new Error(`${label}.${key} must be finite`);
  }
}

function freezeRegionInput(input: DemographicFlowRegionInput): DemographicFlowRegionInput {
  if (!input.regionId) throw new Error("A region ID is required");
  if (
    input.agesAfter.male.length !== 101 ||
    input.agesAfter.female.length !== 101 ||
    [...input.agesAfter.male, ...input.agesAfter.female].some(
      (cell) => !Number.isFinite(cell) || cell < 0
    )
  ) {
    throw new Error(`Invalid age/sex vector for ${input.regionId}`);
  }
  assertFiniteRecord(input.stateAfter, `stateAfter(${input.regionId})`);
  assertFiniteRecord(input.metricsAfter, `metricsAfter(${input.regionId})`);
  if (input.resetCohortReadingAfter) {
    const {
      realizedTfr,
      periodLifeExpectancy,
      dependencyBurden15To64,
      fertility,
      mortality,
      ...required
    } = input.resetCohortReadingAfter;
    assertFiniteRecord(required, `resetCohortReadingAfter(${input.regionId})`);
    if ([fertility, mortality].some((basis) => basis && !validDemographicBasis(basis)))
      throw new Error(`Invalid demographic measurement for ${input.regionId}`);
    for (const nullable of [realizedTfr, periodLifeExpectancy, dependencyBurden15To64])
      if (nullable !== null && !Number.isFinite(nullable))
        throw new Error(`resetCohortReadingAfter(${input.regionId}) must be finite or null`);
  }
  if (Object.values(input.stateAfter).some((value) => value < 0)) {
    throw new Error(`Invalid demographic projection for ${input.regionId}`);
  }
  assertCountyPopulations(input);
  return {
    ...(input.countyPopulationsAfter
      ? { countyPopulationsAfter: input.countyPopulationsAfter.map((c) => ({ ...c })) }
      : {}),
    regionId: input.regionId,
    agesAfter: { male: [...input.agesAfter.male], female: [...input.agesAfter.female] },
    stateAfter: { ...input.stateAfter },
    metricsAfter: { ...input.metricsAfter },
    ...(input.resetCohortReadingAfter
      ? { resetCohortReadingAfter: { ...input.resetCohortReadingAfter } }
      : {}),
  };
}

function assertCountyPopulations(input: DemographicFlowRegionInput): void {
  if (input.countyPopulationsAfter) {
    const rows = input.countyPopulationsAfter;
    if (
      !rows.length ||
      new Set(rows.map((c) => c.id)).size !== rows.length ||
      rows.some(
        (c) => !countyCountryForId(c.id) || !Number.isSafeInteger(c.population) || c.population < 0
      ) ||
      rows.reduce((n, c) => n + c.population, 0) !== input.stateAfter.population
    )
      throw new Error(`Invalid frozen county population for ${input.regionId}`);
  }
}

function assertStats(stats: DemographicFlowStats): void {
  assertFiniteRecord(stats, "stats");
  if (stats.regionsProcessed < 0 || stats.circuitBreakerTrips < 0) {
    throw new Error("Demographic flow stats must be non-negative");
  }
}

async function assertCurrentEpoch(db: Db, worldEpochId: string): Promise<void> {
  const gameState = await gameStateCollection<{ _id: string; worldEpochId?: string }>(db).findOne(
    { _id: "current" },
    { projection: { worldEpochId: 1 } }
  );
  if (gameState?.worldEpochId !== worldEpochId) {
    throw new Error("Demographic flow receipt belongs to a different or missing world epoch");
  }
}

function projectionFilter(
  regionId: string,
  worldEpochId: string,
  turn: number
): Filter<StampedTarget> {
  return {
    _id: regionId,
    $or: [
      { [STAMP_FIELD]: { $exists: false } },
      { [`${STAMP_FIELD}.worldEpochId`]: { $ne: worldEpochId } },
      {
        [`${STAMP_FIELD}.worldEpochId`]: worldEpochId,
        [`${STAMP_FIELD}.turn`]: { $lt: turn },
      },
    ],
  } as Filter<StampedTarget>;
}

function alreadyApplied(stamp: FlowStamp | undefined, receipt: DemographicFlowReceipt): boolean {
  return (
    stamp?.worldEpochId === receipt.worldEpochId &&
    stamp.turn === receipt.turn &&
    stamp.batchId === receipt._id
  );
}

function assertNoLaterOrConflictingStamp(
  stamp: FlowStamp | undefined,
  receipt: Pick<DemographicFlowReceipt, "_id" | "worldEpochId" | "turn">,
  target: string
): void {
  if (stamp?.worldEpochId !== receipt.worldEpochId) return;
  if (stamp.turn > receipt.turn) {
    throw new Error(`Refusing stale demographic flow receipt for ${target}`);
  }
  if (stamp.turn === receipt.turn && stamp.batchId !== receipt._id) {
    throw new Error(`Conflicting demographic flow receipt stamp for ${target}`);
  }
}

async function loadProjectionDocs(
  db: Db,
  receipt: DemographicFlowReceipt
): Promise<DemographicFlowProjection[] | null> {
  const rows = await demographicFlowProjectionsCollection<DemographicFlowProjection>(db)
    .find({ planId: receipt.planId, worldEpochId: receipt.worldEpochId, turn: receipt.turn })
    .toArray();
  if (rows.length !== receipt.expectedRegionCount) {
    const latest = await demographicFlowReceiptsCollection<DemographicFlowReceipt>(db).findOne({
      _id: receipt._id,
    });
    // A concurrent replay may complete and discard its bulky vectors after
    // this caller read the ready header. Completed metadata remains authoritative.
    if (latest?.status === "complete") return null;
    throw new Error(
      `Demographic flow plan ${receipt.planId} has ${rows.length} projections; expected ${receipt.expectedRegionCount}`
    );
  }
  const ids = new Set(rows.map((row) => row.regionId));
  if (ids.size !== rows.length)
    throw new Error(`Duplicate region in demographic flow plan ${receipt.planId}`);
  return rows;
}

const stampedTargetCollections = {
  regionDemographics: regionDemographicsCollection<StampedTarget>,
  states: statesCollection<StampedTarget>,
  macroMetrics: macroMetricsCollection<StampedTarget>,
};

async function readTargetMap(
  db: Db,
  collectionName: keyof typeof stampedTargetCollections,
  regionIds: string[]
): Promise<Map<string, StampedTarget>> {
  const rows = await stampedTargetCollections[collectionName](db)
    .find({ _id: { $in: regionIds } })
    .project<StampedTarget>({ _id: 1, [STAMP_FIELD]: 1 })
    .toArray();
  return new Map(rows.map((row) => [row._id, row]));
}

function distribute<T>(items: readonly T[], lanes: number): T[][] {
  const count = Math.min(items.length, lanes);
  return Array.from({ length: count }, (_, index) =>
    items.slice(
      Math.floor((index * items.length) / count),
      Math.floor(((index + 1) * items.length) / count)
    )
  );
}

async function countMatchedWrites<T>(
  chunks: T[][],
  write: (chunk: T[]) => Promise<{ matchedCount: number }>
): Promise<number> {
  let matched = 0;
  await runInLanes(chunks, chunks.length, async (chunk) => {
    const result = await write(chunk);
    matched += result.matchedCount;
  });
  return matched;
}

async function settleMaterializationWrites<T extends readonly unknown[]>(writes: T) {
  try {
    return await Promise.all(writes);
  } catch (error) {
    await Promise.allSettled(writes);
    throw error;
  }
}

async function materializeReceipt(
  db: Db,
  receipt: DemographicFlowReceipt,
  snapshots?: {
    demographics: readonly StampedTarget[];
    states: readonly StampedTarget[];
    metrics: readonly StampedTarget[];
  },
  frozenProjections?: DemographicFlowProjection[],
  checkedEpoch?: string,
  countySnapshots?: readonly County[]
): Promise<DemographicFlowReceipt> {
  if (checkedEpoch !== receipt.worldEpochId) await assertCurrentEpoch(db, receipt.worldEpochId);
  if (receipt.status === "complete") {
    // Completed metadata is enough for replay. Do not retain full age vectors
    // for every turn; a retry also finishes cleanup after a cleanup failure.
    await demographicFlowProjectionsCollection<Document>(db).deleteMany({ planId: receipt.planId });
    return receipt;
  }
  const projections = frozenProjections ?? (await loadProjectionDocs(db, receipt));
  if (projections === null) {
    const latest = await demographicFlowReceiptsCollection<DemographicFlowReceipt>(db).findOne({
      _id: receipt._id,
    });
    if (latest?.status !== "complete") throw new Error("Population completion metadata changed");
    return materializeReceipt(db, latest, undefined, undefined, receipt.worldEpochId);
  }
  const regionIds = projections.map((projection) => projection.regionId);
  const countyPlans = projections.flatMap((p) =>
    (p.countyPopulationsAfter ?? []).map((c) => ({ ...c, stateId: p.regionId }))
  );
  const frozenCountyIds = countySnapshots && new Set(countySnapshots.map(({ _id }) => _id));
  const [countyTargets, demographics, states, metrics] = await Promise.all([
    frozenCountyIds && countyPlans.every(({ id }) => frozenCountyIds.has(id))
      ? countySnapshots!
      : countyPlans.length
        ? countiesCollection(db)
            .find(
              { _id: { $in: countyPlans.map((c) => c.id) } },
              {
                projection: {
                  _id: 1,
                  countryId: 1,
                  stateId: 1,
                  population: 1,
                  populationFlowStamp: 1,
                },
              }
            )
            .toArray()
        : [],
    snapshots
      ? new Map(snapshots.demographics.map((row) => [row._id, row]))
      : readTargetMap(db, "regionDemographics", regionIds),
    snapshots
      ? new Map(snapshots.states.map((row) => [row._id, row]))
      : readTargetMap(db, "states", regionIds),
    snapshots
      ? new Map(snapshots.metrics.map((row) => [row._id, row]))
      : readTargetMap(db, "macroMetrics", regionIds),
  ]);
  const countyById = new Map(countyTargets.map((c) => [c._id, c]));
  for (const county of countyPlans) {
    const target = countyById.get(county.id);
    if (
      !target ||
      target.countryId !== countyPopulationIdentity(county.stateId, county.id).countryId ||
      target.stateId !== county.stateId
    )
      throw new Error(`Missing or invalid county target ${county.id}`);
    assertNoLaterOrConflictingStamp(target.populationFlowStamp, receipt, `counties/${county.id}`);
  }

  for (const projection of projections) {
    const id = projection.regionId;
    for (const [collectionName, rows] of [
      ["regionDemographics", demographics],
      ["states", states],
      ["macroMetrics", metrics],
    ] as const) {
      const target = rows.get(id);
      if (!target) throw new Error(`Missing ${collectionName} target for region ${id}`);
      assertNoLaterOrConflictingStamp(
        target.populationFlowStamp,
        receipt,
        `${collectionName}/${id}`
      );
    }
  }

  const stamp: FlowStamp = {
    worldEpochId: receipt.worldEpochId,
    turn: receipt.turn,
    batchId: receipt._id,
  };
  const countiesToWrite = countyPlans.filter((c) => {
    const target = countyById.get(c.id)!;
    return (
      target.population !== c.population && !alreadyApplied(target.populationFlowStamp, receipt)
    );
  });
  const countyOps = countiesToWrite.map((c) => ({
    updateOne: {
      filter: {
        ...projectionFilter(c.id, receipt.worldEpochId, receipt.turn),
        ...countyPopulationIdentity(c.stateId, c.id),
      },
      update: { $set: { population: c.population, [STAMP_FIELD]: stamp } },
    },
  }));
  const demographicOps = projections
    .filter(
      (projection) =>
        !alreadyApplied(demographics.get(projection.regionId)?.populationFlowStamp, receipt)
    )
    .map((projection) => ({
      updateOne: {
        filter: projectionFilter(projection.regionId, receipt.worldEpochId, receipt.turn),
        update: {
          $set: {
            ages: projection.agesAfter,
            lastUpdated: receipt.createdAt,
            [STAMP_FIELD]: stamp,
          },
        },
      },
    }));
  const stateOps = projections
    .filter(
      (projection) => !alreadyApplied(states.get(projection.regionId)?.populationFlowStamp, receipt)
    )
    .map((projection) => ({
      updateOne: {
        filter: projectionFilter(projection.regionId, receipt.worldEpochId, receipt.turn),
        update: {
          $set: {
            ...projection.stateAfter,
            lastUpdated: receipt.createdAt,
            [STAMP_FIELD]: stamp,
          },
        },
      },
    }));
  const metricOps = projections
    .filter(
      (projection) =>
        !alreadyApplied(metrics.get(projection.regionId)?.populationFlowStamp, receipt)
    )
    .map((projection) => ({
      updateOne: {
        filter: projectionFilter(projection.regionId, receipt.worldEpochId, receipt.turn),
        update: {
          $set: {
            "population.realizedMigrationRate.value": projection.metricsAfter.realizedMigrationRate,
            "population.jobsLedMigration.value": projection.metricsAfter.jobsLedMigration ?? 0,
            "population.populationGrowth.value": projection.metricsAfter.populationGrowth,
            "population.medianAge.value": projection.metricsAfter.medianAge,
            "population.sexRatio.value": projection.metricsAfter.sexRatio,
            "population.dependencyRatio.value": projection.metricsAfter.dependencyRatio,
            "population.demographicDecline.value": projection.metricsAfter.demographicDecline,
            ...(projection.resetCohortReadingAfter
              ? { resetCohortReading: projection.resetCohortReadingAfter }
              : {}),
            lastUpdated: receipt.createdAt,
            [STAMP_FIELD]: stamp,
          },
        },
      },
    }));

  const countyMatches = countyOps.length
    ? await countMatchedWrites(
        distribute(countyOps, Math.min(6, Math.ceil(countyOps.length / 500))),
        (ops) => countiesCollection(db).bulkWrite(ops, { ordered: false })
      )
    : 0;
  const [demographicMatches, stateResult, metricResult] = await settleMaterializationWrites([
    demographicOps.length
      ? countMatchedWrites(distribute(demographicOps, 4), (ops) =>
          regionDemographicsCollection<StampedTarget>(db).bulkWrite(ops, { ordered: false })
        )
      : Promise.resolve(0),
    stateOps.length
      ? statesCollection<StampedTarget>(db).bulkWrite(stateOps, { ordered: false })
      : Promise.resolve({ matchedCount: 0 }),
    metricOps.length
      ? macroMetricsCollection<StampedTarget>(db).bulkWrite(metricOps, { ordered: false })
      : Promise.resolve({ matchedCount: 0 }),
  ] as const);

  if (countyMatches !== countyOps.length) {
    const confirmed = await countiesCollection(db)
      .find(
        { _id: { $in: countiesToWrite.map((c) => c.id) } },
        { projection: { _id: 1, countryId: 1, stateId: 1, population: 1, populationFlowStamp: 1 } }
      )
      .toArray();
    const expected = new Map(countiesToWrite.map((c) => [c.id, c.population]));
    if (
      confirmed.length !== countiesToWrite.length ||
      confirmed.some(
        (c) =>
          c.countryId !== countyPopulationIdentity(c.stateId, c._id).countryId ||
          c.stateId !== countyById.get(c._id)?.stateId ||
          c.population !== expected.get(c._id) ||
          !alreadyApplied(c.populationFlowStamp, receipt)
      )
    )
      throw new Error("County population write not confirmed");
  }

  if (
    demographicMatches !== demographicOps.length ||
    (stateResult?.matchedCount ?? 0) !== stateOps.length ||
    (metricResult?.matchedCount ?? 0) !== metricOps.length
  ) {
    const [confirmedDemographics, confirmedStates, confirmedMetrics] = await Promise.all([
      readTargetMap(db, "regionDemographics", regionIds),
      readTargetMap(db, "states", regionIds),
      readTargetMap(db, "macroMetrics", regionIds),
    ]);
    for (const id of regionIds) {
      for (const [collectionName, rows] of [
        ["regionDemographics", confirmedDemographics],
        ["states", confirmedStates],
        ["macroMetrics", confirmedMetrics],
      ] as const) {
        if (!alreadyApplied(rows.get(id)?.populationFlowStamp, receipt)) {
          throw new Error(`Demographic flow write not confirmed for ${collectionName}/${id}`);
        }
      }
    }
  }

  await settleMaterializationWrites([
    materializeRefugeeReceptionResults(
      db,
      receipt.refugeeReceptions ?? [],
      receipt._id,
      receipt.createdAt
    ),
    materializeConflictCivilianLossResults(
      db,
      receipt.civilianLosses ?? [],
      receipt._id,
      receipt.createdAt
    ),
  ]);
  const completedAt = new Date();
  const result = await demographicFlowReceiptsCollection<DemographicFlowReceipt>(db).updateOne(
    { _id: receipt._id, status: "ready", planId: receipt.planId },
    { $set: { status: "complete", completedAt } }
  );
  if (result.matchedCount > 0) {
    deferAfterTurn("demographicFlows.projectionCleanup", async () => {
      await demographicFlowProjectionsCollection<Document>(db).deleteMany({
        planId: receipt.planId,
      });
    });
    return { ...receipt, status: "complete", completedAt };
  }
  const latest = await demographicFlowReceiptsCollection<DemographicFlowReceipt>(db).findOne({
    _id: receipt._id,
  });
  if (latest?.status === "complete") {
    await demographicFlowProjectionsCollection<Document>(db).deleteMany({ planId: latest.planId });
    return latest;
  }
  throw new Error(`Could not complete demographic flow receipt ${receipt._id}`);
}

import { createDbScopedCache } from "@/lib/db/clientScopedCache";
const indexReadiness = createDbScopedCache<Promise<void>>();

async function createJournalIndexes(db: Db): Promise<void> {
  await demographicFlowReceiptsCollection<Document>(db).createIndex(
    { worldEpochId: 1, status: 1, turn: 1 },
    { name: DEMOGRAPHIC_FLOW_PENDING_INDEX }
  );
  await demographicFlowProjectionsCollection<Document>(db).createIndex(
    { planId: 1, regionId: 1 },
    { name: DEMOGRAPHIC_FLOW_PLAN_REGION_INDEX, unique: true }
  );
}

async function ensureDemographicFlowJournalIndexes(db: Db): Promise<void> {
  let pending = indexReadiness.peek(db);
  if (!pending) {
    pending = createJournalIndexes(db).catch((error) => {
      indexReadiness.delete(db);
      throw error;
    });
    indexReadiness.set(db, pending);
  }
  await pending;
}

export async function loadDemographicFlowReceipt(
  db: Db,
  worldEpochId: string,
  turn: number
): Promise<DemographicFlowReceipt | null> {
  assertEpochId(worldEpochId);
  assertTurn(turn);
  return demographicFlowReceiptsCollection<DemographicFlowReceipt>(db).findOne({
    _id: demographicFlowBatchId(worldEpochId, turn),
  });
}

export async function resumeDemographicFlowReceipt(
  db: Db,
  worldEpochId: string,
  turn: number,
  gameStateRead?: Promise<{ worldEpochId?: string } | null>
): Promise<DemographicFlowStats | null> {
  assertEpochId(worldEpochId);
  assertTurn(turn);
  const epochRead = gameStateRead
    ? gameStateRead.then((state) => {
        if (state?.worldEpochId !== worldEpochId)
          throw new Error("Demographic flow receipt belongs to a different or missing world epoch");
      })
    : assertCurrentEpoch(db, worldEpochId);
  const [, receipt] = await Promise.all([
    epochRead,
    loadDemographicFlowReceipt(db, worldEpochId, turn),
  ]);
  if (!receipt) return null;
  const completed = await materializeReceipt(db, receipt, undefined, undefined, worldEpochId);
  return completed.stats;
}

export async function resumePendingDemographicFlowReceipts(
  db: Db,
  worldEpochId: string,
  throughTurn?: number
): Promise<DemographicFlowStats[]> {
  assertEpochId(worldEpochId);
  if (throughTurn !== undefined) assertTurn(throughTurn);
  await assertCurrentEpoch(db, worldEpochId);
  await ensureDemographicFlowJournalIndexes(db);
  const filter: Record<string, unknown> = { worldEpochId, status: "ready" };
  if (throughTurn !== undefined) filter.turn = { $lte: throughTurn };
  const receipts = await demographicFlowReceiptsCollection<DemographicFlowReceipt>(db)
    .find(filter)
    .sort({ turn: 1 })
    .toArray();
  const stats: DemographicFlowStats[] = [];
  for (const receipt of receipts) {
    stats.push((await materializeReceipt(db, receipt, undefined, undefined, worldEpochId)).stats);
  }
  return stats;
}

export async function freezeAndApplyDemographicFlowPlan(
  db: Db,
  input: {
    worldEpochId: string;
    turn: number;
    regions: DemographicFlowRegionInput[];
    stats: DemographicFlowStats;
    refugeeReceptions?: RefugeeReceptionResult[];
    civilianLosses?: ConflictCivilianLossResult[];
    countySnapshots?: readonly County[];
    targetSnapshots?: {
      demographics: readonly StampedTarget[];
      states: readonly (StampedTarget & { countryId?: string; population?: number })[];
      metrics: readonly StampedTarget[];
    };
  }
): Promise<DemographicFlowStats> {
  assertEpochId(input.worldEpochId);
  assertTurn(input.turn);
  assertStats(input.stats);
  const receiptId = demographicFlowBatchId(input.worldEpochId, input.turn);
  if (!input.targetSnapshots) {
    const existing = await loadDemographicFlowReceipt(db, input.worldEpochId, input.turn);
    if (existing) return (await materializeReceipt(db, existing)).stats;
  }

  const stateSnapshots = input.targetSnapshots?.states;
  const frozenRegions = input.regions.map(freezeRegionInput);
  const knownStates = stateSnapshots?.every(
    (row): row is typeof row & { countryId: string } => row.countryId != null
  )
    ? stateSnapshots
    : undefined;
  const frozen =
    knownStates &&
    !knownStates.some(({ countryId }) =>
      COUNTY_COUNTRY_IDS.some((countyCountryId) => countryId === countyCountryId)
    )
      ? { regions: frozenRegions, counties: undefined }
      : await freezeCountyPopulationPlans(db, frozenRegions, knownStates, input.countySnapshots);
  const { regions } = frozen;
  if (frozen.counties) regions.forEach(assertCountyPopulations);
  const projectionRegionIds = new Set(regions.map((region) => region.regionId));
  const refugeeReceptions = input.refugeeReceptions?.length
    ? structuredClone(input.refugeeReceptions)
    : undefined;
  const civilianLosses = input.civilianLosses?.length
    ? structuredClone(input.civilianLosses)
    : undefined;
  if (
    civilianLosses &&
    (new Set(civilianLosses.map((result) => result._id)).size !== civilianLosses.length ||
      civilianLosses.some(
        (result) =>
          result.worldEpochId !== input.worldEpochId ||
          result.appliedTurn !== input.turn ||
          !ObjectId.isValid(result.interactionId) ||
          !ObjectId.isValid(result.crisisId) ||
          !Number.isFinite(result.requestedPeople) ||
          result.requestedPeople < 0 ||
          !Number.isFinite(result.deaths) ||
          result.deaths < 0 ||
          result.deaths > result.requestedPeople + 1e-7 ||
          result.stock !== "civilian-residents" ||
          new Set(result.regions.map((region) => region.regionId)).size !== result.regions.length ||
          result.regions.some(
            (region) =>
              !Number.isFinite(region.deaths) ||
              region.deaths < 0 ||
              !projectionRegionIds.has(region.regionId)
          ) ||
          Math.abs(result.regions.reduce((sum, region) => sum + region.deaths, 0) - result.deaths) >
            1e-7
      ))
  )
    throw new Error("Invalid frozen civilian loss results");
  if (BSON.calculateObjectSize({ refugeeReceptions, civilianLosses }) > 4_000_000)
    throw new Error("Oversized frozen population outcome results");
  if (
    refugeeReceptions &&
    (BSON.calculateObjectSize({ refugeeReceptions }) > 4_000_000 ||
      new Set(refugeeReceptions.map((result) => result._id)).size !== refugeeReceptions.length ||
      refugeeReceptions.some(
        (result) => result.worldEpochId !== input.worldEpochId || result.appliedTurn !== input.turn
      ))
  )
    throw new Error("Invalid or oversized frozen refugee reception results");
  if (projectionRegionIds.size !== regions.length) {
    throw new Error("Demographic flow plan has duplicate region IDs");
  }
  const planId = randomUUID();
  const createdAt = new Date();
  const priorCountyById = new Map(frozen.counties?.map((row) => [row._id, row]));
  const projections: DemographicFlowProjection[] = regions.map(
    ({ countyPopulationsAfter, ...region }) => {
      const changedCounties = countyPopulationsAfter?.filter((county) => {
        const prior = priorCountyById.get(county.id);
        if (prior?.population !== county.population) return true;
        assertNoLaterOrConflictingStamp(
          prior.populationFlowStamp,
          { _id: receiptId, worldEpochId: input.worldEpochId, turn: input.turn },
          `counties/${county.id}`
        );
        return false;
      });
      return {
        ...region,
        ...(changedCounties?.length ? { countyPopulationsAfter: changedCounties } : {}),
        _id: `${planId}:${region.regionId}`,
        planId,
        worldEpochId: input.worldEpochId,
        turn: input.turn,
        createdAt,
      };
    }
  );
  await assertCurrentEpoch(db, input.worldEpochId);
  if (projections.length > 0) {
    const collection = demographicFlowProjectionsCollection<DemographicFlowProjection>(db);
    await runInLanes(distribute(projections, 4), 4, async (chunk) => {
      await collection.insertMany(chunk, { ordered: false });
    });
  }

  const receipt: DemographicFlowReceipt = {
    _id: receiptId,
    worldEpochId: input.worldEpochId,
    turn: input.turn,
    planId,
    status: "ready",
    expectedRegionCount: projections.length,
    stats: { ...input.stats },
    createdAt,
    ...(refugeeReceptions ? { refugeeReceptions } : {}),
    ...(civilianLosses ? { civilianLosses } : {}),
  };
  try {
    await demographicFlowReceiptsCollection<DemographicFlowReceipt>(db).insertOne(receipt);
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const winner = await loadDemographicFlowReceipt(db, input.worldEpochId, input.turn);
    if (!winner)
      throw new Error(`Lost demographic flow publisher race without a winner: ${receiptId}`);
    if (winner.planId !== planId && projections.length > 0) {
      await demographicFlowProjectionsCollection<DemographicFlowProjection>(db).deleteMany({
        planId,
      });
    }
    return (await materializeReceipt(db, winner)).stats;
  }
  return (
    await materializeReceipt(
      db,
      receipt,
      input.targetSnapshots,
      projections,
      input.worldEpochId,
      frozen.counties
    )
  ).stats;
}

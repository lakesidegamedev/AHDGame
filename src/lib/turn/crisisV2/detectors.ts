import { getStatesCollection } from "@/lib/db/collections/states";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import {
  reopenCooldownActive,
  stepDetector,
  type DetectorReading,
  type DetectorSpec,
  type ResolvedCrisisRecord,
} from "@/lib/crises/v2/detector";
import { DEFAULT_REOPEN_COOLDOWN_TURNS } from "@/lib/crises/v2/types";
import type { StreakRecord } from "@/lib/crises/v2/streak";
import {
  appropriationsLapseProvider,
  bankStressProvider,
  consumerShortageGapProvider,
  deficitGapProvider,
  deflationDepthProvider,
  energyPriceGapProvider,
  gdpGrowthProvider,
  inflationExcessProvider,
  bondYieldPressureProvider,
  loadStateMetricValues,
  unrestGapProvider,
} from "./inputProviders";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import {
  getCrisisDefinition,
  type CrisisInputContext,
  type CrisisInputProvider,
  type CrisisOpenCandidate,
  type CrisisOpenCandidateProvider,
} from "./registry";
import { crisesCollection } from "@/lib/db/repositories/crises";
import { crisisDetectorStreaksCollection } from "@/lib/db/repositories/crisisDetectorStreaks";

export const DETECTOR_STREAK_COLLECTION = "crisisDetectorStreaks";

interface StreakDoc extends StreakRecord {
  _id: string;
  detectorId: string;
  key: string;
}

interface DetectorWorld {
  inputs: CrisisInputContext;
  countryByState: ReadonlyMap<string, string>;
  allStateIds: readonly string[];
}

const worldCache = new WeakMap<Db, { turn: number; world: Promise<DetectorWorld> }>();
const expectationsFlagCache = new WeakMap<Db, { turn: number; enabled: Promise<boolean> }>();
const politicalEconomyFlagCache = new WeakMap<Db, { turn: number; enabled: Promise<boolean> }>();

function loadPoliticalEconomyFlag(db: Db, turn: number): Promise<boolean> {
  const cached = politicalEconomyFlagCache.get(db);
  if (cached?.turn === turn) return cached.enabled;
  const enabled = (async (): Promise<boolean> => {
    const col = gameConfigCollection(db) as {
      findOne?: typeof db.collection extends never
        ? never
        : (...args: unknown[]) => Promise<{ politicalEconomyV2Enabled?: boolean } | null>;
    };
    if (typeof col.findOne !== "function") return false;
    try {
      const doc = await col.findOne(
        { _id: "default" },
        { projection: { politicalEconomyV2Enabled: 1 } }
      );
      return doc?.politicalEconomyV2Enabled === true;
    } catch {
      return false;
    }
  })();
  politicalEconomyFlagCache.set(db, { turn, enabled });
  return enabled;
}

function loadConsumerExpectationsFlag(db: Db, turn: number): Promise<boolean> {
  const cached = expectationsFlagCache.get(db);
  if (cached?.turn === turn) return cached.enabled;
  const enabled = (async (): Promise<boolean> => {
    const col = gameConfigCollection(db) as {
      findOne?: typeof db.collection extends never
        ? never
        : (
            ...args: unknown[]
          ) => Promise<{ consumerInflationExpectationsEnabled?: boolean } | null>;
    };
    if (typeof col.findOne !== "function") return false;
    try {
      const doc = await col.findOne(
        { _id: "default" },
        { projection: { consumerInflationExpectationsEnabled: 1 } }
      );
      return doc?.consumerInflationExpectationsEnabled === true;
    } catch {
      return false;
    }
  })();
  expectationsFlagCache.set(db, { turn, enabled });
  return enabled;
}

/** Every country and region, read once per turn and shared by all detectors. */
export function loadDetectorWorld(db: Db, turn: number): Promise<DetectorWorld> {
  const cached = worldCache.get(db);
  if (cached?.turn === turn) return cached.world;
  const world = (async (): Promise<DetectorWorld> => {
    const states = await (
      await getStatesCollection(db)
    )
      .find({}, { projection: { _id: 1, countryId: 1 } })
      .toArray();
    const stateIdsByCountry = new Map<string, string[]>();
    const countryByState = new Map<string, string>();
    for (const state of states) {
      const ids = stateIdsByCountry.get(state.countryId) ?? [];
      ids.push(state._id);
      stateIdsByCountry.set(state.countryId, ids);
      countryByState.set(state._id, state.countryId);
    }
    return {
      inputs: { db, turn, countryIds: new Set(stateIdsByCountry.keys()), stateIdsByCountry },
      countryByState,
      allStateIds: states.map((state) => state._id),
    };
  })();
  worldCache.set(db, { turn, world });
  return world;
}

const streakCache = new WeakMap<
  Db,
  { turn: number; byDetector: Promise<Map<string, StreakDoc[]>> }
>();

/** Every detector's streaks, read once per turn and split by detector. */
function loadStreaksByDetector(db: Db, turn: number): Promise<Map<string, StreakDoc[]>> {
  const cached = streakCache.get(db);
  if (cached?.turn === turn) return cached.byDetector;
  const byDetector = (async () => {
    const docs = await crisisDetectorStreaksCollection<StreakDoc>(db).find({}).toArray();
    const grouped = new Map<string, StreakDoc[]>();
    for (const doc of docs) {
      const list = grouped.get(doc.detectorId) ?? [];
      list.push(doc);
      grouped.set(doc.detectorId, list);
    }
    return grouped;
  })();
  streakCache.set(db, { turn, byDetector });
  return byDetector;
}

export interface DetectorSource {
  spec: DetectorSpec;
  read(world: DetectorWorld): Promise<DetectorReading[]>;
}

function countryReadings(provider: CrisisInputProvider) {
  return async (world: DetectorWorld): Promise<DetectorReading[]> => {
    const values = await provider.load(world.inputs);
    return [...values].map(([countryId, value]) => ({
      key: countryId,
      countryIds: [countryId],
      regionIds: [],
      value,
    }));
  };
}

function expectationsGatedCountryReadings(provider: CrisisInputProvider) {
  const reader = countryReadings(provider);
  return async (world: DetectorWorld): Promise<DetectorReading[]> => {
    const enabled = await loadConsumerExpectationsFlag(world.inputs.db, world.inputs.turn);
    if (!enabled) return [];
    return reader(world);
  };
}

function politicalEconomyGatedCountryReadings(provider: CrisisInputProvider) {
  const reader = countryReadings(provider);
  return async (world: DetectorWorld): Promise<DetectorReading[]> => {
    const enabled = await loadPoliticalEconomyFlag(world.inputs.db, world.inputs.turn);
    if (!enabled) return [];
    return reader(world);
  };
}

async function readRegionalUnemployment(world: DetectorWorld): Promise<DetectorReading[]> {
  const values = await loadStateMetricValues(
    world.inputs.db,
    [...world.countryByState.keys()],
    "unemploymentRate"
  );
  const readings: DetectorReading[] = [];
  for (const [stateId, value] of values) {
    const countryId = world.countryByState.get(stateId);
    if (countryId)
      readings.push({ key: stateId, countryIds: [countryId], regionIds: [stateId], value });
  }
  return readings;
}

/** Growth at or below this for a sustained run is a recession. */
const RECESSION_GROWTH_PCT = -0.5;
/** Worst bank stress on the 0..100 scale that counts as a panic building. */
const BANK_PANIC_STRESS = 30;
/** Extra sovereign borrowing premium, in basis points, that marks a debt crisis. */
const DEBT_CRISIS_PREMIUM_BPS = 100;
/** Regional unemployment, in percent, that marks a jobs shock. */
const REGIONAL_JOBS_SHOCK_PCT = 12;
/** Energy price premium over normal, in points, that marks a shortage. */
const ENERGY_SHORTAGE_GAP = 30;
/** Approval shortfall against normal, in points, that marks unrest. */
const UNREST_GAP = 10;

export const DETECTOR_SOURCES: readonly DetectorSource[] = [
  {
    spec: {
      id: "detector-recession",
      definitionId: "emergent-recession",
      scope: "national",
      comparator: "atMost",
      threshold: RECESSION_GROWTH_PCT,
      sustainedTurns: 6,
      priority: 5,
    },
    read: countryReadings(gdpGrowthProvider),
  },
  {
    spec: {
      id: "detector-banking-panic",
      definitionId: "emergent-banking-panic",
      scope: "national",
      comparator: "atLeast",
      threshold: BANK_PANIC_STRESS,
      sustainedTurns: 3,
      priority: 8,
    },
    read: countryReadings(bankStressProvider),
  },
  {
    spec: {
      id: "detector-debt-crisis",
      definitionId: "emergent-debt-crisis",
      scope: "national",
      comparator: "atLeast",
      threshold: DEBT_CRISIS_PREMIUM_BPS,
      sustainedTurns: 6,
      priority: 6,
    },
    read: countryReadings(bondYieldPressureProvider),
  },
  {
    spec: {
      id: "detector-regional-jobs",
      definitionId: "emergent-regional-unemployment",
      scope: "state",
      comparator: "atLeast",
      threshold: REGIONAL_JOBS_SHOCK_PCT,
      sustainedTurns: 4,
      priority: 2,
    },
    read: readRegionalUnemployment,
  },
  {
    spec: {
      id: "detector-energy-shortage",
      definitionId: "emergent-energy-shortage",
      scope: "national",
      comparator: "atLeast",
      threshold: ENERGY_SHORTAGE_GAP,
      sustainedTurns: 4,
      priority: 4,
    },
    read: countryReadings(energyPriceGapProvider),
  },
  {
    spec: {
      id: "detector-unrest-wave",
      definitionId: "emergent-unrest-wave",
      scope: "national",
      comparator: "atLeast",
      threshold: UNREST_GAP,
      sustainedTurns: 4,
      priority: 3,
    },
    read: countryReadings(unrestGapProvider),
  },
  {
    spec: {
      id: "detector-deflation-trap",
      definitionId: "emergent-deflation-trap",
      scope: "national",
      comparator: "atLeast",
      threshold: 1.0,
      sustainedTurns: 8,
      priority: 6,
    },
    read: expectationsGatedCountryReadings(deflationDepthProvider),
  },
  {
    spec: {
      id: "detector-inflation-crisis",
      definitionId: "emergent-inflation-crisis",
      scope: "national",
      comparator: "atLeast",
      threshold: 4.5,
      sustainedTurns: 6,
      priority: 6,
    },
    read: expectationsGatedCountryReadings(inflationExcessProvider),
  },
  {
    spec: {
      id: "detector-service-lapse",
      definitionId: "emergent-service-lapse",
      scope: "national",
      comparator: "atLeast",
      threshold: 1.0,
      sustainedTurns: 3,
      priority: 7,
    },
    read: politicalEconomyGatedCountryReadings(appropriationsLapseProvider),
  },
  {
    spec: {
      id: "detector-consumer-shortage",
      definitionId: "emergent-consumer-shortage",
      scope: "national",
      comparator: "atLeast",
      threshold: 25,
      sustainedTurns: 4,
      priority: 5,
    },
    read: politicalEconomyGatedCountryReadings(consumerShortageGapProvider),
  },
  {
    spec: {
      id: "detector-fiscal-crisis",
      definitionId: "emergent-fiscal-crisis",
      scope: "national",
      comparator: "atLeast",
      threshold: 6.0,
      sustainedTurns: 8,
      priority: 6,
    },
    read: politicalEconomyGatedCountryReadings(deficitGapProvider),
  },
];

async function saveStreaks(
  db: Db,
  spec: DetectorSpec,
  streaks: ReadonlyMap<string, StreakRecord>,
  previous: ReadonlyMap<string, StreakRecord>,
  cleared: readonly string[]
): Promise<void> {
  const ops: AnyBulkWriteOperation<StreakDoc>[] = [];
  for (const [key, record] of streaks) {
    const before = previous.get(key);
    if (before && before.count === record.count && before.lastTurn === record.lastTurn) continue;
    ops.push({
      updateOne: {
        filter: { _id: `${spec.id}|${key}` },
        update: {
          $set: { detectorId: spec.id, key, count: record.count, lastTurn: record.lastTurn },
        },
        upsert: true,
      },
    });
  }
  if (cleared.length > 0) {
    ops.push({
      deleteMany: { filter: { _id: { $in: cleared.map((key) => `${spec.id}|${key}`) } } },
    });
  }
  if (ops.length > 0) {
    await crisisDetectorStreaksCollection<StreakDoc>(db).bulkWrite(ops, { ordered: false });
  }
}

/** Crises of the detector's definition that ended inside the longest cooldown window. */
async function loadRecentlyResolved(
  db: Db,
  spec: DetectorSpec,
  turn: number,
  needed: boolean
): Promise<ResolvedCrisisRecord[]> {
  if (!needed) return [];
  const cooldown =
    getCrisisDefinition(spec.definitionId)?.reopenCooldownTurns ?? DEFAULT_REOPEN_COOLDOWN_TURNS;
  const rows = await crisesCollection(db)
    .find(
      {
        status: "resolved",
        "v2.definitionId": spec.definitionId,
        endTurn: { $gt: turn - cooldown },
      },
      { projection: { endTurn: 1, countryIds: 1, regionIds: 1 } }
    )
    .toArray();
  return rows.map((row) => ({
    endTurn: row.endTurn ?? turn,
    countryIds: row.countryIds ?? [],
    regionIds: row.regionIds ?? [],
  }));
}

/** Turns one source into an open-candidate provider that keeps its own streaks. */
export function createDetectorProvider(source: DetectorSource): CrisisOpenCandidateProvider {
  const { spec } = source;
  return {
    id: spec.id,
    async load({ db, turn }) {
      const world = await loadDetectorWorld(db, turn);
      const [readings, byDetector] = await Promise.all([
        source.read(world),
        loadStreaksByDetector(db, turn),
      ]);
      const stored = byDetector.get(spec.id) ?? [];
      const previous = new Map(
        stored.map((doc) => [doc.key, { count: doc.count, lastTurn: doc.lastTurn }])
      );
      const step = stepDetector(spec, readings, previous, turn);
      await saveStreaks(db, spec, step.streaks, previous, step.cleared);
      const cooling = await loadRecentlyResolved(db, spec, turn, step.proposals.length > 0);
      const cooldown =
        getCrisisDefinition(spec.definitionId)?.reopenCooldownTurns ??
        DEFAULT_REOPEN_COOLDOWN_TURNS;
      const open = step.proposals.filter(
        ({ reading }) => !reopenCooldownActive(reading, cooling, cooldown, turn)
      );
      return open.map(({ reading, excess }): CrisisOpenCandidate => ({
        key: `${spec.id}|${reading.key}`,
        definitionId: spec.definitionId,
        scope: spec.scope,
        countryIds: reading.countryIds,
        regionIds: reading.regionIds,
        priority: spec.priority + Math.min(excess, 1),
      }));
    },
  };
}

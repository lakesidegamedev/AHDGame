import { decodeStateMetricSnapshots } from "@/lib/db/sectorSnapshot";
import {
  appendTurnHistory,
  turnHistoryAlreadyPublished,
  uniqueTurnHistory,
} from "@/lib/turn/rules/turnHistory";
import type { Db, AnyBulkWriteOperation } from "mongodb";
import type { MetricCategoryId } from "@/lib/db/types/stateMetrics";
import { NATIONAL_SCOPE } from "@/lib/constants/nationalScope";
import { isMacroMetricPath } from "@/lib/macroMetrics/paths";
import { macroMetricsHistoryCollection } from "@/lib/db/repositories/macroMetricsHistory";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { runInLanes } from "@/lib/turn/settlementLanes";

export const METRIC_HISTORY_CAP = 96; // 2 in-game years (48 turns/year)

const METRIC_CATEGORIES: MetricCategoryId[] = [
  "economic",
  "education",
  "healthcare",
  "infrastructure",
  "publicSafety",
  "environment",
  "social",
  "governance",
  "population",
  "mediaInformation",
];

// Keep dynamic metric keys while dropping metadata such as trends and baselines.
const METRIC_VALUE_PROJECTION = Object.fromEntries(
  METRIC_CATEGORIES.map((category) => {
    const path = `$${category}`;
    return [
      category,
      {
        $cond: [
          { $eq: [{ $type: path }, "object"] },
          {
            $arrayToObject: {
              $map: {
                input: { $objectToArray: path },
                as: "metric",
                in: { k: "$$metric.k", v: { value: "$$metric.v.value" } },
              },
            },
          },
          path,
        ],
      },
    ];
  })
);

type HistoryPoint = { turn: number; value: number };
type MetricHistoryDoc = { _id: string } & Partial<
  Record<MetricCategoryId, Record<string, HistoryPoint[]>>
>;

type Reading = { path: string; value: number };
type RegionHistory = { id: string; readings: Reading[]; categories: string[]; simpleKeys: boolean };
type HistoryWrite = AnyBulkWriteOperation<MetricHistoryDoc>;

// A modifier update avoids rebuilding all the arrays through an aggregation
// pipeline. Require ordinary objects, existing arrays and the same per-series
// turn guard in the atomic match. Missing or mixed series use the pipeline.
function seriesGuard(row: RegionHistory, turn: number) {
  const conditions: Record<string, unknown>[] = row.categories.map((category) => ({
    $eq: [{ $type: `$${category}` }, "object"],
  }));
  const paths = row.readings.map(({ path }) => path);
  for (const path of paths) conditions.push({ $isArray: `$${path}` });
  conditions.push({ $not: [turnHistoryAlreadyPublished(paths, turn)] });
  return { $and: conditions };
}

// Simple keys make paths unambiguous. Matching paths imply the same categories.
// Share only the immutable predicate within a batch. Each region has its own points.
function existingWrites(batch: RegionHistory[], turn: number): HistoryWrite[] {
  let previous: Reading[] | undefined;
  let guard: ReturnType<typeof seriesGuard>;
  return batch.map((row) => {
    const push: Record<string, { $each: HistoryPoint[]; $slice: number }> = {};
    let matches = previous?.length === row.readings.length;
    for (let i = 0; i < row.readings.length; i++) {
      const { path, value } = row.readings[i];
      if (matches && previous?.[i].path !== path) matches = false;
      push[path] = { $each: [{ turn, value }], $slice: -METRIC_HISTORY_CAP };
    }
    if (!matches) {
      previous = row.readings;
      guard = seriesGuard(row, turn);
    }
    return {
      updateOne: { filter: { _id: row.id, $expr: guard }, update: { $push: push } },
    };
  });
}

function appendBySeries(row: RegionHistory, turn: number): HistoryWrite {
  const historySet: Record<string, unknown> = {};
  for (const { path, value } of row.readings) {
    historySet[path] = appendTurnHistory(path, { turn, value }, METRIC_HISTORY_CAP);
  }
  return { updateOne: { filter: { _id: row.id }, update: [{ $set: historySet }], upsert: true } };
}

/**
 * Snapshot current metric values for all states into the macroMetricsHistory collection.
 * Each state document stores per-metric arrays capped at METRIC_HISTORY_CAP entries.
 * Called each turn after policyEffects are applied.
 *
 * Also snapshots the precomputed country-level docs under ids like "uk_national"
 * and "federal" so national metric detail pages can show history.
 *
 * Document shape:
 * {
 *   _id: "TX",
 *   economic: { unemploymentRate: [{ turn: 1, value: 8.2 }, ...] },
 *   ...
 * }
 */
export async function snapshotMetricHistory(db: Db, turn: number): Promise<number> {
  const docs = decodeStateMetricSnapshots(
    await macroMetricsCollection(db)
      .find<Buffer>(
        {},
        {
          raw: true,
          projection: METRIC_VALUE_PROJECTION,
          batchSize: 10_000,
        }
      )
      .toArray()
  );

  const rows: RegionHistory[] = [];
  for (const metrics of docs) {
    const readings: Reading[] = [];
    const categories: string[] = [];
    let simpleKeys = true;
    for (const category of METRIC_CATEGORIES) {
      const values = metrics[category] as Record<string, { value: number }> | undefined;
      if (!values) continue;
      const before = readings.length;
      for (const [key, metric] of Object.entries(values)) {
        if (typeof metric?.value !== "number" || !Number.isFinite(metric.value)) continue;
        if (!key || key.startsWith("$") || key.includes(".")) simpleKeys = false;
        readings.push({ path: `${category}.${key}`, value: metric.value });
      }
      if (readings.length > before) categories.push(category);
    }
    if (readings.length) rows.push({ id: String(metrics._id), readings, categories, simpleKeys });
  }
  const chunkSize = 50;
  const batches = Array.from({ length: Math.ceil(rows.length / chunkSize) }, (_, index) =>
    rows.slice(index * chunkSize, (index + 1) * chunkSize)
  );
  const history = macroMetricsHistoryCollection<MetricHistoryDoc>(db);
  await runInLanes(batches, 2, async (batch) => {
    if (batch.every((row) => row.simpleKeys)) {
      const result = await history.bulkWrite(existingWrites(batch, turn), { ordered: false });
      if (result.matchedCount === batch.length) return;
    }
    // A bulk result has no list of misses. Points already appended in this
    // batch are protected by the same first-publication rule on retry.
    await history.bulkWrite(
      batch.map((row) => appendBySeries(row, turn)),
      { ordered: false }
    );
  });
  return rows.length;
}

/**
 * Fetch history for a single metric in a single state.
 * Returns entries sorted oldest→newest.
 */
export async function getMetricHistory(
  db: Db,
  stateId: string,
  category: MetricCategoryId,
  metricId: string
): Promise<Array<{ turn: number; value: number }>> {
  // National-scope IDs are lowercase; regular state IDs are uppercase
  const docId = stateId in NATIONAL_SCOPE ? stateId : stateId.toUpperCase();
  // SP5: macro categories read their own history store.
  const historyCollection = isMacroMetricPath(`${category}.${metricId}`)
    ? "macroMetricsHistory"
    : "stateMetricHistory";
  const doc = await db
    .collection<MetricHistoryDoc>(historyCollection)
    .findOne({ _id: docId }, { projection: { [`${category}.${metricId}`]: 1 } });

  const arr = doc?.[category];
  if (!arr || typeof arr !== "object") return [];
  const history = arr[metricId];
  if (!Array.isArray(history)) return [];
  return uniqueTurnHistory(
    history.filter((point) => typeof point?.value === "number" && Number.isFinite(point.value))
  );
}

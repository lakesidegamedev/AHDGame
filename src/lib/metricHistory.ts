import { appendTurnHistory, uniqueTurnHistory } from "@/lib/turn/rules/turnHistory";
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

// stateMetricHistory documents use string state IDs as _id
interface MetricHistoryDoc {
  _id: string;
  [key: string]: unknown;
}

/**
 * Snapshot current metric values for all states into the stateMetricHistory collection.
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
  const docs = await macroMetricsCollection(db)
    .find(
      {},
      {
        projection: METRIC_VALUE_PROJECTION,
        batchSize: 10_000,
      }
    )
    .toArray();

  const ops: AnyBulkWriteOperation<MetricHistoryDoc>[] = [];
  for (const metrics of docs) {
    const historySet: Record<string, unknown> = {};
    for (const category of METRIC_CATEGORIES) {
      const values = metrics[category] as Record<string, { value: number }> | undefined;
      if (!values) continue;
      for (const [key, metric] of Object.entries(values)) {
        if (typeof metric?.value !== "number" || !Number.isFinite(metric.value)) continue;
        const path = `${category}.${key}`;
        historySet[path] = appendTurnHistory(
          path,
          { turn, value: metric.value },
          METRIC_HISTORY_CAP
        );
      }
    }
    if (Object.keys(historySet).length === 0) continue;
    ops.push({
      updateOne: {
        filter: { _id: String(metrics._id) },
        update: [{ $set: historySet }],
        upsert: true,
      },
    });
  }
  const chunkSize = 50;
  const batches = Array.from({ length: Math.ceil(ops.length / chunkSize) }, (_, index) =>
    ops.slice(index * chunkSize, (index + 1) * chunkSize)
  );
  const history = macroMetricsHistoryCollection<MetricHistoryDoc>(db);
  await runInLanes(batches, 2, async (batch) => {
    await history.bulkWrite(batch, { ordered: false });
  });
  return ops.length;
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

  const arr = (doc as Record<string, unknown> | null)?.[category];
  if (!arr || typeof arr !== "object") return [];
  const history = (arr as Record<string, unknown>)[metricId];
  if (!Array.isArray(history)) return [];
  return uniqueTurnHistory(
    (history as Array<{ turn: number; value: number }>).filter(
      (point) => typeof point?.value === "number" && Number.isFinite(point.value)
    )
  );
}

import type { Db, Document, ObjectId } from "mongodb";
import type { GameState } from "@/lib/db/types/gameState";
import { getCorporationsCollection } from "@/lib/db/collections/corporations";
import { wealthListSnapshotsCollection } from "@/lib/db/repositories/wealthListSnapshots";
import { turnLogsCollection } from "@/lib/db/repositories/turnLogs";
import { createTurnLogRepairFilter } from "@/lib/time/gameTime";
import type { RetentionCollection } from "./policy";
import {
  CORPORATION_PORTFOLIO_CHART_ROWS,
  TURN_LOG_MIN_AGE_MS,
  WEALTH_LIST_CHANGE_LOOKBACK_TURNS,
} from "./rules/historyWindows";

const NO_MATCH = { _id: { $exists: false } };
const FLOOR_LOOKUP_LIMIT_MS = 10_000;

type HistoryFloor<GroupId> = { _id: GroupId; floor: { turn: number }[] };

function beforeGroupFloors<GroupId>(
  rows: HistoryFloor<GroupId>[],
  groupField: string,
  cutoff: number
): Document {
  const ranges = rows.flatMap(({ _id, floor: [point] }) =>
    Number.isSafeInteger(point?.turn)
      ? [{ [groupField]: _id, turn: { $lt: Math.min(cutoff, point.turn) } }]
      : []
  );
  return ranges.length ? { $or: ranges } : NO_MATCH;
}

export async function boundedHistoryFilter(
  db: Db,
  collection: RetentionCollection,
  cutoff: number,
  now: number,
  state: Pick<GameState, "iteration">
): Promise<Document> {
  if (!Number.isSafeInteger(cutoff) || cutoff <= 1) return NO_MATCH;

  switch (collection) {
    case "analyticsRecords":
      return { _id: { $regex: /^posthog-event:[0-9a-f]{64}$/ }, value: { $gt: 0, $lt: cutoff } };
    case "turnLogs": {
      const latest = await turnLogsCollection(db).findOne(createTurnLogRepairFilter(state), {
        sort: { turn: -1, gameTime: -1 },
        projection: { turn: 1 },
      });
      if (!latest || !Number.isSafeInteger(latest.turn)) return NO_MATCH;
      return {
        turn: { $lt: Math.min(cutoff, latest.turn) },
        createdAt: { $lt: new Date(now - TURN_LOG_MIN_AGE_MS) },
      };
    }
    case "corporationPortfolioHistory": {
      const corps = await getCorporationsCollection(db);
      const rows = await corps
        .aggregate<HistoryFloor<ObjectId>>(
          [
            { $project: { _id: 1 } },
            {
              $lookup: {
                from: "corporationPortfolioHistory",
                localField: "_id",
                foreignField: "corporationId",
                pipeline: [
                  { $sort: { turn: -1 } },
                  { $skip: CORPORATION_PORTFOLIO_CHART_ROWS - 1 },
                  { $limit: 1 },
                  { $project: { _id: 0, turn: 1 } },
                ],
                as: "floor",
              },
            },
          ],
          { maxTimeMS: FLOOR_LOOKUP_LIMIT_MS }
        )
        .toArray();
      return beforeGroupFloors(rows, "corporationId", cutoff);
    }
    case "wealthListHistory": {
      const rows = await wealthListSnapshotsCollection(db)
        .aggregate<HistoryFloor<string>>(
          [
            { $project: { turn: 1 } },
            {
              $lookup: {
                from: "wealthListHistory",
                localField: "_id",
                foreignField: "exchange",
                let: {
                  target: {
                    $max: [1, { $subtract: ["$turn", WEALTH_LIST_CHANGE_LOOKBACK_TURNS] }],
                  },
                },
                pipeline: [
                  { $match: { $expr: { $lte: ["$turn", "$$target"] } } },
                  { $sort: { turn: -1 } },
                  { $limit: 1 },
                  { $project: { _id: 0, turn: 1 } },
                ],
                as: "floor",
              },
            },
          ],
          { maxTimeMS: FLOOR_LOOKUP_LIMIT_MS }
        )
        .toArray();
      return beforeGroupFloors(rows, "exchange", cutoff);
    }
    default:
      return { turn: { $lt: cutoff } };
  }
}

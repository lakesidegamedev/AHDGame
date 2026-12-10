import type { Db } from "mongodb";
import { ensureIndex } from "./helpers";

export const WIRE_EVENTS_TTL_SECONDS = 48 * 60 * 60;
export const WIRE_EVENTS_TTL_NAME = "timestamp_1";

export const PRIMARY_SNAPSHOT_RETENTION_INDEX = {
  collection: "primarySnapshots",
  keys: { recordedAt: 1 } as const,
  options: { name: "primarySnapshots_recordedAt" },
};

export async function seedRetentionIndexes(db: Db, log: (msg: string) => void) {
  const { collection, keys, options } = PRIMARY_SNAPSHOT_RETENTION_INDEX;
  await ensureIndex(db, collection, keys, options, log);
  await ensureIndex(
    db,
    "wireEvents",
    { timestamp: 1 },
    { name: WIRE_EVENTS_TTL_NAME, expireAfterSeconds: WIRE_EVENTS_TTL_SECONDS },
    log
  );
  await ensureIndex(
    db,
    "corporationPortfolioHistory",
    { corporationId: 1, turn: -1 },
    { name: "corporationPortfolioHistory_corporation_turn" },
    log
  );
  await ensureIndex(db, "analyticsRecords", { value: 1 }, { name: "analyticsRecords_value" }, log);
  await ensureIndex(
    db,
    "turnLogs",
    { createdAt: 1, turn: 1 },
    { name: "turnLogs_createdAt_turn" },
    log
  );
}

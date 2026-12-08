import type { Db } from "mongodb";
import { ensureIndex } from "./helpers";

export const WIRE_EVENTS_TTL_SECONDS = 48 * 60 * 60;
export const WIRE_EVENTS_TTL_NAME = "timestamp_1";

export async function seedRetentionIndexes(db: Db, log: (msg: string) => void) {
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

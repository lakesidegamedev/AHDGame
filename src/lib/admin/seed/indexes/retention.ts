import type { Db } from "mongodb";
import type { IndexPlan } from "@/lib/migrations/indexPlans";
import { DOWNSAMPLE_ARCHIVE_KEY } from "@/lib/retention/policy";
import { ensureIndex } from "./helpers";

export const WIRE_EVENTS_TTL_SECONDS = 48 * 60 * 60;
export const WIRE_EVENTS_TTL_NAME = "timestamp_1";

export const PRIMARY_SNAPSHOT_RETENTION_INDEX = {
  collection: "primarySnapshots",
  keys: { recordedAt: 1 } as const,
  options: { name: "primarySnapshots_recordedAt" },
};

export const ACTION_LOG_RETENTION_INDEXES: readonly IndexPlan[] = [
  {
    collection: "actionArchiveReceipts",
    keys: { expiresAt: 1 } as const,
    options: { name: "actionArchiveReceipts_expiry" },
  },
  {
    collection: "actionLogs",
    keys: { createdAt: 1 } as const,
    options: { name: "actionLogs_retention_createdAt" },
  },
  {
    collection: "actionLogArchives",
    keys: { characterId: 1, firstId: 1 } as const,
    options: { name: "actionLogArchives_character_firstId" },
  },
  {
    collection: "actionLogArchives",
    keys: { userId: 1, firstId: 1 } as const,
    options: { name: "actionLogArchives_user_firstId" },
  },
  {
    collection: "actionLogArchives",
    keys: { firstId: 1 } as const,
    options: { name: "actionLogArchives_firstId" },
  },
  {
    collection: "actionLogArchives",
    keys: { lastId: -1 } as const,
    options: { name: "actionLogArchives_lastId" },
  },
  {
    collection: "actionLogArchives",
    keys: { lastAt: 1, firstAt: 1 } as const,
    options: { name: "actionLogArchives_dates" },
  },
];

const DOWNSAMPLE_RETENTION_KEYS = { [DOWNSAMPLE_ARCHIVE_KEY]: 1, turn: 1, _id: 1 } as const;
export const DOWNSAMPLE_RETENTION_INDEXES: readonly IndexPlan[] = [
  {
    collection: "indexFundSnapshots",
    keys: DOWNSAMPLE_RETENTION_KEYS,
    options: { name: "indexFundSnapshots_retention_candidates" },
  },
  {
    collection: "orgRegLedger",
    keys: DOWNSAMPLE_RETENTION_KEYS,
    options: { name: "orgRegLedger_retention_candidates" },
  },
  {
    collection: "partyPoliticalStrengthLedger",
    keys: DOWNSAMPLE_RETENTION_KEYS,
    options: { name: "partyPoliticalStrengthLedger_retention_candidates" },
  },
];

export async function seedRetentionIndexes(db: Db, log: (msg: string) => void) {
  const { collection, keys, options } = PRIMARY_SNAPSHOT_RETENTION_INDEX;
  await ensureIndex(db, collection, keys, options, log);
  for (const index of [...ACTION_LOG_RETENTION_INDEXES, ...DOWNSAMPLE_RETENTION_INDEXES]) {
    await ensureIndex(db, index.collection, index.keys, index.options, log);
  }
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

import { createPlannedIndexes } from "../indexPlans";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-10-primary-snapshot-retention-index",
  description: "Index primary snapshots and action history for bounded archive scans.",
  idempotent: true,
  execute: (db, { dryRun }) =>
    createPlannedIndexes(db, dryRun, [
      {
        collection: "primarySnapshots",
        keys: { recordedAt: 1 },
        options: { name: "primarySnapshots_recordedAt" },
      },
      {
        collection: "actionArchiveReceipts",
        keys: { expiresAt: 1 },
        options: { name: "actionArchiveReceipts_expiry" },
      },
      {
        collection: "actionLogs",
        keys: { createdAt: 1 },
        options: { name: "actionLogs_retention_createdAt" },
      },
      {
        collection: "actionLogArchives",
        keys: { characterId: 1, firstId: 1 },
        options: { name: "actionLogArchives_character_firstId" },
      },
      {
        collection: "actionLogArchives",
        keys: { userId: 1, firstId: 1 },
        options: { name: "actionLogArchives_user_firstId" },
      },
      {
        collection: "actionLogArchives",
        keys: { firstId: 1 },
        options: { name: "actionLogArchives_firstId" },
      },
      {
        collection: "actionLogArchives",
        keys: { lastId: -1 },
        options: { name: "actionLogArchives_lastId" },
      },
      {
        collection: "actionLogArchives",
        keys: { lastAt: 1, firstAt: 1 },
        options: { name: "actionLogArchives_dates" },
      },
    ]),
};

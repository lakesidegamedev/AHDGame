import { PRIMARY_SNAPSHOT_RETENTION_INDEX } from "@/lib/admin/seed/indexes/retention";
import { createPlannedIndexes } from "../indexPlans";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-10-primary-snapshot-retention-index",
  description: "Index primary snapshots by recordedAt for bounded archive scans.",
  idempotent: true,
  execute: (db, { dryRun }) => createPlannedIndexes(db, dryRun, [PRIMARY_SNAPSHOT_RETENTION_INDEX]),
};

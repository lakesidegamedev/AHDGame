import { DOWNSAMPLE_RETENTION_INDEXES } from "@/lib/admin/seed/indexes/retention";
import { createPlannedIndexes } from "../indexPlans";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-15-downsample-retention-indexes",
  description: "Index uncovered history rows for bounded downsample scans.",
  idempotent: true,
  execute: (db, { dryRun }) => createPlannedIndexes(db, dryRun, DOWNSAMPLE_RETENTION_INDEXES),
};

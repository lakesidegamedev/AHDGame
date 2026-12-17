import { TURN_REPORT_INDEXES } from "@/lib/admin/seed/indexes/turnReports";
import { createPlannedIndexes } from "../indexPlans";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-16-turn-report-indexes",
  description: "Restore the filled order and transfer pricing audit indexes on existing worlds.",
  idempotent: true,
  execute: (db, { dryRun }) => createPlannedIndexes(db, dryRun, TURN_REPORT_INDEXES),
};

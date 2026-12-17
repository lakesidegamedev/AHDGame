import { POLITICAL_GROUP_INDEXES } from "@/lib/admin/seed/indexes/politicalGroups";
import { createPlannedIndexes } from "../indexPlans";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-17-political-group-indexes",
  description: "Install political group uniqueness and lookup indexes in existing worlds.",
  idempotent: true,
  execute: (db, { dryRun }) => createPlannedIndexes(db, dryRun, POLITICAL_GROUP_INDEXES),
};

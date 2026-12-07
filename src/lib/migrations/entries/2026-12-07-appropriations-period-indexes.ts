import { SUPPLY_BILL_PERIOD_INDEXES } from "@/lib/appropriations/indexes";
import { createPlannedIndexes } from "../indexPlans";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-07-appropriations-period-indexes",
  description: "Index national and regional appropriations bills for fiscal-period lookups.",
  idempotent: true,
  execute: (db, ctx) =>
    createPlannedIndexes(
      db,
      ctx.dryRun,
      SUPPLY_BILL_PERIOD_INDEXES.map(({ collection, key, name, partialFilterExpression }) => ({
        collection,
        keys: key,
        options: { name, partialFilterExpression },
      }))
    ),
};

import {
  BILLS_APPROPRIATIONS_PERIOD_INDEX,
  STATE_BILLS_APPROPRIATIONS_PERIOD_INDEX,
} from "@/lib/appropriations/indexes";
import { createPlannedIndexes } from "../indexPlans";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-07-appropriations-period-indexes",
  description: "Index national and regional appropriations bills for fiscal-period lookups.",
  idempotent: true,
  execute: (db, ctx) =>
    createPlannedIndexes(db, ctx.dryRun, [
      {
        collection: "bills",
        keys: BILLS_APPROPRIATIONS_PERIOD_INDEX.key,
        options: {
          name: BILLS_APPROPRIATIONS_PERIOD_INDEX.name,
          partialFilterExpression: BILLS_APPROPRIATIONS_PERIOD_INDEX.partialFilterExpression,
        },
      },
      {
        collection: "stateBills",
        keys: STATE_BILLS_APPROPRIATIONS_PERIOD_INDEX.key,
        options: {
          name: STATE_BILLS_APPROPRIATIONS_PERIOD_INDEX.name,
          partialFilterExpression: STATE_BILLS_APPROPRIATIONS_PERIOD_INDEX.partialFilterExpression,
        },
      },
    ]),
};

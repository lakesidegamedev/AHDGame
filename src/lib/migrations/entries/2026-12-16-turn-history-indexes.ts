import { createPlannedIndexes, type IndexPlan } from "../indexPlans";
import type { Migration } from "../types";

// Existing worlds can have only the per-commodity and per-currency indexes.
// Restore the same turn lookups used by fresh worlds without changing rows.
const plans: IndexPlan[] = ["commodityFlows", "commoditySourcingFlows", "moneySupplySnapshots"].map(
  (collection) => ({
    collection,
    keys: { turn: -1 },
    options: { name: collection + "_turn" },
  })
);

export const migration: Migration = {
  id: "2026-12-16-turn-history-indexes",
  description: "Restore turn indexes for commodity flows, sourcing and money supply history.",
  idempotent: true,
  execute: (db, { dryRun }) => createPlannedIndexes(db, dryRun, plans),
};

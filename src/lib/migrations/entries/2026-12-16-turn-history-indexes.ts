import { createPlannedIndexes, type IndexPlan } from "../indexPlans";
import type { Migration } from "../types";

// Existing worlds can have only the per-commodity and per-currency indexes.
// Restore the same turn lookups used by fresh worlds without changing rows.
const plans: IndexPlan[] = [
  {
    collection: "commodityFlows",
    keys: { turn: -1 },
    options: { name: "commodityFlows_turn" },
  },
  {
    collection: "commoditySourcingFlows",
    keys: { turn: -1 },
    options: { name: "commoditySourcingFlows_turn" },
  },
  {
    collection: "moneySupplySnapshots",
    keys: { turn: -1 },
    options: { name: "moneySupplySnapshots_turn" },
  },
];

export const migration: Migration = {
  id: "2026-12-16-turn-history-indexes",
  description: "Restore turn indexes for commodity flows, sourcing and money supply history.",
  idempotent: true,
  execute: (db, { dryRun }) => createPlannedIndexes(db, dryRun, plans),
};

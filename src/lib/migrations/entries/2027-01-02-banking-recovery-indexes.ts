import {
  BANK_MONEY_MOVE_OPEN_CREATED_AT_TURN_INDEX,
  CORPORATIONS_RESOLUTION_CLAIMED_INDEX,
} from "@/lib/banking/bankMoneyMoveIndexes";
import { createPlannedIndexes, type IndexPlan } from "../indexPlans";
import type { Migration } from "../types";

export const BANKING_RECOVERY_INDEXES_PLANS: readonly IndexPlan[] = [
  {
    collection: CORPORATIONS_RESOLUTION_CLAIMED_INDEX.collection,
    keys: CORPORATIONS_RESOLUTION_CLAIMED_INDEX.keys,
    options: CORPORATIONS_RESOLUTION_CLAIMED_INDEX.options,
  },
  {
    collection: BANK_MONEY_MOVE_OPEN_CREATED_AT_TURN_INDEX.collection,
    keys: BANK_MONEY_MOVE_OPEN_CREATED_AT_TURN_INDEX.keys,
    options: BANK_MONEY_MOVE_OPEN_CREATED_AT_TURN_INDEX.options,
  },
];

export const migration: Migration = {
  id: "2027-01-02-banking-recovery-indexes",
  description:
    "Add partial indexes for unresolved bank estate claims and oldest-first open/partial banking money moves.",
  idempotent: true,
  execute: async (db, ctx) => createPlannedIndexes(db, ctx.dryRun, BANKING_RECOVERY_INDEXES_PLANS),
};

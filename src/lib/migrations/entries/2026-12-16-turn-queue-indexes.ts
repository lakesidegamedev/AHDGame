import {
  COUPON_RECEIPT_INDEXES,
  OPEN_REDEMPTIONS_INDEX,
} from "@/lib/admin/seed/indexes/turnQueues";
import { createPlannedIndexes } from "../indexPlans";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-16-turn-queue-indexes",
  description: "Index grouped sovereign coupon receipts and open fund redemptions.",
  idempotent: true,
  execute: (db, { dryRun }) =>
    createPlannedIndexes(db, dryRun, [...COUPON_RECEIPT_INDEXES, OPEN_REDEMPTIONS_INDEX]),
};

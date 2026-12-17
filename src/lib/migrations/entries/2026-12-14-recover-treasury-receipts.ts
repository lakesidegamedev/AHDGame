import { reconcileLegacyTreasuryCashIntoReset } from "@/lib/resetFinance/reconcileLegacyTreasuryCash";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-14-recover-treasury-receipts",
  description:
    "Move residual operating tax receipts into the active national treasury after fixing payment routing.",
  idempotent: true,
  execute: (db, ctx) =>
    reconcileLegacyTreasuryCashIntoReset(db, { dryRun: ctx.dryRun, recovery: true }),
};

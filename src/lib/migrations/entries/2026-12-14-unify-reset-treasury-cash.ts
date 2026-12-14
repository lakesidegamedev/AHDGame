import type { Db } from "mongodb";
import { reconcileLegacyTreasuryCashIntoReset } from "@/lib/resetFinance/reconcileLegacyTreasuryCash";
import type { Migration, MigrationResult } from "../types";

export const migration: Migration = {
  id: "2026-12-14-unify-reset-treasury-cash",
  description:
    "Fold any remaining non-zero legacy federalBudget.treasuryCashLocal balances into active resetNationalTreasuries.cash rows and zero legacy treasuryCashLocal.",
  idempotent: true,
  execute: async (db: Db, ctx): Promise<MigrationResult> => {
    return reconcileLegacyTreasuryCashIntoReset(db, { dryRun: ctx.dryRun });
  },
};

import { LOAN_QUOTE_INDEXES } from "@/lib/admin/seed/indexes/loanQuotes";
import { createPlannedIndexes } from "../indexPlans";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-17-loan-quote-indexes",
  description: "Index corporate borrowing and commercial interest benchmarks by currency.",
  idempotent: true,
  execute: (db, { dryRun }) => createPlannedIndexes(db, dryRun, LOAN_QUOTE_INDEXES),
};

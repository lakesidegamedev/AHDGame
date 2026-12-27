import { createPlannedIndexes, type IndexPlan } from "../indexPlans";
import type { Migration } from "../types";

export const AUDIT_124_INDEXES_PLANS: readonly IndexPlan[] = [
  {
    collection: "corporateSectors",
    keys: { representingUnionId: 1 },
    options: {
      name: "corporateSectors_representingUnionId_null_partial",
      partialFilterExpression: { representingUnionId: null },
    },
  },
  {
    collection: "constitutionalChallenges",
    keys: { countryId: 1, filedAtTurn: -1, createdAt: -1 },
    options: { name: "constitutionalChallenges_countryId_filedAtTurn_createdAt" },
  },
  {
    collection: "tradeEmbargoes",
    keys: { targetCountry: 1, expiresTurn: 1 },
    options: { name: "tradeEmbargoes_target_expiry" },
  },
];

export const migration: Migration = {
  id: "2026-12-27-audit-124-indexes",
  description:
    "Add partial representingUnionId, constitutionalChallenges sort, and tradeEmbargoes target indexes identified in the 1.24 audit.",
  idempotent: true,
  execute: async (db, ctx) => createPlannedIndexes(db, ctx.dryRun, AUDIT_124_INDEXES_PLANS),
};

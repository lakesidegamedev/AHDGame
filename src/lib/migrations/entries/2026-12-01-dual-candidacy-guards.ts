import { ensureBoundedNpcCandidateGuards } from "@/lib/admin/seed/indexes/boundedNpcCandidates";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-01-dual-candidacy-guards",
  description: "Install complementary active-candidacy guards before retiring the old guard.",
  idempotent: true,
  execute: async (db, ctx) => {
    if (!ctx.dryRun) await ensureBoundedNpcCandidateGuards(db);
    return {
      notes: [ctx.dryRun ? "Would install candidacy guards" : "Verified candidacy guards"],
    };
  },
};

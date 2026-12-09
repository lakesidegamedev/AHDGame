import type { Migration } from "../types";
import { nppInfluenceAttemptsCollection } from "@/lib/db/repositories/nppInfluenceAttempts";
export const migration: Migration = {
  id: "2026-12-01-npp-public-positions-index",
  description: "Index public election statements by race.",
  idempotent: true,
  execute: async (db, ctx) => {
    if (!ctx.dryRun)
      await nppInfluenceAttemptsCollection(db).createIndex(
        { "publicElectionPosition.electionId": 1, createdAt: -1 },
        { name: "nppInfluenceAttempts_public_election" }
      );
    return {
      documentsScanned: 0,
      documentsUpdated: 0,
      notes: [
        ctx.dryRun
          ? "Would create public positions index"
          : "Created or verified public positions index",
      ],
    };
  },
};

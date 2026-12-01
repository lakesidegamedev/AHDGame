import { ensureFundsVoteIndexes } from "@/lib/parties/fundsVoteIndexes";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-11-30-party-funds-vote-index",
  description: "Index pending party funding votes ready for settlement.",
  idempotent: true,
  execute: async (db, ctx) => {
    if (!ctx.dryRun) await ensureFundsVoteIndexes(db);
    return {
      documentsScanned: 0,
      documentsUpdated: 0,
      notes: [
        ctx.dryRun
          ? "Would create funding vote retry index"
          : "Created or verified funding vote retry index",
      ],
    };
  },
};

import type { Migration } from "../types";
import { cabinetDirectives } from "@/lib/cabinet/directives/store";

export const migration: Migration = {
  id: "2026-12-01-cabinet-directives-index",
  description: "Index cabinet directives by office and status.",
  idempotent: true,
  execute: async (db, ctx) => {
    if (!ctx.dryRun) {
      await cabinetDirectives(db).createIndex(
        { countryId: 1, positionId: 1, memberId: 1, status: 1, createdAt: -1 },
        { name: "cabinetDirectives_office_status" }
      );
    }
    return {
      documentsScanned: 0,
      documentsUpdated: 0,
      notes: [ctx.dryRun ? "Would create directive index" : "Created or verified directive index"],
    };
  },
};

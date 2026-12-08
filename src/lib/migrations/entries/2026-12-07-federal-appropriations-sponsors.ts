import {
  FEDERAL_SUPPLY_PARTY_NPP_INDEX,
  NATIONAL_PARTY_NPP_INDEX,
} from "@/lib/legislature/nationalPartyNppIndex";
import { billsCollection } from "@/lib/db/repositories/bills";
import { createPlannedIndexes } from "../indexPlans";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-07-federal-appropriations-sponsors",
  description:
    "Preserve ordinary party sponsorship and permit separate regular appropriations and continuing resolutions.",
  idempotent: true,
  async execute(db, ctx) {
    const result = await createPlannedIndexes(
      db,
      ctx.dryRun,
      [NATIONAL_PARTY_NPP_INDEX, FEDERAL_SUPPLY_PARTY_NPP_INDEX].map((index) => ({
        collection: "bills",
        keys: index.key,
        options: index.options,
      }))
    );
    if (!ctx.dryRun) {
      const bills = billsCollection(db);
      if ((await bills.indexes()).some((index) => index.name === "bills_active_party_npp")) {
        await bills.dropIndex("bills_active_party_npp");
      }
    }
    return result;
  },
};

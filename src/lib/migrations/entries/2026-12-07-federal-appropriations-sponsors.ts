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
    const result = await createPlannedIndexes(db, ctx.dryRun, [
      {
        collection: "bills",
        keys: NATIONAL_PARTY_NPP_INDEX.key,
        options: NATIONAL_PARTY_NPP_INDEX.options,
      },
      {
        collection: "bills",
        keys: FEDERAL_SUPPLY_PARTY_NPP_INDEX.key,
        options: FEDERAL_SUPPLY_PARTY_NPP_INDEX.options,
      },
    ]);
    if (!ctx.dryRun) {
      const bills = billsCollection(db);
      if (
        typeof bills.indexes === "function" &&
        (await bills.indexes()).some((index) => index.name === "bills_active_party_npp")
      ) {
        await bills.dropIndex("bills_active_party_npp");
      }
    }
    return result;
  },
};

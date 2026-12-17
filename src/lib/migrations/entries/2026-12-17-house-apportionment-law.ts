import { houseApportionmentLegislation } from "@/lib/countries/us/data/houseApportionmentLegislation";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { withLawAdministration } from "@/lib/governmentFinance/lawAdministrationCatalog";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-17-house-apportionment-law",
  description: "Make the House Apportionment Act available in existing worlds.",
  idempotent: true,
  async execute(db, { dryRun }) {
    if (dryRun) return { documentsInserted: 0 };
    const [{ _id, ...fields }] = withLawAdministration([houseApportionmentLegislation]);
    const result = await legislationTypesCollection(db).updateOne(
      { _id },
      { $setOnInsert: fields },
      { upsert: true }
    );
    return { documentsInserted: result.upsertedCount };
  },
};

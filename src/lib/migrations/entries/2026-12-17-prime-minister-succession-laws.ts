import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { primeMinisterSuccessionLegislationTypes } from "@/lib/legislature/primeMinisterSuccessionLaw";
import { withLawAdministration } from "@/lib/governmentFinance/lawAdministrationCatalog";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-17-prime-minister-succession-laws",
  description: "Add the UK and Japan prime minister succession law to existing worlds.",
  idempotent: true,
  async execute(db, { dryRun }) {
    if (dryRun) return { documentsInserted: 0 };
    const result = await legislationTypesCollection(db).bulkWrite(
      withLawAdministration(primeMinisterSuccessionLegislationTypes).map(({ _id, ...fields }) => ({
        updateOne: { filter: { _id }, update: { $setOnInsert: fields }, upsert: true },
      }))
    );
    return { documentsInserted: result.upsertedCount };
  },
};

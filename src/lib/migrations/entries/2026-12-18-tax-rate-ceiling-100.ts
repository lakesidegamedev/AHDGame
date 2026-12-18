import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import type { Migration } from "../types";

export const migration: Migration = {
  id: "2026-12-18-tax-rate-ceiling-100",
  description: "Remove the sub-100% ceiling on tax-rate sliders in existing worlds.",
  idempotent: true,
  async execute(db, { dryRun }) {
    const filter = { "taxSlider.maxRate": { $exists: true, $lt: 100 } };
    const matched = await legislationTypesCollection(db).countDocuments(filter);
    if (dryRun) return { documentsScanned: matched };
    const result = await legislationTypesCollection(db).updateMany(filter, {
      $set: { "taxSlider.maxRate": 100 },
    });
    return { documentsScanned: matched, documentsUpdated: result.modifiedCount };
  },
};

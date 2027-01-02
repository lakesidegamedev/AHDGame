import type { Db } from "mongodb";
import type { Migration, MigrationResult } from "../types";
import type { LegislationType } from "@/lib/db/types/legislation";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { getProjectedPoliticalLegislationTypes } from "@/lib/admin/seed/seedPoliticalLegislation";
import { universalTaxLegislationTypes } from "@/lib/seeds/shared/universalTaxLegislation";

const US_NEW_TAX_TYPE_IDS: ReadonlySet<string> = new Set([
  "us.tax.exciseDuty",
  "us.tax.carbonTax",
  "us.tax.resourceWindfallTax",
  "us.tax.digitalServicesTax",
  "us.tax.stampDuty",
  "us.tax.bankLevy",
  "us.tax.estateTax",
  "us.tax.wealthTax",
  "us.tax.stateExciseTax",
  "us.tax.stateSeveranceTax",
  "us.tax.stateEstateTax",
]);

/**
 * Full set of standalone universal tax bill definitions to backfill onto
 * existing live worlds: all 344 non-US scope bills plus the US federal and
 * state universal tax bills.
 */
export function getUniversalTaxBackfillTypes(): LegislationType[] {
  const byId = new Map<string, LegislationType>();
  for (const doc of universalTaxLegislationTypes) {
    byId.set(String(doc._id), doc);
  }
  for (const doc of getProjectedPoliticalLegislationTypes()) {
    if (US_NEW_TAX_TYPE_IDS.has(String(doc._id))) {
      byId.set(String(doc._id), doc);
    }
  }
  return [...byId.values()];
}

export async function runBackfillUniversalTaxLegislationTypes(
  db: Db,
  opts: { dryRun?: boolean } = {}
): Promise<MigrationResult> {
  const notes: string[] = [];
  const targets = getUniversalTaxBackfillTypes();
  const collection = legislationTypesCollection(db);
  const existing = await collection
    .find({ _id: { $in: targets.map((t) => t._id) } }, { projection: { _id: 1 } })
    .toArray();
  const existingIds = new Set(existing.map((d) => String(d._id)));
  const missing = targets.filter((t) => !existingIds.has(String(t._id)));

  notes.push(`${targets.length} universal tax legislation types checked.`);
  if (missing.length === 0) {
    notes.push("No missing universal tax legislation types.");
    return { documentsScanned: targets.length, documentsInserted: 0, notes };
  }

  notes.push(`Missing ${missing.length} universal tax legislation types.`);
  if (opts.dryRun) {
    notes.push("Dry run: no writes performed.");
    return { documentsScanned: targets.length, documentsInserted: 0, notes };
  }

  await collection.bulkWrite(
    missing.map((doc) => ({
      updateOne: {
        filter: { _id: doc._id },
        update: { $setOnInsert: doc },
        upsert: true,
      },
    }))
  );

  return {
    documentsScanned: targets.length,
    documentsInserted: missing.length,
    notes,
  };
}

export const migration: Migration = {
  id: "2027-01-02-backfill-universal-tax-legislation-types",
  description:
    "Insert standalone universal tax legislation types across all 44 countries (including US federal and state tax sliders) into existing live worlds via $setOnInsert without touching existing documents.",
  idempotent: true,
  execute: (db, ctx) => runBackfillUniversalTaxLegislationTypes(db, { dryRun: ctx.dryRun }),
};

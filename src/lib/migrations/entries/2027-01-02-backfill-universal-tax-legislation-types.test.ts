import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  getUniversalTaxBackfillTypes,
  migration,
  runBackfillUniversalTaxLegislationTypes,
} from "./2027-01-02-backfill-universal-tax-legislation-types";

describe("2027-01-02-backfill-universal-tax-legislation-types", () => {
  it("inserts all missing standalone universal tax legislation types without overwriting existing docs", async () => {
    const allTargets = getUniversalTaxBackfillTypes();
    // 344 non-US bills (43 scopes x 8 universal taxes) + 11 US federal/state universal tax bills
    expect(allTargets.length).toBeGreaterThanOrEqual(355);

    const memory = createInMemoryDb();
    memory.seed("legislationTypes", [
      {
        _id: "uk.tax.carbonTax",
        name: "Custom Live Carbon Tax",
        category: "tax",
      },
    ]);

    const dry = await runBackfillUniversalTaxLegislationTypes(memory as unknown as Db, {
      dryRun: true,
    });
    expect(dry.documentsScanned).toBe(allTargets.length);
    expect(dry.documentsInserted).toBe(0);

    const first = await migration.execute(memory as unknown as Db, { dryRun: false });
    expect(first.documentsScanned).toBe(allTargets.length);
    expect(first.documentsInserted).toBe(allTargets.length - 1);

    // Existing customized doc must stay untouched.
    const existing = await memory
      .collection("legislationTypes")
      .findOne({ _id: "uk.tax.carbonTax" });
    expect(existing?.name).toBe("Custom Live Carbon Tax");

    // Newly inserted non-US and US docs must be present.
    expect(
      await memory.collection("legislationTypes").findOne({ _id: "de.tax.digitalServicesTax" })
    ).toBeTruthy();
    expect(
      await memory.collection("legislationTypes").findOne({ _id: "us.tax.stateSeveranceTax" })
    ).toBeTruthy();

    // Second pass must be an idempotent no-op.
    const second = await migration.execute(memory as unknown as Db, { dryRun: false });
    expect(second.documentsInserted).toBe(0);
  });
});

import { readFileSync } from "node:fs";
import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { describe, expect, it } from "vitest";
import { PRIMARY_KEY_INDEX_POLICIES } from "../../../../../scripts/architecture/collectionIndexCoverage";
import { ensureAdvertisingAgreementIndexes } from "@/lib/advertising/persistence";
import { collectSeedIndexPlan, type SeedIndexPlanEntry } from "./plan";
import { seedLegacyCollectionBatchTwoIndexes } from "./legacyCollectionsBatchTwo";

const SECONDARY_COLLECTIONS = [
  "acquisitionOffers",
  "advertisingAgreements",
  "advertisingSettlements",
  "alignmentCrises",
  "alignmentPlays",
  "bankFailurePoliticalEvents",
  "bankGuarantees",
  "bankLiquidityOperations",
  "battleDeclarations",
  "battleReports",
  "bgFoundingAssemblyCounts",
  "bgFoundingAssemblyFilingLocks",
  "blackjackPendingWagers",
  "bundestagspraesidentNominations",
  "cabinetEstates",
  "cabinetSettings",
  "characterGenerals",
  "coalitions",
  "committeeAssignments",
  "committeeProposals",
];
const PRIMARY_KEY_COLLECTIONS = [
  "bankCharterHistory",
  "bankingLaws",
  "bg1991ConstitutionalInitiatives",
  "bg1991ConstitutionalProposals",
  "bgAssemblyOfficeArchives",
  "bgFoundingAssemblyOfficeArchives",
  "bgOrdinaryElectionPlans",
  "bundestagspraesidentElections",
  "climateFeedbackState",
  "coldWarTension",
];

function recordingDb(recorded: SeedIndexPlanEntry[]): Db {
  return {
    collection: (collection: string) => ({
      createIndex: async (key: IndexSpecification, options: CreateIndexesOptions = {}) => {
        recorded.push({ collection, key: key as Record<string, unknown>, options });
        return options.name;
      },
    }),
  } as unknown as Db;
}

describe("second legacy collection bootstrap indexes", () => {
  it("registers every secondary index through bootstrap and retires exactly the reviewed exemptions", async () => {
    const recorded: SeedIndexPlanEntry[] = [];
    await seedLegacyCollectionBatchTwoIndexes(recordingDb(recorded), () => {});
    expect([...new Set(recorded.map((entry) => entry.collection))].sort()).toEqual(
      [...SECONDARY_COLLECTIONS].sort()
    );
    const plan = await collectSeedIndexPlan();
    for (const entry of recorded) {
      expect(
        plan.filter(
          (candidate) =>
            candidate.collection === entry.collection &&
            candidate.options.name === entry.options.name
        )
      ).toEqual([entry]);
    }
    const legacy = JSON.parse(
      readFileSync("scripts/architecture/collectionIndexCoverage.legacy.json", "utf8")
    ) as { collections: string[] };
    for (const collection of [...SECONDARY_COLLECTIONS, ...PRIMARY_KEY_COLLECTIONS]) {
      expect(legacy.collections, collection).not.toContain(collection);
    }
    for (const collection of PRIMARY_KEY_COLLECTIONS) {
      expect(PRIMARY_KEY_INDEX_POLICIES[collection], collection).toBeTruthy();
      expect(
        plan.filter((entry) => entry.collection === collection),
        collection
      ).toEqual([]);
    }
  });

  it("preserves the runtime advertising index names, keys and uniqueness guard", async () => {
    const installed: SeedIndexPlanEntry[] = [];
    await ensureAdvertisingAgreementIndexes(recordingDb(installed));
    const plan = await collectSeedIndexPlan();
    for (const entry of installed) expect(plan).toContainEqual(entry);
    const batch: SeedIndexPlanEntry[] = [];
    await seedLegacyCollectionBatchTwoIndexes(recordingDb(batch), () => {});
    expect(batch.filter((entry) => entry.options.unique)).toEqual(
      installed.filter((entry) => entry.options.unique)
    );
  });

  it("indexes all country-feed branches without combining two roster arrays", async () => {
    const plan = await collectSeedIndexPlan();
    const battleKeys = plan
      .filter((entry) => entry.collection === "battleReports")
      .map((entry) => entry.key);
    for (const field of ["declarerCountry", "targetCountry", "attackers", "defenders"]) {
      expect(battleKeys).toContainEqual({ [field]: 1, turn: -1 });
    }
    expect(battleKeys.some((key) => "attackers" in key && "defenders" in key)).toBe(false);
  });
});

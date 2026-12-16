import { readFileSync } from "node:fs";
import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { describe, expect, it } from "vitest";
import { PRIMARY_KEY_INDEX_POLICIES } from "../../../../../scripts/architecture/collectionIndexCoverage";
import { migration as labour } from "@/lib/migrations/entries/2026-08-09-labour-relations-indexes";
import { migration as ratification } from "@/lib/migrations/entries/2026-08-11-ratification-ballot-indexes";
import { migration as listings } from "@/lib/migrations/entries/2026-09-17-supply-listing-indexes";
import { migration as charts } from "@/lib/migrations/entries/2026-09-26-market-chart-indexes";
import { migration as playerReads } from "@/lib/migrations/entries/2026-10-27-player-read-indexes";
import { migration as turnHistory } from "@/lib/migrations/entries/2026-12-16-turn-history-indexes";
import { collectSeedIndexPlan, type SeedIndexPlanEntry } from "./plan";

const REVIEWED_COLLECTIONS = [
  "analyticsRecords",
  "corporationPortfolioHistory",
  "shareTradeHistory",
  "supplyAgreements",
  "partyPoliticalStrengthLedger",
  "nppInfluenceAttempts",
  "marketIndexIntraday",
  "supplyListings",
  "bargainingCampaigns",
  "moneySupplySnapshots",
  "collectiveAgreements",
  "commodityFlows",
  "tradeHistory",
  "fundFloatSettlements",
  "locLedger",
  "enactedLaws",
  "commoditySourcingFlows",
  "debateSessions",
  "savingsLedger",
  "demographicFlowReceipts",
  "countryHistory",
  "partyStrengthPressure",
  "billWhips",
  "congressionalDistricts",
  "ministerialOrders",
];

describe("reviewed legacy collection bootstrap indexes", () => {
  it("covers all 25 collections without legacy exemptions", async () => {
    const plan = await collectSeedIndexPlan();
    const legacy = JSON.parse(
      readFileSync("scripts/architecture/collectionIndexCoverage.legacy.json", "utf8")
    ) as { collections: string[] };
    for (const collection of REVIEWED_COLLECTIONS) {
      expect(legacy.collections, collection).not.toContain(collection);
      if (collection === "fundFloatSettlements") {
        expect(PRIMARY_KEY_INDEX_POLICIES[collection], collection).toBeTruthy();
        expect(plan.filter((entry) => entry.collection === collection)).toEqual([]);
      } else {
        expect(
          plan.some((entry) => entry.collection === collection),
          collection
        ).toBe(true);
      }
    }
  });

  it.each([labour, ratification, listings, charts, playerReads, turnHistory])(
    "restores the target indexes from $id with their existing names and guards",
    async (migration) => {
      const recorded: SeedIndexPlanEntry[] = [];
      const db = {
        collection: (collection: string) => ({
          createIndex: async (key: IndexSpecification, options: CreateIndexesOptions = {}) => {
            recorded.push({ collection, key: key as Record<string, unknown>, options });
            return options.name;
          },
        }),
      } as unknown as Db;
      await migration.execute(db, { dryRun: false });
      const plan = await collectSeedIndexPlan();
      for (const entry of recorded.filter((item) =>
        REVIEWED_COLLECTIONS.includes(item.collection)
      )) {
        // The turn/kind index serves the migration's redundant turn-only index too.
        if (entry.options.name === "shareTradeHistory_turn") {
          expect(plan).toContainEqual(
            expect.objectContaining({ collection: "shareTradeHistory", key: { turn: 1, kind: 1 } })
          );
          continue;
        }
        const restored = plan.find(
          (candidate) =>
            candidate.collection === entry.collection &&
            candidate.options.name === entry.options.name
        );
        expect(restored, `${entry.collection}.${entry.options.name}`).toEqual(entry);
      }
    }
  );

  it("restores runtime and reference-seeder guards with compatible names", async () => {
    const plan = await collectSeedIndexPlan();
    expect(plan).toEqual(
      expect.arrayContaining([
        {
          collection: "congressionalDistricts",
          key: { countryId: 1, stateId: 1, index: 1 },
          options: { name: "countryId_1_stateId_1_index_1", unique: true },
        },
        {
          collection: "demographicFlowReceipts",
          key: { worldEpochId: 1, status: 1, turn: 1 },
          options: { name: "demographic_flow_pending_epoch_turn" },
        },
        {
          collection: "moneySupplySnapshots",
          key: { currencyCode: 1, turn: -1 },
          options: { name: "currencyCode_1_turn_-1", background: true },
        },
      ])
    );
  });
});

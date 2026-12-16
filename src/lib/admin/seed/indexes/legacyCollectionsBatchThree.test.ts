import { readFileSync } from "node:fs";
import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { beforeAll, describe, expect, it } from "vitest";
import { migration as eventSubstrate } from "@/lib/migrations/entries/2026-06-09-event-substrate-indexes";
import { migration as crisisAid } from "@/lib/migrations/entries/2026-06-21-crisis-aid-indexes";
import { migration as unionLeadership } from "@/lib/migrations/entries/2026-07-04-union-leadership-indexes";
import { PRIMARY_KEY_INDEX_POLICIES } from "../../../../../scripts/architecture/collectionIndexCoverage";
import { collectSeedIndexPlan, type SeedIndexPlanEntry } from "./plan";

const SECONDARY_COLLECTIONS = new Set([
  "corporationShareInvites",
  "countryModifiers",
  "crisisAidCommitments",
  "demographicFlowProjections",
  "docketCases",
  "energyPlants",
  "eventCooldownLedger",
  "eventInstances",
  "executiveEndorsements",
  "governorAddresses",
  "governorEndorsements",
  "governorExecutiveOrders",
  "governorLegislationQueue",
  "governorOfficeState",
  "indexFundCommands",
  "infraProjects",
  "interbankLoans",
  "monetaryOperationCommands",
  "organizationFunds",
  "parliamentSeatsHistory",
  "partyDiscussionPosts",
  "pendingTreasuryTransactions",
  "pmAppointmentVotes",
  "prospectingSurveys",
  "refugeeReceptionHistory",
  "regionDemographics",
  "regionalBudgets",
  "reservePoolTransferCommands",
  "stateApprovalHistory",
  "stateBudgets",
  "stateDemographics",
  "stateDemographicTurnout",
  "stateRegistrationPool",
  "subsidies",
  "tradeEmbargoes",
  "unionEndorsements",
  "unionLeaderVotes",
  "unionOrganizers",
]);

const PRIMARY_KEY_COLLECTIONS = [
  "depositInsuranceFunds",
  "investorRankingSnapshots",
  "ledgerTurnoverByTurn",
  "macroMetricsHistory",
  "politicalMetricsHistory",
  "politicalMetricsRegionHistory",
  "speakerVacateMotions",
  "stockExchangeSnapshots",
  "wealthListSnapshots",
];

describe("third legacy collection bootstrap index batch", () => {
  let plan: SeedIndexPlanEntry[];
  beforeAll(async () => {
    plan = await collectSeedIndexPlan();
  });

  it("retires the reviewed exemptions with bootstrap indexes or primary-key policies", () => {
    const legacy = JSON.parse(
      readFileSync("scripts/architecture/collectionIndexCoverage.legacy.json", "utf8")
    ) as { collections: string[] };
    expect(legacy.collections.length).toBeLessThanOrEqual(148);
    const indexedCollections = new Set(plan.map(({ collection }) => collection));
    for (const collection of SECONDARY_COLLECTIONS) {
      expect(legacy.collections, collection).not.toContain(collection);
      expect(indexedCollections, collection).toContain(collection);
    }
    for (const collection of PRIMARY_KEY_COLLECTIONS) {
      expect(legacy.collections, collection).not.toContain(collection);
      expect(PRIMARY_KEY_INDEX_POLICIES[collection], collection).toBeTruthy();
      expect(indexedCollections, collection).not.toContain(collection);
    }
  });

  it.each([
    ["governorAddresses", { countryId: 1, stateId: 1, deliveredAtTurn: -1 }],
    ["interbankLoans", { status: 1, borrowerCorporationId: 1, originatedTurn: -1 }],
    ["interbankLoans", { status: 1, lenderCorporationId: 1, originatedTurn: -1 }],
    ["docketCases", { countryId: 1, status: 1, decisionYear: 1, title: 1 }],
    ["parliamentSeatsHistory", { countryId: 1, officeType: 1, turn: 1 }],
    ["regionDemographics", { countryId: 1, _id: 1 }],
    ["prospectingSurveys", { status: 1, completesTurn: 1 }],
    ["eventInstances", { status: 1, expiresAtRealtimeMs: 1 }],
    ["eventInstances", { status: 1, expiresAtTurn: 1 }],
  ] as const)("preserves the query key order for %s", (collection, key) => {
    expect(
      plan
        .filter((entry) => entry.collection === collection)
        .map((entry) => Object.entries(entry.key))
    ).toContainEqual(Object.entries(key));
  });

  it("keeps partial indexes scoped to the rows selected by their readers", () => {
    expect(plan).toEqual(
      expect.arrayContaining([
        {
          collection: "partyDiscussionPosts",
          key: { countryId: 1, partyId: 1, createdAt: -1 },
          options: {
            name: "partyDiscussionPosts_national_createdAt",
            partialFilterExpression: { scope: "national" },
          },
        },
        {
          collection: "partyDiscussionPosts",
          key: { countryId: 1, partyId: 1, regionId: 1, createdAt: -1 },
          options: {
            name: "partyDiscussionPosts_regional_createdAt",
            partialFilterExpression: { scope: "state" },
          },
        },
        {
          collection: "indexFundCommands",
          key: { "subscription.fundId": 1, createdAt: 1, _id: 1 },
          options: {
            name: "indexFundCommands_queued_fund_createdAt",
            partialFilterExpression: { "subscription.status": "queued" },
          },
        },
        {
          collection: "pendingTreasuryTransactions",
          key: { fundsVoteCheckedAt: 1, _id: 1 },
          options: {
            name: "pendingTreasuryTransactions_open_vote_recovery",
            partialFilterExpression: { status: "open", fundsVoteNeedsSettlement: true },
          },
        },
      ])
    );
  });

  it.each([eventSubstrate, crisisAid, unionLeadership])(
    "restores the targeted indexes from $id with compatible options",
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
      const targets = recorded.filter(({ collection }) => SECONDARY_COLLECTIONS.has(collection));
      expect(targets.length).toBeGreaterThan(0);
      for (const entry of targets) expect(plan).toContainEqual(entry);
    }
  );

  it("uses the runtime installer names for journal recovery and flow uniqueness", () => {
    for (const [collection, name] of [
      ["monetaryOperationCommands", "monetary_commands_pending_recovery"],
      ["reservePoolTransferCommands", "reserve_pool_pending_recovery"],
    ]) {
      expect(plan).toContainEqual({
        collection,
        key: { recoveryPending: 1, _id: 1 },
        options: { name, partialFilterExpression: { recoveryPending: true } },
      });
    }
    expect(plan).toContainEqual({
      collection: "demographicFlowProjections",
      key: { planId: 1, regionId: 1 },
      options: { name: "demographic_flow_plan_region_unique", unique: true },
    });
    expect(plan).toContainEqual({
      collection: "refugeeReceptionHistory",
      key: { worldEpochId: 1, serviceEndTurn: 1, destinationCountryId: 1 },
      options: { name: "refugee_services_world_country_expiry" },
    });
    expect(plan).toContainEqual({
      collection: "stateBudgets",
      key: { stateId: 1 },
      options: { name: "stateId_1" },
    });
  });
});

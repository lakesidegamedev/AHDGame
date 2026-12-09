import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { PRIMARY_KEY_INDEX_POLICIES } from "../../../../../scripts/architecture/collectionIndexCoverage";
import { collectSeedIndexPlan, type SeedIndexPlanEntry } from "./plan";

const SECONDARY_COLLECTIONS = [
  "cppccChairNominations",
  "federationArchivedRegionRows",
  "federationFacilityClaims",
  "federationFiscalAccounts",
  "federationPoliticalProposals",
  "federationPreparedEffects",
  "federationRatifications",
  "federationSettlementApplications",
  "hu1991AssemblyCounts",
  "hu1991AssemblyFilingLocks",
  "hu1991ConstituencyByElections",
  "hu1991ListReplacements",
  "hu2011AssemblyCounts",
  "hu2011ConstituencyByElections",
  "nationalizationLedger",
  "npcscChairNominations",
  "resetCabinetActionStates",
  "resetDepartmentAccounts",
  "resetDepartmentContinuity",
  "resetDepartmentOpeningBoards",
  "resetLawOpeningBoards",
  "resetLawPrograms",
  "resetNationalTreasuries",
  "resetRegionalOpeningBoards",
  "russianAssemblySeatings",
  "russianCouncilElectionOpenings",
  "russianCouncilElectionResults",
  "russianCouncilFormationProposals",
  "russianDumaElectionResults",
  "russianRegionalAuthorities",
  "ukLeadershipChallenges",
  "ukRecallPetitions",
];

const PRIMARY_KEY_COLLECTIONS = [
  "cppccChairElections",
  "federationArchivedPoliticalRows",
  "federationArchivedPublicCorporations",
  "federationCustodyRecords",
  "federationFacilityPaymentTurns",
  "federationPrivateFirmHolds",
  "federationPublicCorporationRebases",
  "federationPublicationPreparations",
  "federationRelocations",
  "federationResidentHolds",
  "federationSettlementIntents",
  "hu1991AssemblyOfficeArchives",
  "hu1994ElectoralProposals",
  "hu2011AssemblyOfficeArchives",
  "hu2011ElectoralProposals",
  "npcscChairElections",
  "resetLawEnactmentReceipts",
  "ro1992ElectoralProposals",
  "russianAssemblyOfficeArchives",
  "russianCouncilCompositionSeatings",
  "russianDumaConvocations",
  "russianDumaLawProposals",
  "russianDumaRepeatOpenings",
];

describe("fourth legacy collection bootstrap index batch", () => {
  let plan: SeedIndexPlanEntry[];
  beforeAll(async () => {
    plan = await collectSeedIndexPlan();
  });

  it("retires the reviewed exemptions with bootstrap indexes or primary-key policies", () => {
    const legacy = JSON.parse(
      readFileSync("scripts/architecture/collectionIndexCoverage.legacy.json", "utf8")
    ) as { collections: string[] };
    expect(legacy.collections.length).toBeLessThanOrEqual(86);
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
    ["cppccChairNominations", { status: 1, votesFor: -1 }],
    ["npcscChairNominations", { status: 1, votesFor: -1 }],
    ["federationFacilityClaims", { applicationId: 1, status: 1 }],
    ["federationFacilityClaims", { applicationId: 1, corporationId: 1 }],
    ["federationPoliticalProposals", { presetId: 1, sourceEntityId: 1, revision: -1 }],
    ["hu1991ListReplacements", { parentReceiptId: 1, generation: 1, _id: 1 }],
    ["hu1991ListReplacements", { createdAt: -1, generation: -1 }],
    ["nationalizationLedger", { nationalCorporationId: 1, kind: 1, turn: -1, createdAt: -1 }],
    ["resetDepartmentAccounts", { countryId: 1, worldId: 1, controllingSeatId: 1, _id: 1 }],
    ["resetLawPrograms", { worldId: 1, scope: 1, country: 1, regionId: 1, effectiveTurn: 1 }],
    ["resetLawPrograms", { country: 1, worldId: 1, effectiveTurn: 1 }],
    ["russianAssemblySeatings", { countryId: 1, preset: 1, dumaRootCohortId: 1, revision: -1 }],
    [
      "russianAssemblySeatings",
      { countryId: 1, preset: 1, dumaRootCohortId: 1, councilRootCohortId: 1, revision: -1 },
    ],
    ["russianCouncilElectionResults", { countryId: 1, cohortId: 1, preset: 1, generation: -1 }],
    ["russianCouncilElectionResults", { countryId: 1, rootCohortId: 1, preset: 1, generation: -1 }],
    ["russianDumaElectionResults", { countryId: 1, cohortId: 1, preset: 1, generation: -1 }],
    ["russianDumaElectionResults", { countryId: 1, rootCohortId: 1, preset: 1, generation: -1 }],
    ["ukRecallPetitions", { countryId: 1, status: 1, state: 1 }],
    ["ukRecallPetitions", { officialId: 1, status: 1 }],
  ] as const)("preserves the query key order for %s", (collection, key) => {
    expect(
      plan
        .filter((entry) => entry.collection === collection)
        .map((entry) => Object.entries(entry.key))
    ).toContainEqual(Object.entries(key));
  });

  it.each(["hu1991AssemblyCounts", "hu2011AssemblyCounts"])(
    "indexes seated counts only in %s",
    (collection) => {
      expect(plan).toContainEqual({
        collection,
        key: { seatedAtTurn: -1 },
        options: {
          name: `${collection}_seatedAtTurn`,
          partialFilterExpression: { seatedAtTurn: { $exists: true } },
        },
      });
    }
  );

  it("keeps unfinished by-election jobs with missing completion fields in the indexes", () => {
    expect(plan).toContainEqual({
      collection: "hu1991ConstituencyByElections",
      key: { completedAtTurn: 1, parentReceiptId: 1 },
      options: { name: "hu1991ConstituencyByElections_completion_parent" },
    });
    expect(plan).toContainEqual({
      collection: "hu2011ConstituencyByElections",
      key: { completedAtTurn: 1 },
      options: { name: "hu2011ConstituencyByElections_completedAtTurn" },
    });
  });

  it("restores the settlement publication and council opening uniqueness guards", () => {
    expect(plan).toContainEqual({
      collection: "federationSettlementApplications",
      key: { presetId: 1, sourceEntityId: 1 },
      options: {
        name: "federationSettlementApplications_preset_source_applied_unique",
        unique: true,
        background: true,
        partialFilterExpression: { status: "applied" },
      },
    });
    expect(plan).toContainEqual({
      collection: "russianCouncilElectionOpenings",
      key: { cohortId: 1 },
      options: {
        name: "russianCouncilElectionOpenings_cohort_unique",
        unique: true,
        background: true,
      },
    });
  });
});

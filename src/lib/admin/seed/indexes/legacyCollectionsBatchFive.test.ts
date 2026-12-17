import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { PRIMARY_KEY_INDEX_POLICIES } from "../../../../../scripts/architecture/collectionIndexCoverage";
import { collectSeedIndexPlan, seedIndexLabel, type SeedIndexPlanEntry } from "./plan";

const SECONDARY_COLLECTIONS = [
  "commodityQuality",
  "conflictCapacityObligations",
  "congressLeaders",
  "corporationCountryHistory",
  "countryAlignments",
  "countryLeaderStates",
  "countryState",
  "defenceContracts",
  "demographicDefaults",
  "diplomaticActions",
  "financialCrisisFiscalActions",
  "formulaGrants",
  "globalAlerts",
  "governmentFormationVotes",
  "governmentFormations",
  "impeachments",
  "landeslisten",
  "macroMetrics",
  "militaryCommands",
  "militaryFormations",
  "nationalArsenal",
  "nationalDoctrine",
  "nationalManpower",
  "nationalPartyLeadership",
  "nationalizationAuctions",
  "nppRelationships",
  "organizationPostures",
  "parliamentaryGovernments",
  "partyAgendas",
  "partyCharters",
  "partyGroupFavorability",
  "peaceOffers",
  "pendingNationalizations",
  "pensionSchemes",
  "politicalMetrics",
  "primarySnapshot",
  "referendumWire",
  "rulingPartyPurgeEvents",
  "seedDiagnostics",
  "sentNewsDedup",
  "sentimentPulses",
  "sphereMemberships",
  "stateBaselines",
  "stateDemographicsBackup",
  "stateMetrics",
  "strategicSectorDesignations",
  "supremeCourtSeats",
  "theaterState",
  "treasuryOperations",
  "ukCommonsVacancies",
  "ukJudicialReviewCases",
  "ukPartyConferences",
  "ukPartyPlatforms",
  "worldEntityStates",
];

const PRIMARY_KEY_COLLECTIONS = [
  "commodityPrice",
  "conflictCivilianLossHistory",
  "counters",
  "covertNuclearPrograms",
  "crisisAutoCooldowns",
  "defenceProcurementAllocations",
  "demographicCategories",
  "financialCrisisBankActions",
  "financialCrisisCreditHistory",
  "gameState",
  "governmentAccountability",
  "influenceHistory",
  "internationalOrganizations",
  "leadershipElections",
  "nuclearPrograms",
  "officials",
  "partyMembers",
  "playerEndorsementLocks",
  "politicalCabinetContribution",
  "posts",
  "redistrictLedger",
  "regimeEscalation",
  "seedDiagnosticBaselines",
  "singleplayerRuntime",
  "stateMetricBaselines",
  "stateMetricHistory",
  "ukDevolution",
  "ukGovernment",
  "ukNhsState",
  "ukPartyLeadership",
  "unifiedCabinetMembers",
  "voteTallies",
];

describe("fifth legacy collection bootstrap index batch", () => {
  let plan: SeedIndexPlanEntry[];
  beforeAll(async () => {
    plan = await collectSeedIndexPlan();
  });

  it("empties the legacy boundary and covers all retired exemptions", () => {
    const legacy = JSON.parse(
      readFileSync("scripts/architecture/collectionIndexCoverage.legacy.json", "utf8")
    ) as { collections: string[] };
    expect(legacy.collections).toEqual([]);
    expect(new Set([...SECONDARY_COLLECTIONS, ...PRIMARY_KEY_COLLECTIONS]).size).toBe(86);

    const indexedCollections = new Set(plan.map(({ collection }) => collection));
    for (const collection of SECONDARY_COLLECTIONS) {
      expect(indexedCollections, collection).toContain(collection);
    }
    for (const collection of PRIMARY_KEY_COLLECTIONS) {
      expect(PRIMARY_KEY_INDEX_POLICIES[collection]?.trim(), collection).toBeTruthy();
      expect(indexedCollections, collection).not.toContain(collection);
    }
  });

  it("adds no uniqueness constraints beyond the established charter guards", () => {
    const collections = new Set(SECONDARY_COLLECTIONS);
    const uniqueIndexes = plan
      .filter(({ collection, options }) => collections.has(collection) && options.unique === true)
      .map(seedIndexLabel)
      .sort();
    expect(uniqueIndexes).toEqual([
      "partyCharters.unique_active_charter_abbr_per_country",
      "partyCharters.unique_active_charter_name_per_country",
    ]);
  });

  it.each([
    ["defenceContracts", { countryId: 1, status: 1, awardedTurn: -1 }],
    ["impeachments", { countryId: 1, targetNppId: 1, turnFiled: -1 }],
    ["nationalizationAuctions", { status: 1, closesAtTurn: 1 }],
    ["partyAgendas", { countryId: 1, partyId: 1, iterationId: 1, setAtTurn: -1 }],
    ["partyCharters", { foundersCharacterIds: 1, createdAt: -1 }],
    ["peaceOffers", { conflictId: 1, status: 1, resolvedTurn: 1 }],
    ["pendingNationalizations", { status: 1, noticeDeadlineTurn: 1 }],
    ["referendumWire", { referendumId: 1, at: -1 }],
    ["stateDemographicsBackup", { countryId: 1, era: 1, snapshotAt: -1 }],
    ["ukCommonsVacancies", { officialId: 1, status: 1 }],
    ["ukPartyConferences", { countryId: 1, status: 1, partyId: 1, conferenceYear: 1 }],
    ["worldEntityStates", { applicationId: 1, presetId: 1 }],
  ] as const)("preserves the query key order for %s", (collection, key) => {
    expect(
      plan
        .filter((entry) => entry.collection === collection)
        .map((entry) => Object.entries(entry.key))
    ).toContainEqual(Object.entries(key));
  });

  it("restores the existing capacity repair and expiry indexes", () => {
    expect(plan).toContainEqual({
      collection: "conflictCapacityObligations",
      key: { status: 1, createdTurn: 1 },
      options: { name: "capacity_status_turn" },
    });
    expect(plan).toContainEqual({
      collection: "sentNewsDedup",
      key: { sentAt: 1 },
      options: { name: "sentAt_1", expireAfterSeconds: 3600 },
    });
    expect(plan).toContainEqual({
      collection: "sentimentPulses",
      key: { createdAt: 1 },
      options: { name: "ttl_createdAt", expireAfterSeconds: 86400 },
    });
  });
});

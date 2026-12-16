import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

let db: MockDb;

// Collections touched by the health snapshot path under test.
const COLLECTIONS = [
  "systemSettings",
  "gameHealthSnapshots",
  "users",
  "characters",
  "npps",
  "seats",
  "politicalParties",
  "elections",
  "electedOfficials",
  "electionCandidates",
  "partyMembers",
  "centralBanks",
  "macroMetrics",
  "corporations",
  "corporateSectors",
  "states",
  "bonds",
  "federalBudget",
  "exchangeRates",
  "countryGameStates",
];

function mockCount(name: string, value: number) {
  db.collectionMocks[name].countDocuments.mockResolvedValue(value);
}

function mockFind(name: string, docs: unknown[]) {
  db.collectionMocks[name].find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue(docs),
  });
}

function mockAggregate(name: string, docs: unknown[]) {
  db.collectionMocks[name].aggregate.mockReturnValue({
    toArray: vi.fn().mockResolvedValue(docs),
  });
}

async function setupQuietWorld() {
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  db.collectionMocks.systemSettings.findOne.mockResolvedValue({
    _id: "healthConfig",
    integrityCheckCadenceTurns: 1,
    updatedBy: null,
    updatedAt: new Date(),
  });
  for (const name of [
    "users",
    "characters",
    "npps",
    "seats",
    "politicalParties",
    "elections",
    "electedOfficials",
    "bonds",
  ]) {
    mockCount(name, 0);
  }
  for (const name of ["corporations", "corporateSectors", "characters", "states", "bonds"]) {
    mockAggregate(name, []);
  }
  mockFind("centralBanks", []);
  mockFind("macroMetrics", []);
  mockFind("federalBudget", []);
  mockFind("exchangeRates", []);
  mockFind("seats", []);
  mockFind("electedOfficials", []);
}

beforeEach(() => {
  vi.resetModules();
  db = createMockDb();
  for (const name of COLLECTIONS) {
    db.collection(name);
  }
});

/**
 * Regression for #2166: the health snapshot ran unbounded multi-collection
 * $lookup aggregations and full unprojected federalBudget reads on turn
 * cadence. These assertions pin the bounded read shape:
 * - integrity $lookup pipelines project to join keys before the $lookup, so
 *   only join keys (not full documents) flow through the join;
 * - federalBudget, centralBanks, and macroMetrics reads carry projections.
 */
describe("gameHealthSnapshot bounded reads (#2166)", () => {
  it("projects join keys before integrity $lookups", { timeout: 60000 }, async () => {
    await setupQuietWorld();
    mockAggregate("electionCandidates", []);
    mockAggregate("partyMembers", []);
    mockAggregate("elections", []);
    db.collectionMocks.electedOfficials.aggregate?.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const { processGameHealthSnapshot } = await import("./gameHealthSnapshot");
    const result = await processGameHealthSnapshot(db as unknown as Db, 12, 2026, 100, true, []);
    expect(result.integrityCheckRan).toBe(true);

    const pipelines: Record<string, unknown[]> = {
      electionCandidates: db.collectionMocks.electionCandidates.aggregate.mock.calls[0][0],
      partyMembers: db.collectionMocks.partyMembers.aggregate.mock.calls[0][0],
      elections: db.collectionMocks.elections.aggregate.mock.calls[0][0],
    };
    expect(pipelines.electionCandidates).toMatchObject([
      { $project: { _id: 0, electionId: 1 } },
      { $group: { _id: "$electionId", candidates: { $sum: 1 } } },
      { $lookup: { localField: "_id", foreignField: "_id" } },
      { $match: { election: { $size: 0 } } },
      { $group: { _id: null, count: { $sum: "$candidates" } } },
      { $project: { _id: 0, count: 1 } },
    ]);
    for (const [collection, pipeline] of Object.entries(pipelines)) {
      const lookupIdx = pipeline.findIndex(
        (stage) => typeof stage === "object" && stage !== null && "$lookup" in stage
      );
      expect(lookupIdx, `${collection}: pipeline must contain a $lookup`).toBeGreaterThan(-1);
      expect(pipeline[lookupIdx]).toMatchObject({
        $lookup: { pipeline: [{ $project: { _id: 1 } }, { $limit: 1 }] },
      });
      const before = pipeline.slice(0, lookupIdx);
      expect(
        before.some((stage) => typeof stage === "object" && stage !== null && "$project" in stage),
        `${collection}: pipeline must project before the $lookup`
      ).toBe(true);
    }
  });

  it(
    "projects federalBudget, centralBanks, and macroMetrics reads",
    { timeout: 60000 },
    async () => {
      await setupQuietWorld();
      mockAggregate("electionCandidates", []);
      mockAggregate("partyMembers", []);
      mockAggregate("elections", []);

      const { processGameHealthSnapshot } = await import("./gameHealthSnapshot");
      await processGameHealthSnapshot(db as unknown as Db, 12, 2026, 100, true, []);

      for (const name of ["federalBudget", "centralBanks", "macroMetrics"]) {
        const calls = db.collectionMocks[name].find.mock.calls;
        expect(calls.length, `${name}: expected at least one find`).toBeGreaterThan(0);
        for (const call of calls) {
          const options = call[1] as { projection?: Record<string, number> } | undefined;
          expect(options?.projection, `${name}: find must carry a projection`).toBeDefined();
        }
      }
      for (const call of db.collectionMocks.federalBudget.find.mock.calls) {
        const projection = (call[1] as { projection?: Record<string, number> }).projection!;
        expect(projection.countryId).toBe(1);
      }
      // centralBanks is read twice: the budget-integrity helper (countryId) and
      // the economy collector (rate). Every read projects; the economy read
      // carries the rate.
      const bankProjections = db.collectionMocks.centralBanks.find.mock.calls.map(
        (call) =>
          (
            call[1] as {
              projection?: Record<string, number>;
            }
          ).projection!
      );
      expect(bankProjections.some((p) => p.primeRate === 1)).toBe(true);
    }
  );

  it(
    "reads the economy's federalBudget docs once and keeps the integrity issue order",
    { timeout: 60000 },
    async () => {
      await setupQuietWorld();
      mockAggregate("electionCandidates", [{ count: 2 }]);
      mockAggregate("partyMembers", [{ count: 1 }]);
      mockAggregate("elections", [{ count: 4 }]);

      const { processGameHealthSnapshot } = await import("./gameHealthSnapshot");
      await processGameHealthSnapshot(db as unknown as Db, 12, 2026, 100, true, []);

      // Discovery and the inflation lookup share one read. The other
      // federalBudget reads belong to the integrity helpers.
      const economyBudgetReads = db.collectionMocks.federalBudget.find.mock.calls.filter(
        (call) =>
          (call[1] as { projection?: Record<string, number> } | undefined)?.projection?.[
            "economicFactors.inflationRate"
          ] === 1
      );
      expect(economyBudgetReads).toHaveLength(1);
      // One integrity helper read (country mismatch; the missing-budget helper
      // exits early with no central banks) plus the single economy read. A
      // separate discovery read would make it three.
      expect(db.collectionMocks.federalBudget.find).toHaveBeenCalledTimes(2);

      // The checks are issued together, but issues keep the fixed check order.
      const doc = db.collectionMocks.gameHealthSnapshots.insertOne.mock.calls[0][0];
      const categories = doc.dataIntegrity.issues.map((i: { category: string }) => i.category);
      expect(categories).toEqual(["orphanedCandidate", "orphanedMember", "electionNoCandidates"]);
    }
  );

  it(
    "still detects orphaned candidates with identical counts (integrity preserved)",
    { timeout: 60000 },
    async () => {
      await setupQuietWorld();
      mockAggregate("electionCandidates", [{ count: 3 }]);
      mockAggregate("partyMembers", [{ count: 1 }]);
      mockAggregate("elections", []);

      const { processGameHealthSnapshot } = await import("./gameHealthSnapshot");
      await processGameHealthSnapshot(db as unknown as Db, 12, 2026, 100, true, []);

      const doc = db.collectionMocks.gameHealthSnapshots.insertOne.mock.calls[0][0];
      expect(doc.dataIntegrity.orphanedCandidates).toBe(3);
      expect(doc.dataIntegrity.membersInDeletedParties).toBe(1);
      expect(doc.dataIntegrity.electionsWithoutCandidates).toBe(0);
      const categories = doc.dataIntegrity.issues.map((i: { category: string }) => i.category);
      expect(categories).toContain("orphanedCandidate");
      expect(categories).toContain("orphanedMember");
    }
  );

  it(
    "keeps a successful turn non-passing with one integrity error and one warning (#2292)",
    { timeout: 60000 },
    async () => {
      await setupQuietWorld();
      mockAggregate("electionCandidates", [{ count: 1 }]);
      mockAggregate("partyMembers", [{ count: 1 }]);
      mockAggregate("elections", []);

      const { processGameHealthSnapshot } = await import("./gameHealthSnapshot");
      const result = await processGameHealthSnapshot(db as unknown as Db, 12, 2026, 100, true, []);

      expect(result.health).toEqual({
        severity: "error",
        warningCount: 1,
        errorCount: 1,
        processingWarningCount: 0,
        processingErrorCount: 0,
        integrityWarningCount: 1,
        integrityErrorCount: 1,
        integrityChecked: true,
        qualification: "non-passing",
      });
      const doc = db.collectionMocks.gameHealthSnapshots.insertOne.mock.calls[0][0];
      expect(doc.turnProcessing.success).toBe(true);
      expect(doc.turnProcessing.warningCount).toBe(0);
      expect(doc.turnProcessing.errorCount).toBe(0);
      expect(doc.health).toEqual(result.health);
    }
  );
});

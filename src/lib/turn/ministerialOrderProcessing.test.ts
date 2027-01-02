vi.mock("@/lib/db/sessionDb", async () =>
  (await import("@/lib/test-utils/atomicDomainMock")).atomicDomainMock()
);
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { MINISTERIAL_ACTION_CAP } from "@/lib/constants/cabinetMechanicsTypes";
import { ALL_COUNTRY_IDS } from "@/lib/constants/countries";
import { isPoliticalApprovalCountry } from "@/lib/politicalLegislation/politicalApprovalProvider";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/db/runWithOptionalTransaction", () => ({
  runWithOptionalTransaction: (body: (session: object) => Promise<unknown>) => body({}),
}));

function cursorReturning(docs: unknown[]) {
  return {
    toArray: vi.fn().mockResolvedValue(docs),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
}

describe("processMinisterialOrders tier effect resolution", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("applies a CN tier effect to the resolved nested metric path", async () => {
    // One CN finance setting on the "stimulus" tier:
    //   tier effects { gdpGrowth: 0.02, unemploymentRate: -0.015, costOfLiving: 0.015 }
    db.collection("cabinetSettings");
    db.collectionMocks.cabinetSettings!.find.mockReturnValue(
      cursorReturning([
        {
          _id: "CN_minister_of_finance",
          countryId: "CN",
          positionId: "minister_of_finance",
          tierSetting: "stimulus",
        },
      ])
    );

    // One CN province so the apply step has a state to write to.
    db.collection("states");
    db.collectionMocks.states!.find.mockReturnValue(
      cursorReturning([{ _id: "HD", countryId: "CN" }])
    );

    // No active orders, no cabinet members (action regen no-op): defaults ([]) are fine.

    const { processMinisterialOrders } = await import("./ministerialOrderProcessing");
    await processMinisterialOrders(100);

    // SP5: economic tier effects land on macroMetrics.
    const bulkWrite = db.collectionMocks.macroMetrics!.bulkWrite;
    expect(bulkWrite).toHaveBeenCalledTimes(1);

    const ops = bulkWrite.mock.calls[0]![0] as Array<{
      updateOne: { filter: { _id: string }; update: { $inc: Record<string, number> } };
    }>;
    const hdOp = ops.find((op) => op.updateOne.filter._id === "HD");
    expect(hdOp).toBeDefined();
    // Authored tier effects × CABINET_EFFECT_STRENGTH (2.75), all sub-cap (×1 span).
    const hdInc = hdOp!.updateOne.update.$inc;
    expect(hdInc["economic.gdpGrowth.value"]).toBeCloseTo(0.055, 10);
    expect(hdInc["economic.unemploymentRate.value"]).toBeCloseTo(-0.04125, 10);
    expect(hdInc["economic.costOfLiving.value"]).toBeCloseTo(0.04125, 10);
    // The bare key must NOT appear at the document root.
    expect(hdInc["gdpGrowth.value"]).toBeUndefined();
  });

  it("routes the PBoC tight-stance inflation pressure to the central bank, not stateMetrics", async () => {
    db.collection("cabinetSettings");
    db.collectionMocks.cabinetSettings!.find.mockReturnValue(
      cursorReturning([
        {
          _id: "CN_pboc_governor",
          countryId: "CN",
          positionId: "pboc_governor",
          tierSetting: "tight",
        },
      ])
    );
    db.collection("states");
    db.collectionMocks.states!.find.mockReturnValue(
      cursorReturning([{ _id: "BJ", countryId: "CN" }])
    );
    db.collection("centralBanks");
    db.collectionMocks.centralBanks!.find.mockReturnValue(cursorReturning([{ _id: "CN" }]));

    const { processMinisterialOrders } = await import("./ministerialOrderProcessing");
    await processMinisterialOrders(100);

    // Inflation pressure persisted to the central bank (tight = -0.4 pp).
    const cbBulk = db.collectionMocks.centralBanks!.bulkWrite;
    expect(cbBulk).toHaveBeenCalledTimes(1);
    const cbOps = cbBulk.mock.calls[0]![0] as Array<{
      updateOne: { filter: { _id: string }; update: { $set: { policyInflationPressure: number } } };
    }>;
    const cnOp = cbOps.find((op) => op.updateOne.filter._id === "CN");
    expect(cnOp!.updateOne.update.$set.policyInflationPressure).toBeCloseTo(-0.4, 10);

    // SP5: gdp/unemployment (economic) hit macroMetrics; inflation does NOT.
    const smOps = db.collectionMocks.macroMetrics!.bulkWrite.mock.calls[0]![0] as Array<{
      updateOne: { filter: { _id: string }; update: { $inc: Record<string, number> } };
    }>;
    const bjInc = smOps.find((op) => op.updateOne.filter._id === "BJ")!.updateOne.update.$inc;
    // gdp/unemployment × CABINET_EFFECT_STRENGTH (2.75); inflation pressure is NOT
    // strength-scaled (routed to the central bank before the multiplier).
    expect(bjInc["economic.gdpGrowth.value"]).toBeCloseTo(-0.055, 10);
    expect(bjInc["economic.unemploymentRate.value"]).toBeCloseTo(0.04125, 10);
    expect(bjInc["economic.inflationRate.value"]).toBeUndefined();
    expect(bjInc["inflationPressure.value"]).toBeUndefined();
  });

  it("scales an order's effect by the issuing minister's Statecraft", async () => {
    const { ObjectId } = await import("mongodb");
    const charId = new ObjectId();

    db.collection("ministerialOrders");
    db.collectionMocks.ministerialOrders!.updateMany.mockResolvedValue({ modifiedCount: 0 });
    // First find() is expireMinisterialOrders' active sweep (none stale); second
    // is processMinisterialOrders' active-order fetch (our order).
    db.collectionMocks
      .ministerialOrders!.find.mockReturnValueOnce(cursorReturning([]))
      .mockReturnValueOnce(
        cursorReturning([
          {
            _id: "order_sc",
            countryId: "CN",
            characterId: charId,
            effects: [{ metric: "economic.gdpGrowth", modifier: 0.01, scope: "national" }],
            active: true,
          },
        ])
      );

    // High-Statecraft issuer → statMultiplier(10) = 1.18×.
    db.collection("characters");
    db.collectionMocks.characters!.find.mockReturnValue(
      cursorReturning([{ _id: charId, stats: { statecraft: 10 } }])
    );

    db.collection("states");
    db.collectionMocks.states!.find.mockReturnValue(
      cursorReturning([{ _id: "HD", countryId: "CN" }])
    );
    db.collection("cabinetSettings");
    db.collectionMocks.cabinetSettings!.find.mockReturnValue(cursorReturning([]));
    db.collection("cabinetMembers");
    db.collectionMocks.cabinetMembers!.find.mockReturnValue(cursorReturning([]));
    db.collection("centralBanks");
    db.collectionMocks.centralBanks!.find.mockReturnValue(cursorReturning([]));

    const { processMinisterialOrders } = await import("./ministerialOrderProcessing");
    await processMinisterialOrders(100);

    const ops = db.collectionMocks.macroMetrics!.bulkWrite.mock.calls[0]![0] as Array<{
      updateOne: { filter: { _id: string }; update: { $inc: Record<string, number> } };
    }>;
    const hdInc = ops.find((op) => op.updateOne.filter._id === "HD")!.updateOne.update.$inc;
    // 0.01 base × 1.18 (Statecraft) × 2.75 (CABINET_EFFECT_STRENGTH) = 0.03245.
    expect(hdInc["economic.gdpGrowth.value"]).toBeCloseTo(0.03245, 6);
  });

  it("expires active orders once currentTurn reaches expiresTurn (bug #0761)", async () => {
    db.collection("ministerialOrders");
    db.collectionMocks
      .ministerialOrders!.updateMany.mockResolvedValueOnce({ modifiedCount: 0 })
      .mockResolvedValueOnce({ modifiedCount: 1 });
    db.collectionMocks
      .ministerialOrders!.find.mockReturnValueOnce(
        cursorReturning([
          {
            _id: "order_1",
            active: true,
            issuedTurn: 100,
            expiresTurn: "124",
          },
        ])
      )
      .mockReturnValueOnce(cursorReturning([]));
    db.collection("cabinetSettings");
    db.collectionMocks.cabinetSettings!.find.mockReturnValue(cursorReturning([]));
    db.collection("cabinetMembers");
    db.collectionMocks.cabinetMembers!.find.mockReturnValue(cursorReturning([]));
    db.collection("centralBanks");
    db.collectionMocks.centralBanks!.find.mockReturnValue(cursorReturning([{ _id: "CN" }]));

    const { processMinisterialOrders } = await import("./ministerialOrderProcessing");
    const result = await processMinisterialOrders(124);

    expect(result.ordersExpired).toBe(1);
    expect(result.ordersActive).toBe(0);
    expect(db.collectionMocks.ministerialOrders!.updateMany).toHaveBeenCalledTimes(2);
  });

  function setupEmptyOrderWorld() {
    db.collection("ministerialOrders");
    db.collectionMocks.ministerialOrders!.updateMany.mockResolvedValue({ modifiedCount: 0 });
    db.collectionMocks.ministerialOrders!.find.mockReturnValue(cursorReturning([]));
    db.collection("cabinetSettings");
    db.collectionMocks.cabinetSettings!.find.mockReturnValue(cursorReturning([]));
    db.collection("cabinetMembers");
    db.collectionMocks.cabinetMembers!.find.mockReturnValue(cursorReturning([]));
    db.collection("centralBanks");
    db.collectionMocks.centralBanks!.find.mockReturnValue(cursorReturning([{ _id: "US" }]));
  }

  it("batches idle country checks and skips unchanged bank pressure", async () => {
    setupEmptyOrderWorld();
    gameStateCollection(db as unknown as Db);
    db.collectionMocks.gameState.findOne.mockResolvedValue({
      _id: "current",
      worldEpochId: "epoch",
      resetWorldId: "reset",
      currentYear: 1953,
      startingYear: 1953,
    });
    db.collectionMocks.centralBanks.find.mockReturnValue(
      cursorReturning([{ _id: "US", policyInflationPressure: 0 }])
    );
    const { processMinisterialOrders } = await import("./ministerialOrderProcessing");
    await processMinisterialOrders(100);

    const contractReads = db.collectionMocks.defenceContracts.find.mock.calls;
    expect(contractReads.filter(([filter]) => filter.status === "active")).toHaveLength(1);
    for (const name of [
      "energyPlants",
      "infraProjects",
      "nationalManpower",
      "nuclearPrograms",
      "covertNuclearPrograms",
      "nationalDoctrine",
    ]) {
      expect(db.collectionMocks[name].find, name).toHaveBeenCalledOnce();
      expect(db.collectionMocks[name].findOne, name).not.toHaveBeenCalled();
    }
    expect(db.collectionMocks.nationalArsenal.findOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.bankMoneyMoves.insertOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.centralBanks.bulkWrite).not.toHaveBeenCalled();
  });

  it("uses the effective time passed by the turn for a guarded daily refill", async () => {
    setupEmptyOrderWorld();
    const { processMinisterialOrders } = await import("./ministerialOrderProcessing");
    const now = new Date("2026-03-08T05:00:00Z");
    await processMinisterialOrders(240, now);
    expect(db.collectionMocks.cabinetMembers!.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        $or: expect.arrayContaining([{ lastMinisterialActionResetDay: { $lt: "2026-03-08" } }]),
      }),
      {
        $set: {
          ministerialActions: MINISTERIAL_ACTION_CAP,
          lastMinisterialActionResetDay: "2026-03-08",
        },
      }
    );
  });
});

describe("processMinisterialOrders political-metric contribution snapshot", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    db.collection("states");
    db.collectionMocks.states!.find.mockReturnValue(cursorReturning([{ _id: "MA" }]));
    db.collection("politicalCabinetContribution");
  });

  it("snapshots a pipeline country's cabinet political contribution", async () => {
    // US Attorney General on tough_on_crime → publicSafety.crimeRate -0.02,
    // mapped (order.safety weight -1) to a positive order.safety contribution.
    db.collection("cabinetSettings");
    db.collectionMocks.cabinetSettings!.find.mockReturnValue(
      cursorReturning([
        {
          _id: "US_attorney_general",
          countryId: "US",
          positionId: "attorney_general",
          tierSetting: "tough_on_crime",
        },
      ])
    );

    const { processMinisterialOrders } = await import("./ministerialOrderProcessing");
    await processMinisterialOrders(100);

    const calls = db.collectionMocks.politicalCabinetContribution!.bulkWrite.mock
      .calls[0][0] as Array<{
      updateOne: {
        filter: { _id: string };
        update: { $set: { contribution: Record<string, number> } };
      };
    }>;
    const call = calls.find((op) => op.updateOne.filter._id === "US");
    expect(call).toBeDefined();
    const contribution = call!.updateOne.update.$set.contribution;
    expect(contribution["order.safety"]).toBeGreaterThan(0);
  });

  it("snapshots a sited AG Field Office onto only that region's political extra (ticket #1129)", async () => {
    // Two US states; a justice Field Office in CA. crimeRate is political, so
    // the $inc loop drops it - it must land on regional.CA, not the national
    // contribution and not TX.
    db.collectionMocks.states!.find.mockReturnValue(
      cursorReturning([{ _id: "CA" }, { _id: "TX" }])
    );
    db.collection("cabinetSettings");
    db.collectionMocks.cabinetSettings!.find.mockReturnValue(cursorReturning([]));
    db.collection("cabinetEstates");
    db.collectionMocks.cabinetEstates!.find.mockImplementation(
      (filter?: { countryId?: { $in?: string[] }; positionId?: string }) => {
        // One estates read for every seat, scoped to the estate countries.
        if (filter?.countryId?.$in?.includes("US") && filter.positionId === undefined) {
          return cursorReturning([
            {
              countryId: "US",
              portfolioKey: "justice",
              positionId: "attorney_general",
              archetypeId: "field_office",
              fundingLevel: "standard",
              tier: 0,
              condition: 100,
              siteScope: "region",
              siteId: "CA",
              upkeepBase: 70,
            },
          ]);
        }
        return cursorReturning([]);
      }
    );

    const { processMinisterialOrders } = await import("./ministerialOrderProcessing");
    await processMinisterialOrders(100);

    const calls = db.collectionMocks.politicalCabinetContribution!.bulkWrite.mock
      .calls[0][0] as Array<{
      updateOne: {
        filter: { _id: string };
        update: {
          $set: {
            contribution: Record<string, number>;
            regional: Record<string, Record<string, number>>;
          };
        };
      };
    }>;
    const usCall = calls.find((op) => op.updateOne.filter._id === "US");
    expect(usCall).toBeDefined();
    const set = usCall!.updateOne.update.$set;
    expect(set.regional.CA?.["order.safety"]).toBeGreaterThan(0);
    expect(set.regional.TX).toBeUndefined();
    // National standing effects (military, tier) may also touch order.safety;
    // the Field Office must be an EXTRA on CA, not a country-wide copy.
    expect(set.regional.CA["order.safety"]).toBeGreaterThan(set.contribution["order.safety"] ?? 0);
    // Every estate seat is served by that single read, not one read per seat.
    expect(db.collectionMocks.cabinetEstates!.find).toHaveBeenCalledTimes(1);
  });

  it("never snapshots a non-pipeline country (pipeline countries may persist empty)", async () => {
    // The excluded country is DERIVED from the gate, not hardcoded. This test
    // named DE until the board widened from the four playables to 26 countries
    // and made DE a pipeline country - asserting the invariant against whatever
    // the predicate currently excludes is what keeps it honest through the next
    // widening. (`ALL_COUNTRY_IDS` order is stable, so the pick is deterministic.)
    const nonPipeline = ALL_COUNTRY_IDS.find((c) => !isPoliticalApprovalCountry(c));
    expect(nonPipeline).toBeTruthy();

    db.collection("cabinetSettings");
    db.collectionMocks.cabinetSettings!.find.mockReturnValue(
      cursorReturning([
        {
          _id: `${nonPipeline}_minister_of_finance`,
          countryId: nonPipeline,
          positionId: "minister_of_finance",
          tierSetting: "stimulus",
        },
      ])
    );

    const { processMinisterialOrders } = await import("./ministerialOrderProcessing");
    await processMinisterialOrders(100);

    // Board countries are always in effectsByCountry via the military/estate/
    // energy/infra loops, so they may persist an empty snapshot - but a country
    // the gate excludes must never be written at all.
    const calls = db.collectionMocks.politicalCabinetContribution!.bulkWrite.mock
      .calls[0][0] as Array<{
      updateOne: { filter: { _id: string } };
    }>;
    expect(calls.some((op) => op.updateOne.filter._id === nonPipeline)).toBe(false);
  });

  it("projects lawLevers on federalBudget and passes readiness lever into defense drift", async () => {
    db.collection("gameConfig");
    db.collectionMocks.gameConfig!.findOne.mockImplementation(
      (_filter?: unknown, opts?: { projection?: { defenceBoardStage?: number } }) =>
        Promise.resolve(opts?.projection?.defenceBoardStage ? { defenceBoardStage: 0 } : null)
    );
    db.collection("militaryUnits");
    db.collectionMocks.militaryUnits!.find.mockReturnValue(
      cursorReturning([
        {
          _id: "unit-us-1",
          countryId: "US",
          branch: "army",
          posture: "standard",
          readiness: 72,
          strength: 100,
          upkeep: 0,
        },
      ])
    );
    db.collection("federalBudget");
    db.collectionMocks.federalBudget!.find.mockReturnValue(
      cursorReturning([
        {
          countryId: "US",
          gdp: 1_000_000_000_000,
          spending: { defense: 100_000_000_000 },
          treasuryBalance: 100_000_000_000,
          defenseAppropriation: {
            balance: 100_000_000_000,
            accruedThroughTurn: 99,
            arrearsRatio: 0,
          },
          lawLevers: { readiness: 6 },
        },
      ])
    );
    db.collectionMocks.federalBudget!.updateOne.mockResolvedValue({ modifiedCount: 1 });

    const { processMinisterialOrders } = await import("./ministerialOrderProcessing");
    await processMinisterialOrders(100);

    const findCalls = db.collectionMocks.federalBudget!.find.mock.calls;
    expect(findCalls.length).toBeGreaterThan(0);
    expect(findCalls[0]![1]?.projection?.lawLevers).toBe(1);

    const unitBulk = db.collectionMocks.militaryUnits!.bulkWrite;
    expect(unitBulk).toHaveBeenCalledTimes(1);
    const ops = unitBulk.mock.calls[0]![0] as Array<{
      updateOne: { filter: { _id: string }; update: { $set: { readiness: number } } };
    }>;
    // standard posture baseline is 72; with lawLevers.readiness = +6, target is 78.
    expect(ops[0]!.updateOne.update.$set.readiness).toBe(78);
  });
});

import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { buildOpeningMetricSnapshots1991 } from "./seedOpening1991";
import {
  openingGrossPurchasingInputs1991,
  openingLifeCalibration1991,
  openingHealthProxyReferences1991,
} from "./openingSeed1991";
import { collectResetMetricOwnerReadings } from "./collectOwnerReadings";
import { loadTurnoutReadings } from "./loadTurnoutReadings";
import { ObjectId } from "mongodb";
import { refreshResetMetricBoard } from "./rules/refresh";
import { advanceProductivity, type ProductivityState } from "./rules/productivity";
import { reachabilityBoards } from "./testing/metricReachability";

const boards = buildOpeningMetricSnapshots1991("test-world", 1);
const opening = openingGrossPurchasingInputs1991();
const lifeOpening = openingLifeCalibration1991();

it("uses the persisted turnout observation as a cutoff while retaining legacy tallies", async () => {
  const recentId = new ObjectId();
  const legacyId = new ObjectId();
  const findTallies = vi.fn().mockReturnValue({
    toArray: async () => [
      {
        electionId: recentId,
        resolvedAtTurn: 12,
        totalVotes: { a: 20 },
      },
      { electionId: legacyId, totalVotes: { a: 30 } },
    ],
  });
  const findElections = vi.fn().mockReturnValue({
    toArray: async () => [
      { _id: recentId, countryId: "US", electionType: "governor", state: "NY", endTurn: 12 },
      { _id: legacyId, countryId: "US", electionType: "governor", state: "NY", endTurn: 9 },
    ],
  });
  const db = {
    collection: (name: string) => ({
      find: name === "elections" ? findElections : findTallies,
    }),
  } as unknown as Db;
  const receipts = await loadTurnoutReadings(db, {
    turn: 13,
    sourceTurn: 1,
    afterTurn: 10,
    countries: ["US"],
    states: [{ _id: "NY", countryId: "US", votingEligiblePopulation: 100 }],
  });
  expect(findTallies.mock.calls[0]![0]).toEqual({
    finalized: true,
    $or: [
      { resolvedAtTurn: { $gt: 10 } },
      { resolvedAtTurn: { $exists: false } },
      { resolvedAtTurn: { $type: "null" } },
    ],
  });
  expect(findElections.mock.calls[0]![0]._id.$in).toEqual([recentId, legacyId]);
  expect(receipts.get("NY")).toMatchObject({ turn: 12, ballots: 20 });
  const withoutCheckpoint = await loadTurnoutReadings(db, {
    turn: 13,
    sourceTurn: 1,
    countries: ["US"],
    states: [{ _id: "NY", countryId: "US", votingEligiblePopulation: 100 }],
  });
  expect(findTallies.mock.calls[1]![0].$or[0].resolvedAtTurn).toEqual({ $gt: 0 });
  expect(withoutCheckpoint.get("NY")).toEqual(receipts.get("NY"));
});

function mockOwnerSources(db: ReturnType<typeof createMockDb>) {
  db.collection("macroMetrics").find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue(
      boards
        .filter((board) => board.scope === "regional")
        .map((board) => {
          const source = opening[board.countryId][board.regionId!]!;
          return {
            _id: board.regionId,
            countryId: board.countryId,
            economic: {
              medianIncome: { value: source.medianIncome },
              costOfLiving: { value: source.basketIndex },
            },
          };
        })
    ),
  });
  db.collection("federalBudget").find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue(
      ["US", "UK", "JP"].map((countryId) => ({
        countryId,
        gdp: 1_000,
        revenue: { total: 90 },
        spending: { total: 100 },
        surplus: 999,
        debt: { principal: 500 },
        economicFactors: { inflationRate: 4 },
      }))
    ),
  });
}

describe("first live v2 metric owners", () => {
  it("publishes funded policing responses even at saturated crime scores across all v2 countries", async () => {
    const db = createMockDb();
    const targets = reachabilityBoards().filter((b) => b.scope === "regional");
    const countries = [...new Set(targets.map((b) => b.countryId))];
    const programs = countries.map((country) => ({
      _id: `${country}:national:L34`,
      country,
      scope: "national",
      familyId: "L34",
      fundingAccountId: `${country}:justice`,
      effectiveTurn: 2,
      primaryMetricEffects: [{ metricId: "32", favorableNormalizedPoints: 0.89 }],
    }));
    db.collection("resetLawPrograms").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(programs),
    });
    const accounts = (factor: number) =>
      countries.map((countryId) => ({
        _id: `${countryId}:justice`,
        countryId,
        accruedThroughTurn: 2,
        externallySettled: false,
        lastProgramDelivery: { L34: { implementationFactor: factor } },
      }));
    db.collection("resetDepartmentAccounts").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(accounts(1)),
    });
    const funded = await collectResetMetricOwnerReadings(db as unknown as Db, targets, 2);
    db.collection("resetDepartmentAccounts").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(accounts(0)),
    });
    const unfunded = await collectResetMetricOwnerReadings(db as unknown as Db, targets, 2);
    for (const board of targets) {
      expect(funded[board._id]!.updates["32"]!.value, board._id).toBeLessThan(
        unfunded[board._id]!.updates["32"]!.value!
      );
      const published = refreshResetMetricBoard({ board, turn: 2, ...funded[board._id]! }).board;
      expect(published.observations["32"]!.lastUpdatedTurn).toBe(2);
      expect(published.observations["32"]!.value).toBe(funded[board._id]!.updates["32"]!.value);
      expect(board.observations["32"]!.lastUpdatedTurn).toBe(1);
    }
  });
  it.each(["US", "UK", "JP"] as const)(
    "adopts matching growth windows country-wide, not one region at a time in %s",
    async (country) => {
      const db = createMockDb();
      mockOwnerSources(db);
      const regional = boards
        .filter((b) => b.countryId === country && b.scope === "regional")
        .slice(0, 2);
      let window: ProductivityState | undefined;
      for (let turn = 1; turn <= 49; turn++)
        window = advanceProductivity({
          previous: window,
          turn,
          employmentTurn: turn,
          countryId: country,
          output: 1000 * 1.03 ** ((turn - 1) / 48),
          employed: 100 * 1.01 ** ((turn - 1) / 48),
        });
      const rows = regional.map((b, i) => ({
        _id: b.regionId,
        countryId: country,
        economic: { gdpGrowth: { value: 99 }, productivityGrowth: { value: 99 } },
        labourProductivity: i ? undefined : window,
      }));
      db.collection("macroMetrics").find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue(rows),
      });
      const partial = await collectResetMetricOwnerReadings(db as unknown as Db, regional, 49);
      for (const b of regional) expect(partial[b._id]!.updates["06"]!.value).toBe(99);
      rows[1]!.labourProductivity = window;
      const ready = await collectResetMetricOwnerReadings(db as unknown as Db, regional, 49);
      for (const b of regional) {
        expect(ready[b._id]!.updates["06"]!.value).toBeCloseTo(100 * (1.03 / 1.01 - 1));
        expect(ready[b._id]!.updates["05"]!.value).toBe(99);
        expect(ready[b._id]!.updates["06"]!.observedAtTurn).toBe(49);
      }
      const adopted = regional.map((b) => ({
        ...b,
        observations: { ...b.observations, ...ready[b._id]!.updates },
      }));
      const stale = await collectResetMetricOwnerReadings(db as unknown as Db, adopted, 50);
      expect(stale[adopted[0]!._id]!.updates["06"]!.observedAtTurn).toBe(49);
    }
  );
  it("reports the economy's current growth rate each turn and drops a retained trailing window", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    const board = boards.find((b) => b.countryId === "US" && b.scope === "regional")!;
    const stale = {
      ...board,
      observations: {
        ...board.observations,
        "05": {
          ...board.observations["05"]!,
          value: 6.24,
          growthBasis: {
            startTurn: 1,
            endTurn: 49,
            openingOutput: 1000,
            closingOutput: 1062.4,
            openingHours: 100,
            closingHours: 101,
          },
        },
      },
    };
    db.collection("macroMetrics").find.mockReturnValue({
      toArray: vi
        .fn()
        .mockResolvedValue([
          { _id: board.regionId, countryId: "US", economic: { gdpGrowth: { value: 1.3 } } },
        ]),
    });
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, [stale], 166);
    const growth = readings[board._id]!.updates["05"]!;
    expect(growth.value).toBe(1.3);
    expect(growth.observedAtTurn).toBe(166);
    expect(growth.growthBasis).toBeUndefined();
    expect(growth.note).toContain("budget");
  });
  it("uses measured local delivery shortfalls, not global spare capacity, in health estimates", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    const board = boards.find((b) => b._id === "UK:LON")!;
    const market = {
      commodity: "healthcare_services",
      turn: 13,
      stateDemand: { LON: 100 },
      stateDeliveredSupply: { LON: 100 },
    };
    db.collection("commodityPrices").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([market]),
    });
    const full = await collectResetMetricOwnerReadings(db as unknown as Db, [board], 13);
    market.stateDeliveredSupply.LON = 50;
    const short = await collectResetMetricOwnerReadings(db as unknown as Db, [board], 13);
    expect(short[board._id]!.updates["16"]!.value!).toBeLessThan(
      full[board._id]!.updates["16"]!.value!
    );
    expect(short[board._id]!.updates["18"]!.value!).toBeGreaterThan(
      full[board._id]!.updates["18"]!.value!
    );
  });
  it.each([
    ["SCO", "LOT", "SCO"],
    ["WAL", "CDF", "WAL"],
    ["IE", "NIR", "NIR"],
  ] as const)(
    "continues purchasing and life owners after %s conversion",
    async (countryId, regionId, sourceId) => {
      const db = createMockDb();
      mockOwnerSources(db);
      const original = boards.find((board) => board._id === `UK:${sourceId}`)!;
      const board = { ...original, _id: `${countryId}:${regionId}`, countryId, regionId };
      const ref = opening.UK[sourceId]!;
      db.collection("macroMetrics").find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            _id: regionId,
            countryId,
            economic: {
              medianIncome: { value: ref.medianIncome },
              costOfLiving: { value: ref.basketIndex },
            },
            resetCohortReading: {
              asOfTurn: 49,
              periodLifeExpectancy: lifeOpening.UK[sourceId]!.modeledYears + 1,
              populationGrowthAnnualized: 1,
              realizedTfr: 2,
              dependencyBurden15To64: 50,
            },
          },
        ]),
      });
      const readings = await collectResetMetricOwnerReadings(db as unknown as Db, [board], 49);
      expect(readings[board._id].updates["02"]?.value).toEqual(expect.any(Number));
      expect(readings[board._id].updates["20"]?.value).toBeCloseTo(
        lifeOpening.UK[sourceId]!.openingYears + 1
      );
    }
  );
  it("refreshes playable-region health from its current board when the retired store is absent", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    const ct = boards.find((board) => board._id === "US:CT")!;
    db.collection("stateMetrics").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("politicalMetrics").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "CT",
          countryId: "US",
          values: {
            "health.outcomes": 65,
            "health.prevention": 70,
            "health.universalCare": 75,
            "health.systemEfficiency": 60,
          },
        },
      ]),
    });
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, [ct], 13);
    expect(readings[ct._id]!.updates["16"]?.value).toEqual(expect.any(Number));
    expect(readings[ct._id]!.updates["18"]?.value).toEqual(expect.any(Number));
    expect(readings[ct._id]!.updates["16"]?.source).toContain("owned health");
    expect(readings[ct._id]!.updates["16"]?.status).toBe("proxy");
  });
  it("updates health proxies on cadence with fixed reference stocks and retains the NHS wait index", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    const references = openingHealthProxyReferences1991();
    const regional = (["US", "UK", "JP"] as const).map((country) =>
      boards.find((board) => board.countryId === country && board.scope === "regional")!
    );
    db.collection("stateMetrics").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(
        regional.map((board) => ({
          _id: board.regionId,
          countryId: board.countryId,
          healthcare: {
            physicianRate: { value: references[board.countryId].physicianRate * 1.2 },
            publicHealthPreparedness: { value: references[board.countryId].preparedness * 1.2 },
            uninsuredRate: { value: 20 },
            nhsWaitingTime: { value: 27 },
          },
        }))
      ),
    });
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, regional, 13);
    for (const board of regional) {
      expect(readings[board._id]!.updates["16"]?.value).toBeCloseTo(
        board.observations["16"]!.value!
      );
      expect(readings[board._id]!.updates["18"]?.value).toBeCloseTo(
        board.observations["18"]!.value!
      );
    }
    expect(readings[regional[2]!._id]!.updates["18"]?.status).toBe("proxy");
    expect(db.collectionMocks.stateMetrics!.find).not.toHaveBeenCalled();
  });
  it("reads health each turn but does not accept another country's health stocks", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    const pa = boards.find((board) => board._id === "US:PA")!;
    await collectResetMetricOwnerReadings(db as unknown as Db, [pa], 2);
    expect(db.collectionMocks.stateMetrics).toBeUndefined();
    db.collection("stateMetrics").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "PA",
          countryId: "UK",
          healthcare: {
            physicianRate: { value: 10 },
            publicHealthPreparedness: { value: 100 },
            uninsuredRate: { value: 0 },
          },
        },
      ]),
    });
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, [pa], 13);
    expect(readings[pa._id]!.updates["16"]?.value).toBeCloseTo(pa.observations["16"]!.value!);
    expect(readings[pa._id]!.updates["18"]?.value).toBeCloseTo(pa.observations["18"]!.value!);
  });
  it("does not hide an incomplete or mismatched current board behind legacy health stocks", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    const ct = boards.find((board) => board._id === "US:CT")!;
    db.collection("stateMetrics").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "CT",
          countryId: "US",
          healthcare: {
            physicianRate: { value: 3 },
            publicHealthPreparedness: { value: 80 },
            uninsuredRate: { value: 10 },
          },
        },
      ]),
    });
    for (const countryId of ["US", "UK"]) {
      db.collection("politicalMetrics").find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([{ _id: "CT", countryId, values: {} }]),
      });
      const readings = await collectResetMetricOwnerReadings(db as unknown as Db, [ct], 13, 1991);
      expect(readings[ct._id]!.updates["16"]?.value).toBeCloseTo(ct.observations["16"]!.value!);
      expect(readings[ct._id]!.updates["18"]?.value).toBeCloseTo(ct.observations["18"]!.value!);
    }
  });
  it("collects per-turn readings in batched projected reads", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, boards, 2);
    expect(Object.keys(readings)).toHaveLength(83);
    expect(readings["US:national"]!.updates["07"]?.value).toBe(4);
    expect(readings["US:national"]!.updates["09"]?.value).toBe(-1);
    expect(readings["US:national"]!.updates["10"]?.value).toBe(50);
    expect(db.collectionMocks.federalBudget!.find).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        projection: expect.objectContaining({
          "revenue.total": 1,
          "spending.total": 1,
        }),
      })
    );
    const pennsylvania = boards.find((board) => board._id === "US:PA")!;
    expect(readings["US:PA"]!.updates["02"]?.value).toBeCloseTo(
      pennsylvania.observations["02"]!.value!
    );
    expect(db.collectionMocks.macroMetrics!.find).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.federalBudget!.find).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.militaryUnits!.find).toHaveBeenCalledOnce();
  });

  it("recomputes national readiness from live roster condition on its 12-turn cadence", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    db.collection("militaryUnits").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(
        ["US", "UK", "JP"].map((countryId) => ({
          countryId,
          basePower: 100,
          readiness: 80,
          integrity: 50,
          supply: 100,
          readyAtTurn: 1,
        }))
      ),
    });
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, boards, 13);
    expect(readings["US:national"]!.updates["57"]?.value).toBe(40);
    expect(readings["UK:national"]!.updates["57"]?.value).toBe(40);
    expect(db.collectionMocks.militaryUnits!.find).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.militaryUnits!.find).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        projection: expect.objectContaining({
          basePower: 1,
          readiness: 1,
          integrity: 1,
          supply: 1,
        }),
      })
    );
  });

  it("withholds readiness if a country has no military roster", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    db.collection("militaryUnits").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, boards, 13);
    expect(readings["US:national"]!.updates["57"]).toBeUndefined();
  });

  it("reads realized cohort-owner outcomes only from this turn's receipt", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    db.collection("militaryUnits").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("macroMetrics").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "PA",
          countryId: "US",
          resetCohortReading: {
            asOfTurn: 49,
            populationGrowthAnnualized: 1.3,
            realizedTfr: 2.07,
            dependencyBurden15To64: 50,
            periodLifeExpectancy: lifeOpening.US.PA!.modeledYears + 1,
          },
        },
      ]),
    });
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, boards, 49);
    expect(readings["US:PA"]!.cohortDue).toBe(true);
    expect(readings["US:PA"]!.updates["56"]?.value).toBe(50);
    expect(readings["US:PA"]!.updates["54"]?.value).toBe(1.3);
    expect(readings["US:PA"]!.updates["55"]?.value).toBe(2.07);
    expect(readings["US:PA"]!.updates["20"]?.value).toBeCloseTo(
      lifeOpening.US.PA!.openingYears + 1
    );
    expect(db.collectionMocks.regionDemographics).toBeUndefined();
  });

  it("reads model-owned economic results without flattening regional differences or reading political scores", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    db.collection("macroMetrics").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "PA",
          countryId: "US",
          economic: {
            unemploymentRate: { value: 6.2 },
            povertyRate: { value: 12.3 },
            gdpGrowth: { value: 1.8 },
            productivityGrowth: { value: 1.1 },
            tradeBalance: { value: -2.4 },
          },
        },
        {
          _id: "CA",
          countryId: "US",
          economic: {
            unemploymentRate: { value: 8.4 },
            povertyRate: { value: 10.1 },
            gdpGrowth: { value: 2.6 },
            productivityGrowth: { value: 1.9 },
            tradeBalance: { value: 1.6 },
          },
        },
      ]),
    });
    db.collection("militaryUnits").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, boards, 49);
    expect(readings["US:PA"]!.updates["01"]?.value).toBe(6.2);
    expect(readings["US:CA"]!.updates["01"]?.value).toBe(8.4);
    expect(readings["US:PA"]!.updates["03"]?.value).toBe(12.3);
    expect(readings["US:PA"]!.updates["03"]?.status).toBe("proxy");
    expect(readings["US:PA"]!.updates["03"]?.note).toContain("modeled poverty line");
    expect(readings["US:CA"]!.updates["05"]?.value).toBe(2.6);
    expect(readings["US:PA"]!.updates["06"]?.value).toBe(1.1);
    expect(readings["US:PA"]!.updates["08"]?.source).toContain(
      "current cleared-flow ledger unavailable"
    );
    expect(readings["US:CA"]!.updates["08"]?.status).toBe("proxy");
    expect(readings["US:PA"]!.updates["14"]).toMatchObject({
      status: "proxy",
      source: "provisional continuity owner: higher_education",
    });
    expect(readings["US:PA"]!.updates["16"]?.source).toContain("owned health");
    // Health proxies may use the current health board; economic values above
    // still come exclusively from macroMetrics.
    expect(db.collectionMocks.politicalMetrics).toBeUndefined();
  });

  it("rejects a macro row assigned to another country", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    db.collection("macroMetrics").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "PA",
          countryId: "UK",
          economic: { unemploymentRate: { value: 99 } },
        },
      ]),
    });
    db.collection("militaryUnits").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, boards, 49);
    expect(readings["US:PA"]!.updates["01"]).toBeUndefined();
  });

  it("refuses to treat an old cohort receipt as this year's outcome", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    db.collection("militaryUnits").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("macroMetrics").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "PA",
          countryId: "US",
          resetCohortReading: {
            asOfTurn: 48,
            populationGrowthAnnualized: 1,
            realizedTfr: 2,
            dependencyBurden15To64: 50,
          },
        },
      ]),
    });
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, boards, 49);
    expect(readings["US:PA"]!.cohortDue).toBe(true);
    expect(readings["US:PA"]!.updates["54"]).toBeUndefined();
    expect(readings["US:PA"]!.updates["55"]).toBeUndefined();
    expect(readings["US:PA"]!.updates["56"]).toBeUndefined();
    const board = { ...boards.find((candidate) => candidate._id === "US:PA")!, asOfTurn: 48 };
    const result = refreshResetMetricBoard({
      board,
      turn: 49,
      ...readings["US:PA"]!,
    });
    expect(result.missingDueIds).toEqual(expect.arrayContaining(["54", "55", "56"]));
  });

  it("uses the frozen 1991 purchasing anchor rather than compounding yesterday's index", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    const advanced = boards.map((board) => ({ ...board, asOfTurn: 2 }));
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, advanced, 3);
    const pennsylvania = boards.find((board) => board._id === "US:PA")!;
    expect(readings["US:PA"]!.updates["02"]?.value).toBeCloseTo(
      pennsylvania.observations["02"]!.value!
    );
  });

  it("can collect the same owner readings again after a partial same-turn write", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    const partlyWritten = boards.map((board, index) =>
      index < 10 ? { ...board, asOfTurn: 2 } : board
    );
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, partlyWritten, 2);
    expect(readings["US:national"]!.updates["07"]?.value).toBe(
      boards.find((b) => b._id === "US:national")!.observations["07"]!.value
    );
    expect(readings["US:PA"]!.updates["02"]?.value).toBeTypeOf("number");
  });

  it("withholds an owner reading when its physical input is missing", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    db.collection("federalBudget").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, boards, 2);
    expect(readings["US:national"]!.updates["07"]).toBeUndefined();
    expect(readings["US:national"]!.updates["09"]).toBeUndefined();
    expect(readings["US:national"]!.updates["10"]).toBeUndefined();
    expect(readings["US:national"]!.updates["58"]?.status).toBe("proxy");
  });

  it("moves a provisional metric toward its funded-law settlement and back when the law lapses", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    const board = boards.find((candidate) => candidate._id === "JP:KAN")!;
    const opening = board.observations["26"]!.value!;
    db.collection("resetLawPrograms").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "test-world:JP:national:L25",
          effectiveTurn: 2,
          country: "JP",
          scope: "national",
          familyId: "L25",
          fundingAccountId: "JP:jp_land_ministry",
          primaryMetricEffects: [{ metricId: "26", favorableNormalizedPoints: 0.89 }],
        },
      ]),
    });
    db.collection("resetDepartmentAccounts").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "JP:jp_land_ministry",
          accruedThroughTurn: 13,
          countryId: "JP",
          externallySettled: false,
          lastProgramDelivery: { L25: { implementationFactor: 1 } },
        },
      ]),
    });
    // Current funded pressure now advances the estimate on every published turn.
    const funded = await collectResetMetricOwnerReadings(db as unknown as Db, [board], 13);
    const lifted = funded[board._id]!.updates["26"]!;
    expect(lifted.status).toBe("proxy");
    expect(lifted.value!).toBeGreaterThan(opening);
    expect(lifted.source).toContain("funded policy delivery and lagged game conditions");
    // A metric the law does not target is still a plain carry-forward.
    expect(funded[board._id]!.updates["27"]!.value).toBe(board.observations["27"]!.value);
    expect(funded[board._id]!.updates["27"]!.source).toBe("provisional continuity owner: transit");
    // Live owners are untouched by pressure.
    expect(funded[board._id]!.updates["05"]).toBeUndefined();

    // Defunded: the delivery factor drops to zero, and the line drifts back.
    db.collection("resetDepartmentAccounts").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "JP:jp_land_ministry",
          countryId: "JP",
          externallySettled: false,
          lastProgramDelivery: { L25: { implementationFactor: 0 } },
        },
      ]),
    });
    const advanced = refreshResetMetricBoard({
      board,
      turn: 13,
      allowCatchUp: true,
      ...funded[board._id]!,
    }).board;
    const replay = await collectResetMetricOwnerReadings(db as unknown as Db, [advanced], 13);
    expect(replay[board._id]!.updates["26"]).toEqual(advanced.observations["26"]);
    // Trimming the chart must not move the policy baseline to a later observation.
    const trimmed = {
      ...advanced,
      history: { ...advanced.history, "26": [{ turn: 13, value: lifted.value! }] },
    };
    const usingOpening = await collectResetMetricOwnerReadings(db as unknown as Db, [trimmed], 25);
    const lapsed = await collectResetMetricOwnerReadings(db as unknown as Db, [advanced], 25);
    expect(usingOpening[board._id]!.updates["26"]!.value).toBe(
      lapsed[board._id]!.updates["26"]!.value
    );
    const relaxed = lapsed[advanced._id]!.updates["26"]!.value!;
    expect(relaxed).toBeLessThan(lifted.value!);
    expect(relaxed).toBeGreaterThan(opening);
  });

  it("applies an active national Cabinet initiative to the regional boards it reaches", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    const board = boards.find((candidate) => candidate._id === "JP:KAN")!;
    db.collection("resetCabinetActionStates").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "JP",
          active: [
            {
              actionId: "JP:land_minister:1",
              country: "JP",
              seatId: "land_minister",
              scope: "Nat",
              target: "M26",
              strength: 0.14,
              startsTurn: 10,
              expiresTurn: 30,
            },
          ],
        },
      ]),
    });
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, [board], 13);
    expect(readings[board._id]!.updates["26"]!.value!).toBeGreaterThan(
      board.observations["26"]!.value!
    );
  });

  it("provides an explicitly provisional owner for every non-physical due metric", async () => {
    const db = createMockDb();
    mockOwnerSources(db);
    const readings = await collectResetMetricOwnerReadings(db as unknown as Db, boards, 2);
    for (const board of boards) {
      const due = refreshResetMetricBoard({ board, turn: 2, ...readings[board._id]! });
      expect(due.missingDueIds.filter((id) => !FAIL_CLOSED_TEST_IDS.has(id))).toEqual([]);
    }
  });
});

const FAIL_CLOSED_TEST_IDS = new Set([
  "01",
  "03",
  "05",
  "06",
  "07",
  "08",
  "09",
  "10",
  "16",
  "18",
  "20",
  "54",
  "55",
  "56",
  "57",
]);

it("captures the existing state read's weights only on history sample turns", async () => {
  const db = createMockDb();
  mockOwnerSources(db);
  const board = boards.find((b) => b._id === "US:CT")!;
  db.collection("states").find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue([
      {
        _id: "CT",
        countryId: "US",
        population: 100,
        workingAgePopulation: 60,
        votingEligiblePopulation: 80,
        gdp: 1000,
      },
    ]),
  });
  const sampled = await collectResetMetricOwnerReadings(db as unknown as Db, [board], 13);
  expect(sampled[board._id]!.historyWeights).toMatchObject({
    "01": 60,
    "05": 1000,
    "35": 100,
    "51": 80,
  });
  const ordinary = await collectResetMetricOwnerReadings(db as unknown as Db, [board], 14);
  expect(ordinary[board._id]!.historyWeights).toBeUndefined();
  expect(db.collection("states").find).toHaveBeenCalledTimes(2);
});

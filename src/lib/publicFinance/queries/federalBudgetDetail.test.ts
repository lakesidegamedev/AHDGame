import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { buildFyHistory, projectSovereign } from "./federalBudgetDetail";
import { sovereignInputsFromFiscalClose } from "@/lib/budget/rules/sovereignInputs";
import { ANNUAL_APPROPRIATION_REDUCTION_LINE } from "@/lib/budget/rules/annualAppropriations";

// Revenue recompute is independent of the fiscal-year derivation under test.
vi.mock("@/lib/budget/revenue", () => ({
  calculateFederalRevenue: vi.fn().mockResolvedValue({ total: 1_000_000 }),
  computeTaxBaseGdpShareBaseline: vi.fn().mockReturnValue({}),
}));

describe("buildFyHistory", () => {
  it("carries booked interest into prior-close comparisons without repricing debt", () => {
    const budget = {
      fiscalYear: 2026,
      revenue: { total: 105 },
      spending: { total: 100, debtInterest: 30 },
      debtToGdpRatio: 0.85,
      gdp: 1_000,
      creditRating: "A" as const,
      debt: { principal: 850, interestRate: 0.05 },
      economicFactors: { gdpGrowth: 2, inflationRate: 3 },
    };
    const frozen = buildFyHistory([{ fiscalYear: 2025, budget }], null)[0];
    const live = buildFyHistory([], { ...budget, spending: { total: 100, debtInterest: 0 } })[0];
    expect(frozen.debtInterest).toBe(30);
    expect(sovereignInputsFromFiscalClose(frozen)?.primaryBalanceToGdp).toBe(0.035);
    expect(live.debtInterest).toBe(0);
    expect(sovereignInputsFromFiscalClose(live)?.primaryBalanceToGdp).toBe(0.005);
    const legacy = buildFyHistory([], { ...budget, spending: { total: 100 } })[0];
    expect(sovereignInputsFromFiscalClose(legacy)).toBeNull();
  });

  it("assembles ascending fyHistory with the live year appended last", () => {
    const snaps = [
      {
        fiscalYear: 2025,
        budget: {
          revenue: { total: 11 },
          spending: { total: 12 },
          debtToGdpRatio: 0.72,
          gdp: 104,
          creditRating: "A",
        },
      },
      {
        fiscalYear: 2024,
        budget: {
          revenue: { total: 10 },
          spending: { total: 12 },
          debtToGdpRatio: 0.7,
          gdp: 100,
          creditRating: "A",
        },
      },
    ];
    const live = {
      fiscalYear: 2026,
      revenue: { total: 12 },
      spending: { total: 13 },
      debtToGdpRatio: 0.74,
      gdp: 108,
      creditRating: "A",
    };
    const h = buildFyHistory(snaps as never, live as never);
    expect(h.map((x) => x.fy)).toEqual([2024, 2025, 2026]);
    expect(h[2]).toMatchObject({
      fy: 2026,
      revenue: 12,
      spending: 13,
      debtToGdp: 0.74,
      gdp: 108,
      rating: "A",
    });
  });

  it("prefers the live year over a snapshot for the same fiscal year (no dup)", () => {
    const snaps = [
      {
        fiscalYear: 2026,
        budget: {
          revenue: { total: 99 },
          spending: { total: 99 },
          debtToGdpRatio: 0.9,
          gdp: 1,
          creditRating: "BBB",
        },
      },
    ];
    const live = {
      fiscalYear: 2026,
      revenue: { total: 12 },
      spending: { total: 13 },
      debtToGdpRatio: 0.74,
      gdp: 108,
      creditRating: "A",
    };
    const h = buildFyHistory(snaps as never, live as never);
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ fy: 2026, revenue: 12, rating: "A" });
  });
});

describe("projectSovereign", () => {
  it("defaults to normal / open when no sovereign fields are present", () => {
    expect(projectSovereign({}, 100)).toMatchObject({
      state: "normal",
      demandRatio: null,
      failedAuctions: 0,
      marketAccess: "Open",
    });
  });

  it("projects the live signals and a market-access lock vs current turn", () => {
    expect(
      projectSovereign(
        {
          sovereignCrisisState: "warning",
          lastAuctionDemandRatio: 1.8,
          failedAuctionConsecutiveCount: 1,
          marketAccessLockedUntilTurn: 200,
        },
        100
      )
    ).toMatchObject({
      state: "warning",
      demandRatio: 1.8,
      failedAuctions: 1,
      marketAccess: "Locked",
    });
  });

  it("projects the latest austerity package only while its approval cost is fading", () => {
    const lastPackage = {
      fiscalYear: 2031,
      appliedTurn: 1000,
      sizeGdpShare: 0.04,
      taxRise: 30,
      spendingCut: 70,
      approvalCost: 6,
    };
    const fresh = projectSovereign({ fiscalConsolidation: { lastPackage } }, 1000);
    expect(fresh.consolidation).toMatchObject({
      fiscalYear: 2031,
      sizeGdpShare: 0.04,
      taxShare: 0.3,
      cutShare: 0.7,
      approvalCost: 6,
      approvalEffectNow: 6,
    });
    const half = projectSovereign({ fiscalConsolidation: { lastPackage } }, 1024);
    expect(half.consolidation?.approvalEffectNow).toBeCloseTo(3);
    expect(
      projectSovereign({ fiscalConsolidation: { lastPackage } }, 1048).consolidation
    ).toBeNull();
    expect(projectSovereign({}, 1000).consolidation).toBeNull();
  });

  it("treats an elapsed lock turn as open", () => {
    expect(projectSovereign({ marketAccessLockedUntilTurn: 50 }, 100).marketAccess).toBe("Open");
  });

  it("surfaces ceiling proximity from current headroom and deficit", () => {
    expect(
      projectSovereign(
        {
          debt: { principal: 892, ceiling: 1_000 },
          revenue: { total: 1_000 },
          spending: { total: 1_070 },
        },
        100
      )
    ).toMatchObject({
      ceilingUseRatio: 0.892,
      ceilingHeadroom: 108,
      ceilingHeadroomYears: 108 / 70,
      ceilingStatus: "warning",
    });
  });

  it("marks a sovereign at or beyond the limit as critical or exceeded", () => {
    expect(projectSovereign({ debt: { principal: 960, ceiling: 1_000 } }, 100).ceilingStatus).toBe(
      "critical"
    );
    expect(
      projectSovereign({ debt: { principal: 1_001, ceiling: 1_000 } }, 100).ceilingStatus
    ).toBe("exceeded");
  });
});

describe("loadFederalBudgetDetail — fiscal year is preset-aware", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("federalBudget");
    db.collection("gameState");
    db.collectionMocks.federalBudget!.findOne.mockResolvedValue({
      _id: "IE",
      countryId: "IE",
      taxRates: {},
      revenue: { total: 1_000_000 },
      spending: { byCategory: {}, stateGrants: 0, debtInterest: 0, total: 0 },
      debt: { principal: 0, interestRate: 0 },
      gdp: 34_000_000_000,
      currencyCode: "EUR",
    });
  });

  async function loadIE() {
    const { loadFederalBudgetDetail } = await import("./federalBudgetDetail");
    return loadFederalBudgetDetail({
      db: db as unknown as Db,
      countryId: "IE" as CountryId,
      requestUrl: "http://localhost/api/country/ie/budget/federal",
    });
  }

  it.each([
    { enabled: true, start: 1, percent: 50, available: 24000, status: "funded" },
    { enabled: true, start: 1, percent: 150, available: 72000, status: "funded" },
    { enabled: true, start: 1, percent: null, available: 0, status: "shutdown" },
    { enabled: false, start: 1, percent: 50, available: null, status: null },
    { enabled: true, start: 120, percent: 50, available: null, status: null },
  ])(
    "shows annual authority separately for a $percent percent vote, policy $enabled from turn $start",
    async ({ enabled, start, percent, available, status }) => {
      db.collection("gameConfig").findOne.mockResolvedValue({ politicalEconomyV2Enabled: enabled });
      db.collectionMocks.gameState!.findOne.mockResolvedValue({
        _id: "current",
        currentTurn: 99,
        currentYear: 1993,
        appropriationsEnabled: true,
        appropriationsStartTurn: start,
      });
      db.collectionMocks.federalBudget!.findOne.mockResolvedValue({
        _id: "IE",
        countryId: "IE",
        taxRates: {},
        revenue: { total: 1000000 },
        debt: { principal: 0, interestRate: 0 },
        gdp: 34000000000,
        currencyCode: "EUR",
        spending: {
          byCategory: { other: 48000, welfare: 24000 },
          stateGrants: 0,
          debtInterest: 0,
          total: 72000,
          supplyPrograms: [
            {
              category: "other",
              deliveryCategory: "education",
              programId: "schools",
              annual: 48000,
              protected: false,
            },
            { category: "welfare", programId: "benefits", annual: 24000, protected: true },
          ],
        },
        legislativeSupply: {
          revision: 1,
          grants:
            percent === null
              ? []
              : [
                  {
                    kind: "annual",
                    billId: "act",
                    effectiveTurn: 97,
                    periodStart: 97,
                    through: 144,
                    lines: [{ programId: "schools", percent }],
                  },
                ],
        },
      });
      const result = await loadIE();
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.body.budget.spending.total).toBe(72000);
      const funding = "serviceFunding" in result.body ? result.body.serviceFunding : undefined;
      if (available === null) expect(funding).toBeUndefined();
      else
        expect(funding).toEqual({
          turn: 99,
          status,
          lines: [
            { category: "education", planned: 48000, available },
            { category: "welfare", planned: 24000, available: 24000 },
          ],
        });
    }
  );

  it("prefers the engine-maintained gameState.currentYear (1991 world at turn 99 -> FY1993)", async () => {
    db.collectionMocks.gameState!.findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 99,
      currentYear: 1993,
      startingYear: 2019, // deliberately inconsistent — currentYear must win
      preset: "1991-default",
    });
    const result = await loadIE();
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.body.budget.fiscalYear).toBe(1993);
  });

  it("falls back to startingYear + elapsed years when currentYear is absent: turn 99 -> FY1993", async () => {
    db.collectionMocks.gameState!.findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 99,
      startingYear: 1991,
    });
    const result = await loadIE();
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.body.budget.fiscalYear).toBe(1993);
  });

  it("falls back to STARTING_YEAR (2019) when both fields are absent (legacy row): turn 99 -> FY2021", async () => {
    db.collectionMocks.gameState!.findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 99,
    });
    const result = await loadIE();
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.body.budget.fiscalYear).toBe(2021);
  });

  it("preserves seed revenue when no booked budget exists", async () => {
    db.collectionMocks.federalBudget!.findOne.mockResolvedValue(null);
    const { initialNationalBudgets } = await import("@/lib/seeds/reference/budgets");
    const { calculateFederalRevenue } = await import("@/lib/budget/revenue");
    const seed = initialNationalBudgets.find((entry) => entry.countryId === "IE");
    expect(seed).toBeDefined();

    const result = await loadIE();
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.body.budget.revenue).toEqual(seed?.revenue);
    expect(calculateFederalRevenue).not.toHaveBeenCalled();
  });

  it.each([
    { turn: 606, amountLocal: 24320, visible: true },
    { turn: 606, amountLocal: 0, visible: true },
    { turn: 605, amountLocal: 24320, visible: false },
    { turn: 607, amountLocal: 24320, visible: false },
    { turn: 606, amountLocal: -1, visible: false },
  ])(
    "keeps annual totals and cash separate from the wage receipt for $turn ($amountLocal)",
    async ({ turn, amountLocal, visible }) => {
      const { RESET_V2_SEED_REVISION } = await import("@/lib/resetVersions/rules");
      db.collectionMocks.federalBudget!.findOne.mockResolvedValue({
        _id: "CA",
        countryId: "CA",
        taxRates: {},
        revenue: { total: 1_000_000 },
        spending: {
          byCategory: { health: 700, education: 200, [ANNUAL_APPROPRIATION_REDUCTION_LINE]: -150 },
          stateGrants: 80,
          debtInterest: 20,
          total: 850,
        },
        debt: { principal: 3_280_000_000_000, interestRate: 0.03, ceiling: 3_167_000_000_000 },
        wageWithholdingReceiptsLocal: { turn, amountLocal },
        treasuryCashLocal: 0,
        gdp: 3_000_000_000_000,
        currencyCode: "CAD",
      });
      db.collectionMocks.gameState!.findOne.mockResolvedValue({
        _id: "current",
        currentTurn: 606,
        preset: "2027-default",
        resetWorldId: "world-ca",
        metricsSystemVersion: "v2",
        cabinetSystemVersion: "v2",
        resetVersionSeeds: {
          metrics: {
            worldId: "world-ca",
            revision: RESET_V2_SEED_REVISION.metrics,
            sourceTurn: 1,
            completedAt: "done",
            verificationHash: "verified",
            countries: ["US", "UK", "JP", "CA"],
          },
          cabinet: {
            worldId: "world-ca",
            revision: RESET_V2_SEED_REVISION.cabinet,
            sourceTurn: 1,
            completedAt: "done",
            verificationHash: "verified",
            countries: ["US", "UK", "JP", "CA"],
          },
        },
      });
      const lastSettlement = {
        turn: 606,
        opening: 50,
        revenue: 20,
        authorityPaid: 10,
        bondNet: 0,
        financing: 0,
        closing: 60,
      };
      db.collection("resetNationalTreasuries").find.mockReturnValue({
        toArray: vi.fn(async () => [
          {
            _id: "CA",
            countryId: "CA",
            worldId: "world-ca",
            lastSettlement,
            cash: 6_523_000_000_000,
          },
        ]),
      });
      const { loadFederalBudgetDetail } = await import("./federalBudgetDetail");
      const result = await loadFederalBudgetDetail({
        db: db as unknown as Db,
        countryId: "CA" as CountryId,
        requestUrl: "http://localhost/api/country/ca/budget/federal",
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(db.collectionMocks.gameState!.findOne).toHaveBeenCalledWith(
          { _id: "current" },
          expect.objectContaining({ projection: expect.objectContaining({ preset: 1 }) })
        );
        expect(result.body).toMatchObject({ lastSettlement });
        expect("wageTaxReceipt" in result.body ? result.body.wageTaxReceipt : undefined).toEqual(
          visible ? { turn, amountLocal } : undefined
        );
        expect(result.body.budget.revenue.total).toBe(1_000_000);
        const { byCategory, stateGrants, debtInterest, total } = result.body.budget.spending;
        expect(byCategory[ANNUAL_APPROPRIATION_REDUCTION_LINE]).toBe(-150);
        const categories = Object.values(byCategory).reduce((sum, amount) => sum + amount, 0);
        expect(categories + stateGrants + debtInterest).toBe(total);
        expect(total).toBe(850);
        expect("treasuryCashLocal" in result.body.budget).toBe(true);
        if ("treasuryCashLocal" in result.body.budget) {
          expect(result.body.budget.treasuryCashLocal).toBe(6_523_000_000_000);
        }
      }
    }
  );
});

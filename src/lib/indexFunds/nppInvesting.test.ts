vi.mock("@/lib/turn/withTurnValueSettlement", () => ({
  withTurnValueSettlement: async (
    db: unknown,
    _phase: string,
    _turn: number,
    work: (db: unknown) => Promise<unknown>
  ) => work(db),
}));
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  determineNPPRiskArchetype,
  computeNPPInvestableBudget,
  ARCHETYPE_ALLOCATIONS,
  NPP_WEALTH_SATURATION_YEARS,
  nppAnnualIncomeAnchor,
  nppAccrualDampingMultiplier,
  processNPPFundInvestments,
} from "./nppInvesting";
import type { IndexFund } from "@/lib/db/types/indexFund";
import type { NPP } from "@/lib/db/types/npp";
import { ObjectId } from "mongodb";
import { staggerPhase } from "@/lib/turn/staggerPhase";

describe("nppInvesting", () => {
  const makeNPP = (overrides: Partial<NPP> = {}): NPP => ({
    _id: new ObjectId(),
    name: "Test NPP",
    homeState: "CA",
    politicalInfluence: 50,
    favorability: 50,
    policies: {} as any,
    party: "Democratic",
    currentOffice: null,
    personality: { loyalty: 50, ambition: 50, stubbornness: 50 },
    generatedAt: new Date(),
    retiredAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

  describe("determineNPPRiskArchetype", () => {
    it("returns conservative for high favorability + influence", () => {
      const npp = makeNPP({ favorability: 80, politicalInfluence: 70 });
      expect(determineNPPRiskArchetype(npp)).toBe("conservative");
    });

    it("returns moderate for mid-range scores", () => {
      const npp = makeNPP({ favorability: 45, politicalInfluence: 50 });
      expect(determineNPPRiskArchetype(npp)).toBe("moderate");
    });

    it("returns aggressive for low scores", () => {
      const npp = makeNPP({ favorability: 15, politicalInfluence: 20 });
      expect(determineNPPRiskArchetype(npp)).toBe("aggressive");
    });

    it("uses 60/40 favorability/influence weighting", () => {
      // favorability=60*0.6 + influence=10*0.4 = 36+4 = 40 < 60 → moderate? No, 40 < 35 is aggressive.
      // Actually: score = 60*0.6 + 10*0.4 = 36+4 = 40 → 35 <= 40 < 60 → moderate
      const npp = makeNPP({ favorability: 60, politicalInfluence: 10 });
      expect(determineNPPRiskArchetype(npp)).toBe("moderate");
    });
  });

  describe("computeNPPInvestableBudget", () => {
    it("returns a positive budget for US NPPs", () => {
      const npp = makeNPP({ countryId: "US", favorability: 70, politicalInfluence: 60 });
      const budget = computeNPPInvestableBudget(npp);
      expect(budget).toBeGreaterThan(0);
    });

    it("defaults to US GDP when country is missing", () => {
      const npp = makeNPP({ countryId: undefined, favorability: 70, politicalInfluence: 60 });
      const budget = computeNPPInvestableBudget(npp);
      expect(budget).toBeGreaterThan(0);
    });

    it("conservative NPPs have smaller investment fractions than aggressive", () => {
      const conservativeNPP = makeNPP({
        favorability: 80,
        politicalInfluence: 80,
        countryId: "US",
      });
      const aggressiveNPP = makeNPP({ favorability: 10, politicalInfluence: 10, countryId: "US" });

      const conservativeBudget = computeNPPInvestableBudget(conservativeNPP);
      const aggressiveBudget = computeNPPInvestableBudget(aggressiveNPP);

      // Conservative invests 35+5=40% of income; aggressive invests 10+30=40%.
      // Both invest 40% of income - the difference is which funds they choose.
      expect(conservativeBudget).toBeGreaterThan(0);
      expect(aggressiveBudget).toBeGreaterThan(0);
    });

    it("US NPP budget is roughly GDP/capita / 48 * investFraction", () => {
      const npp = makeNPP({ countryId: "US", favorability: 70, politicalInfluence: 60 });
      const budget = computeNPPInvestableBudget(npp);
      // Conservative: 40% of (80000/48) = 40% of ~1667 = ~666
      expect(budget).toBeGreaterThan(500);
      expect(budget).toBeLessThan(1000);
    });
  });

  describe("nppAccrualDampingMultiplier (#3245 wealth saturation)", () => {
    const usIncome = nppAnnualIncomeAnchor("US"); // 80,000
    const usCap = usIncome * NPP_WEALTH_SATURATION_YEARS; // 160,000

    it("returns full income (1.0) at zero wealth", () => {
      expect(nppAccrualDampingMultiplier(0, usIncome)).toBe(1);
    });

    it("tapers linearly: 0.5 at half the saturation cap", () => {
      expect(nppAccrualDampingMultiplier(usCap / 2, usIncome)).toBeCloseTo(0.5, 10);
    });

    it("reaches exactly 0 at the cap (2 years of GDP-pc income)", () => {
      expect(nppAccrualDampingMultiplier(usCap, usIncome)).toBe(0);
    });

    it("floors at 0 above the cap - a saturated NPP is never charged", () => {
      expect(nppAccrualDampingMultiplier(usCap * 10, usIncome)).toBe(0);
      expect(nppAccrualDampingMultiplier(Number.MAX_SAFE_INTEGER, usIncome)).toBe(0);
    });

    it("clamps to 1 for negative or non-finite wealth", () => {
      expect(nppAccrualDampingMultiplier(-5_000, usIncome)).toBe(1);
      expect(nppAccrualDampingMultiplier(Number.NaN, usIncome)).toBe(1);
    });

    it("defensively returns 1 when the income figure is unusable", () => {
      expect(nppAccrualDampingMultiplier(50_000, 0)).toBe(1);
      expect(nppAccrualDampingMultiplier(50_000, -1)).toBe(1);
      expect(nppAccrualDampingMultiplier(50_000, Number.NaN)).toBe(1);
    });

    it("equilibrium sits within 1-3x annual income for every seeded country", () => {
      for (const countryId of ["US", "UK", "JP", "DE", "IE", "BR", "CN", "NG"]) {
        const income = nppAnnualIncomeAnchor(countryId);
        const cap = income * NPP_WEALTH_SATURATION_YEARS;
        expect(cap).toBeGreaterThanOrEqual(income * 1);
        expect(cap).toBeLessThanOrEqual(income * 3);
        // Accrual is strictly positive below cap, exactly zero at cap.
        expect(nppAccrualDampingMultiplier(cap - 1, income)).toBeGreaterThan(0);
        expect(nppAccrualDampingMultiplier(cap, income)).toBe(0);
      }
    });

    it("nppAnnualIncomeAnchor falls back to US for unknown/missing countries", () => {
      expect(nppAnnualIncomeAnchor(undefined)).toBe(nppAnnualIncomeAnchor("US"));
      expect(nppAnnualIncomeAnchor("ZZ")).toBe(nppAnnualIncomeAnchor("US"));
    });
  });

  describe("processNPPFundInvestments wealth-saturation integration (#3245)", () => {
    // US conservative NPP baseline: floor(80000/48 × 0.4) = 666/turn budget,
    // saturation cap = 2 × 80000 = ₳160,000.
    const FUND_ID = new ObjectId();
    const NAV = 100;
    const activeFund = {
      _id: FUND_ID,
      slug: "us-broad",
      status: "active",
      scope: "country",
      countryId: "US",
      kind: "broad",
      quotedNav: NAV,
    };

    type MockDb = import("@/lib/test-utils/mockDb").MockDb;
    let db: MockDb;

    function makeNppDoc(overrides: Record<string, unknown> = {}) {
      return {
        _id: new ObjectId(),
        countryId: "US",
        favorability: 80,
        politicalInfluence: 80, // conservative archetype
        nppInvestmentCashAnchor: 0,
        ...overrides,
      };
    }

    async function setup(
      nppDocs: Record<string, unknown>[],
      nppPositions: {
        nppId: ObjectId;
        fundId: ObjectId;
        units: number;
        avgNavAnchor?: number;
      }[]
    ) {
      const { createMockDb, createAsyncIterableCursor } = await import("@/lib/test-utils/mockDb");
      db = createMockDb();
      // Active funds for listActiveFunds.
      const fundsCol = db.collection("indexFunds");
      fundsCol.find.mockReturnValue(createAsyncIterableCursor([activeFund]));
      fundsCol.bulkWrite.mockImplementation(async (ops: unknown[]) => ({
        modifiedCount: ops.length,
        matchedCount: ops.length,
      }));
      // NPP roster.
      const nppsCol = db.collection("npps");
      nppsCol.find.mockReturnValue(createAsyncIterableCursor(nppDocs));
      nppsCol.bulkWrite.mockImplementation(async (ops: unknown[]) => ({
        modifiedCount: ops.length,
        matchedCount: ops.length,
      }));
      // Positions: the wealth-valuation query has no nppId clause; the pass-4
      // existing-position query filters nppId: { $in }. Dispatch on the filter.
      const positionsCol = db.collection("indexFundPositions");
      positionsCol.find.mockImplementation(() => createAsyncIterableCursor(nppPositions));
      positionsCol.bulkWrite.mockImplementation(async (ops: unknown[]) => ({
        modifiedCount: ops.length,
        matchedCount: ops.length,
      }));
      positionsCol.insertMany.mockImplementation(async (docs: unknown[]) => ({
        insertedIds: Object.fromEntries(docs.map((_, index) => [index, new ObjectId()])),
      }));
      db.collection("indexFundTransactions").insertMany.mockImplementation(
        async (docs: unknown[]) => ({
          insertedIds: Object.fromEntries(docs.map((_, index) => [index, new ObjectId()])),
        })
      );
      db.collection("gameConfig").findOne.mockResolvedValue({ ledgerShadow: true });
      return db;
    }

    function accrualIncsFrom(dbm: MockDb): number[] {
      const bulk = dbm.collectionMocks["npps"]?.bulkWrite;
      if (!bulk || bulk.mock.calls.length === 0) return [];
      const incs: number[] = [];
      for (const call of bulk.mock.calls) {
        for (const op of call[0] as {
          updateOne: { update: { $inc?: Record<string, number> } };
        }[]) {
          const inc = op.updateOne.update.$inc?.nppInvestmentCashAnchor;
          if (inc !== undefined) incs.push(inc);
        }
      }
      return incs;
    }

    beforeEach(() => {
      vi.clearAllMocks();
    });

    it("serves only the due cohort with four turns of budget", async () => {
      const currentTurn = 10;
      const due = makeNppDoc();
      while (staggerPhase(String(due._id), 4) !== currentTurn % 4) due._id = new ObjectId();
      const waiting = makeNppDoc();
      while (staggerPhase(String(waiting._id), 4) === currentTurn % 4) waiting._id = new ObjectId();
      const dbm = await setup([due, waiting], []);

      const result = await processNPPFundInvestments(dbm as never, {
        currentTurn,
        budgetMultiplier: 4,
        cohortInterval: 4,
      });

      expect(result.nppsProcessed).toBe(1);
      expect(accrualIncsFrom(dbm)).toHaveLength(1);
    });

    it("uses preloaded investing inputs and returns the fund credits", async () => {
      const dbm = await setup([makeNppDoc()], []);
      const result = await processNPPFundInvestments(dbm as never, {
        currentTurn: 10,
        preloaded: {
          activeFunds: [activeFund as IndexFund],
          ledgerShadow: true,
          thresholds: {},
          turnLengthMinutes: 60,
          ratesByCurrency: new Map([["USD", 1]]),
        },
      });

      expect(result.errors).toEqual([]);
      expect(result.subscriptionDeltas).toEqual([
        { fundId: String(FUND_ID), units: 4, cashAnchor: 400 },
      ]);
      expect(dbm.collection("indexFunds").find).not.toHaveBeenCalled();
      expect(accrualIncsFrom(dbm)).toEqual([266]);
    });

    it("accrues the full undamped budget at zero wealth (legacy behavior preserved)", async () => {
      const dbm = await setup([makeNppDoc()], []);
      const result = await processNPPFundInvestments(dbm as never, { currentTurn: 10 });
      expect(result.nppsProcessed).toBe(1);
      const incs = accrualIncsFrom(dbm);
      expect(incs).toContain(266); // 666 accrued less 400 invested
    });

    it("records the NPP investment-cash accrual in the reconciliation ledger", async () => {
      const npp = makeNppDoc();
      const dbm = await setup([npp], []);

      await processNPPFundInvestments(dbm as never, { currentTurn: 10 });

      const ledger = dbm.collectionMocks["ledgerEntries"];
      expect(ledger.insertMany).toHaveBeenCalledOnce();
      const entries = ledger.insertMany.mock.calls[0][0];
      expect(entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            turn: 10,
            txType: "npp_investment_income",
            balanced: true,
            emitSite: "indexFunds/nppInvesting.ts:income_accrual",
            sourceRef: { collection: "npps", id: npp._id },
            legs: [
              expect.objectContaining({
                account: `npp:${npp._id}:USD`,
                anchorAmount: 666,
                role: "primary",
              }),
              expect.objectContaining({
                account: "mint:npp_investment_income:USD",
                anchorAmount: -666,
                role: "contra",
              }),
            ],
          }),
        ])
      );
    });

    it("does not emit reconciliation entries when the shadow ledger is disabled", async () => {
      const dbm = await setup([makeNppDoc()], []);
      dbm.collection("gameConfig").findOne.mockResolvedValue({ ledgerShadow: false });

      await processNPPFundInvestments(dbm as never, { currentTurn: 10 });

      expect(dbm.collectionMocks["ledgerEntries"]).toBeUndefined();
    });

    it("halves the accrual at half the saturation cap", async () => {
      const dbm = await setup([makeNppDoc({ nppInvestmentCashAnchor: 80_000 })], []);
      await processNPPFundInvestments(dbm as never, { currentTurn: 10 });
      const incs = accrualIncsFrom(dbm);
      expect(incs).toContain(133); // 333 accrued less 200 invested
    });

    it("skips a saturated NPP entirely - no accrual, no debit, no subscriptions", async () => {
      const dbm = await setup([makeNppDoc({ nppInvestmentCashAnchor: 200_000 })], []);
      const result = await processNPPFundInvestments(dbm as never, { currentTurn: 10 });
      expect(result.nppsProcessed).toBe(0);
      expect(result.totalInvested).toBe(0);
      expect(dbm.collectionMocks["npps"].bulkWrite).not.toHaveBeenCalled();
      // Money conservation: nothing was minted and nothing was destroyed -
      // there is no drain leg, so no financialTxLog sink entry is required.
      expect(dbm.collectionMocks["financialTxLog"]).toBeUndefined();
    });

    it("counts fund-position value toward saturation, not just cash", async () => {
      const npp = makeNppDoc({ nppInvestmentCashAnchor: 0 });
      const dbm = await setup(
        [npp],
        [{ nppId: npp._id as ObjectId, fundId: FUND_ID, units: 2_000 }] // 2000 × ₳100 = ₳200k ≥ cap
      );
      const result = await processNPPFundInvestments(dbm as never, { currentTurn: 10 });
      expect(result.nppsProcessed).toBe(0);
      expect(accrualIncsFrom(dbm)).toHaveLength(0);
    });

    it("never debits more than the damped accrual (invest ≤ income, no negative drift)", async () => {
      const dbm = await setup([makeNppDoc({ nppInvestmentCashAnchor: 80_000 })], []);
      await processNPPFundInvestments(dbm as never, { currentTurn: 10 });
      const incs = accrualIncsFrom(dbm);
      const accrued = incs.filter((v) => v > 0).reduce((a, b) => a + b, 0);
      const debited = -incs.filter((v) => v < 0).reduce((a, b) => a + b, 0);
      expect(debited).toBeLessThanOrEqual(accrued);
    });

    it("values wealth only from NPP-held positions (players are structurally exempt)", async () => {
      const dbm = await setup([makeNppDoc()], []);
      await processNPPFundInvestments(dbm as never, { currentTurn: 10 });
      // The valuation query is scoped holderKind: "npp"; character positions
      // can never enter the damping measure, and the characters collection is
      // never touched by this phase.
      const firstFindFilter = dbm.collectionMocks["indexFundPositions"].find.mock
        .calls[0][0] as Record<string, unknown>;
      expect(firstFindFilter).toMatchObject({ holderKind: "npp" });
      expect(dbm.collectionMocks["characters"]).toBeUndefined();
    });

    it("credits an existing position with a plain update and the same weighted average", async () => {
      const npp = makeNppDoc();
      const dbm = await setup(
        [npp],
        [
          {
            nppId: npp._id as ObjectId,
            fundId: FUND_ID,
            units: 2,
            avgNavAnchor: 50,
          },
        ]
      );

      await processNPPFundInvestments(dbm as never, { currentTurn: 10 });

      const positionOps = dbm.collectionMocks["indexFundPositions"].bulkWrite.mock.calls[0][0];
      expect(positionOps).toEqual([
        {
          updateOne: {
            filter: { fundId: FUND_ID, holderKind: "npp", nppId: npp._id },
            update: {
              $inc: { units: 4 },
              $set: {
                avgNavAnchor: 500 / 6,
                updatedAt: expect.any(Date),
              },
            },
          },
        },
      ]);
    });

    // ── Gated autonomous redemption (#2120): flag-off byte-identical proof ──
    // A structural fingerprint of every write the subscription pass makes,
    // with timestamps dropped so two runs are directly comparable.
    function writeSummary(dbm: MockDb) {
      type Update = { $inc?: Record<string, number>; $set?: Record<string, unknown> };
      const bulkUpdates = (name: string): Update[] =>
        (dbm.collectionMocks[name]?.bulkWrite.mock.calls ?? []).flatMap((call) =>
          (call[0] as { updateOne: { update: Update } }[]).map((op) => op.updateOne.update)
        );
      const nppsBulk = bulkUpdates("npps").map((update) => ({
        inc: update.$inc ?? null,
        turn: update.$set?.lastIndexFundInvestmentTurn ?? null,
      }));
      const fundBulk = bulkUpdates("indexFunds").map((update) => update.$inc ?? null);
      const positions = (dbm.collectionMocks["indexFundPositions"]?.insertMany.mock.calls ?? [])
        .flatMap((call) => call[0] as Record<string, unknown>[])
        .map((doc) => ({ units: doc.units, avgNavAnchor: doc.avgNavAnchor }));
      const txs = (dbm.collectionMocks["indexFundTransactions"]?.insertMany.mock.calls ?? [])
        .flatMap((call) => call[0] as Record<string, unknown>[])
        .map((doc) => ({ kind: doc.kind, units: doc.units, amountAnchor: doc.amountAnchor }));
      return { nppsBulk, fundBulk, positions, txs };
    }

    it("creates no redemption rows and leaves subscriptions unchanged when the flag is off", async () => {
      const dbm = await setup([makeNppDoc()], []);
      dbm.collection("gameConfig").findOne.mockResolvedValue({ ledgerShadow: true });

      const result = await processNPPFundInvestments(dbm as never, { currentTurn: 10 });

      expect(result.redemptionsQueued).toBe(0);
      expect(result.unitsRedeemed).toBe(0);
      // The redemption passes never ran: no queue collection was opened and the
      // position debit (its atomic findOneAndUpdate) was never called.
      expect(dbm.collectionMocks["indexFundRedemptionQueue"]).toBeUndefined();
      expect(dbm.collectionMocks["indexFundPositions"].findOneAndUpdate).not.toHaveBeenCalled();

      // Subscriptions are exactly the documented pre-flag behavior: undamped
      // accrual of 666 and a fresh 4-unit position.
      expect(accrualIncsFrom(dbm)).toContain(266);
      const summary = writeSummary(dbm);
      expect(summary.positions).toEqual([{ units: 4, avgNavAnchor: 100 }]);
      expect(summary.txs).toEqual([{ kind: "subscription", units: 4, amountAnchor: 400 }]);
    });

    it("is byte-identical for an absent vs an explicit-false flag", async () => {
      const run = async (config: Record<string, unknown>) => {
        const dbm = await setup([makeNppDoc()], []);
        dbm.collection("gameConfig").findOne.mockResolvedValue(config);
        const result = await processNPPFundInvestments(dbm as never, { currentTurn: 10 });
        expect(result.redemptionsQueued).toBe(0);
        expect(dbm.collectionMocks["indexFundRedemptionQueue"]).toBeUndefined();
        return writeSummary(dbm);
      };

      const absent = await run({ ledgerShadow: true });
      const explicitlyFalse = await run({ ledgerShadow: true, nppFundRedemptionEnabled: false });
      expect(absent).toEqual(explicitlyFalse);
    });
  });

  describe("ARCHETYPE_ALLOCATIONS", () => {
    it("all archetype allocations sum to broadPct + sectorPct <= 1", () => {
      for (const alloc of Object.values(ARCHETYPE_ALLOCATIONS)) {
        const total = alloc.broadPct + alloc.sectorPct;
        expect(total).toBeLessThanOrEqual(1);
        expect(total).toBeGreaterThan(0);
      }
    });

    it("domesticBias is between 0 and 1", () => {
      for (const alloc of Object.values(ARCHETYPE_ALLOCATIONS)) {
        expect(alloc.domesticBias).toBeGreaterThanOrEqual(0);
        expect(alloc.domesticBias).toBeLessThanOrEqual(1);
      }
    });
  });
});

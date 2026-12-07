// Collection-only host fixtures; frozen claims and cash rollback have actual transaction tests.
vi.mock("./frozenBondTurnInput", () => ({
  frozenBondTurnInput: (
    db: import("mongodb").Db,
    _name: string,
    _turn: number,
    load: (db: import("mongodb").Db) => Promise<unknown>
  ) => load(db),
  settleBondTurnBatches: (
    db: import("mongodb").Db,
    _name: string,
    _turn: number,
    rows: unknown[],
    apply: (db: import("mongodb").Db, rows: unknown[]) => Promise<unknown>
  ) => apply(db, rows),
}));
vi.mock("./withTurnValueSettlement", () => ({
  readTurnValueSettlement: async () => ({ worldId: "legacy", applied: false }),
  withTurnValueSettlement: (
    db: import("mongodb").Db,
    _phase: string,
    _turn: number,
    work: (db: import("mongodb").Db) => Promise<unknown>
  ) => work(db),
}));
/**
 * Unit tests for processBondTurn: bond interest, maturity, and default handling.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { Db } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import { ObjectId } from "mongodb";
import { resetCorpFxRateCacheForTests } from "@/lib/currency/corporationCapital";
// Static imports on purpose: bondTurn pulls a large transitive graph whose
// cold vite transform (~31s) exceeds the 15s per-test timeout. A dynamic
// import("./bondTurn") inside a test pays that cost inside the timeout window;
// the timed-out execution then keeps running as a zombie and steals the next
// test's getDb-backed mocks. Static imports resolve during collection, which
// carries no per-test timeout, so no zombie can form. vi.mock is hoisted above
// these imports, so every name below still resolves to its mock.
import { processBondTurn } from "./bondTurn";
import { drainDeferredTurnWork } from "./deferredTurnWork";
import { processLegacyFederationServiceTurn } from "@/lib/world/succession/legacyServiceTurn";
import { processContinuingFederationServiceTurn } from "@/lib/world/succession/continuingServiceTurn";
import { getDb } from "@/lib/mongodb";
import {
  freezeFundedSovereignBondMaturityQuote,
  getBondCountryId,
  isCorporateBond,
  issueScheduledSovereignBondSeries,
  settleFundedSovereignBondMaturity,
} from "@/lib/bonds/sovereign";
import {
  addBankMaturityClaims,
  settleBankSovereignClaims,
} from "@/lib/banking/bankSovereignClaims";
import { resumeSettlement } from "@/lib/banking/settlementJournal";
import { emitTxBulk } from "@/lib/financialTxLog/emit";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { fireBondDefaultPulse } from "@/lib/corporations/sentimentEvents";
import { createNotifications } from "@/lib/notifications";
import { processSovereignImfFacilityPayments } from "@/lib/sovereignDefault/imfSovereignFacilityTurn";
import { processSovereignRecoveryTurn } from "@/lib/sovereignDefault/recovery/recoveryTurn";
import { processSovereignLegislativeTurn } from "@/lib/sovereignDefault/legislative/legislativeTurn";
import { executeCorporationBondRefinance } from "@/lib/bonds/executeCorporationBondRefinance";
import { executeCorporationBondRestructure } from "@/lib/bonds/executeCorporationBondRestructure";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/world/succession/legacyServiceTurn", () => ({
  processLegacyFederationServiceTurn: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/lib/world/succession/continuingServiceTurn", () => ({
  processContinuingFederationServiceTurn: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/lib/bonds/sovereign", () => ({
  getNationalBudgetId: vi.fn().mockReturnValue("federal"),
  getBondCountryId: vi.fn().mockReturnValue("US"),
  isCorporateBond: vi.fn((b: { isCorporate?: boolean }) => !!b.isCorporate),
  issueScheduledSovereignBondSeries: vi.fn().mockResolvedValue(undefined),
  freezeFundedSovereignBondMaturityQuote: vi.fn().mockResolvedValue({ id: "frozen" }),
  settleFundedSovereignBondMaturity: vi.fn(
    async (_db, input: { nonBankRepaymentLocal: number }) => ({
      status: "applied",
      cashPaidLocal: input.nonBankRepaymentLocal,
      key: "sovereign-maturity:test:10",
      appliedLegs: [],
      appliedProjections: [],
      newlyAppliedProjections: [],
    })
  ),
  settleSovereignBondMaturity: vi.fn(async (_db, _bond, repaymentLocal: number) => ({
    amountLocal: repaymentLocal,
    currencyCode: "USD",
  })),
}));
vi.mock("@/lib/banking/bankSovereignClaims", () => ({
  addBankMaturityClaims: vi.fn().mockResolvedValue([]),
  settleBankSovereignClaims: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/banking/settlementJournal", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/banking/settlementJournal")>()),
  resumeSettlement: vi.fn(async (_db: unknown, key: string) => ({
    status: "applied",
    key,
    appliedLegs: [],
    appliedProjections: [],
    newlyAppliedProjections: [],
  })),
}));
vi.mock("@/lib/constants/bonds", async (importOriginal) => ({
  // The real rule, so these tests exercise the same defaulted-bond skip as prod.
  bondAccruesCoupon: (await importOriginal<typeof import("@/lib/constants/bonds")>())
    .bondAccruesCoupon,
  CORPORATE_CREDIT_MATURITY_HORIZON_TURNS: (
    await importOriginal<typeof import("@/lib/constants/bonds")>()
  ).CORPORATE_CREDIT_MATURITY_HORIZON_TURNS,
  BOND_DEFAULT_CREDIT_PENALTY_TURNS: 100,
  CORP_BOND_DUE_SOON_REMINDER_TURNS: [12, 4],
  calculateBondMarketPrice: vi.fn().mockReturnValue(1.02),
  calculateCreditScore: vi.fn().mockReturnValue({ rating: "BBB", score: 50 }),
  getBondCouponRate: vi.fn().mockReturnValue(5.0),
  // LOCAL value per post-Task-18B convention: output is in bond.currencyCode,
  // not ₳. bondTurn normalizes LOCAL → ₳ before feeding addCharPayment /
  // corpCouponCosts, which then re-multiply by destination FX.
  perTurnCouponPayment: vi.fn().mockReturnValue(10),
}));
vi.mock("@/lib/db/types/bond", () => ({
  // Per-unit face value in bond.currencyCode (LOCAL) post-Task-18B.
  BOND_UNIT_FACE_VALUE: 1000,
}));
vi.mock("@/lib/notifications", () => ({
  createNotifications: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/sovereignDefault/imfSovereignFacilityTurn", () => ({
  processSovereignImfFacilityPayments: vi.fn().mockResolvedValue({ paymentsApplied: 0 }),
}));
vi.mock("@/lib/sovereignDefault/recovery/recoveryTurn", () => ({
  processSovereignRecoveryTurn: vi
    .fn()
    .mockResolvedValue({ countriesEvaluated: 0, countriesExited: [] }),
}));
vi.mock("@/lib/sovereignDefault/legislative/legislativeTurn", () => ({
  processSovereignLegislativeTurn: vi
    .fn()
    .mockResolvedValue({ decisionsEvaluated: 0, ratified: [], rejected: [], advanced: [] }),
}));
vi.mock("@/lib/corporations/sentimentEvents", () => ({
  fireBondDefaultPulse: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTx: vi.fn().mockResolvedValue(undefined),
  emitTxBulk: vi.fn().mockResolvedValue(undefined),
  loadTxThresholds: vi.fn().mockResolvedValue({}),
}));
// Phase-7 auto-resolution seams. Mocked so the ordering test can drive
// refinance-first branching without exercising the full refinance/restructure
// engines (those have their own unit tests).
vi.mock("@/lib/bonds/executeCorporationBondRestructure", () => ({
  executeCorporationBondRestructure: vi.fn(),
}));
vi.mock("@/lib/bonds/executeCorporationBondRefinance", () => ({
  executeCorporationBondRefinance: vi.fn(),
}));
vi.mock("@/lib/corporations/settlementLock", () => ({
  withCorporationSettlementLock: vi.fn(
    async (
      _db: unknown,
      _id: unknown,
      _field: unknown,
      _now: unknown,
      run: (db: unknown) => Promise<unknown>
    ) => run(_db)
  ),
}));

function makeCursor(docs: unknown[]) {
  return {
    toArray: vi.fn().mockResolvedValue(docs),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
}

describe("processBondTurn", () => {
  let db: MockDb;

  /**
   * Shape-based stub for the two same-filter `bonds.find({ matured: false })`
   * reads on the turn path. The turn-open read takes full documents with no
   * projection; the Phase-7 history snapshot chains
   * `.project({ _id: 1, marketPrice: 1 })` (see snapshotBondHistory). Routing
   * on that call shape instead of call order means a repeated or late
   * execution can never shift full docs into the snapshot slot and crash on
   * a holder-less doc (`bond.holders is not iterable`).
   */
  function mockBondFinds(fullDocs: unknown[], snapshotDocs: unknown[]) {
    // Coupon tests used to omit issued face because pricing was fully mocked.
    // The maturity forecast reads that required field, so supply a coherent
    // face from the synthetic holder/pool units when the fixture omits it.
    const completeDocs = fullDocs.map((value) => {
      const bond = value as {
        issuerType?: string;
        isCorporate?: boolean;
        totalIssued?: number;
        publicFloat?: number;
        holders: Array<{ units: number }>;
      };
      if (bond.issuerType === "sovereign" || bond.isCorporate === false) return value;
      return {
        ...bond,
        totalIssued:
          bond.totalIssued ??
          ((bond.publicFloat ?? 0) + bond.holders.reduce((sum, holder) => sum + holder.units, 0)) *
            1000,
      };
    });
    db.collectionMocks["bonds"]!.find.mockImplementation((query: { issuedAtTurn?: number }) => {
      if (query.issuedAtTurn !== undefined) return makeCursor([]);
      const fullCursor = makeCursor(completeDocs);
      const snapshotCursor = makeCursor(snapshotDocs);
      snapshotCursor.project = vi.fn().mockReturnValue(snapshotCursor);
      fullCursor.project = vi.fn().mockReturnValue(snapshotCursor);
      return fullCursor;
    });
  }

  beforeEach(() => {
    vi.stubEnv("AHD_BOND_HISTORY_EVERY_TURNS", "1");
    vi.clearAllMocks();
    // clearAllMocks retains implementations; a preceding all-corporate test
    // must not turn the next sovereign fixture into a corporate issuer.
    vi.mocked(isCorporateBond).mockImplementation(
      (bond) => !!(bond as Bond & { isCorporate?: boolean }).isCorporate
    );
    vi.mocked(getBondCountryId).mockReturnValue("US");
    resetCorpFxRateCacheForTests();
    db = createMockDb();
    for (const name of ["bonds", "corporations", "centralBanks", "bondHistory", "characters"]) {
      db.collection(name);
    }
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const pending: Array<{ _id: string }> = [];
    bankMoneyMovesCollection(db as unknown as Db);
    const moves = db.collectionMocks.bankMoneyMoves!;
    moves.insertMany.mockImplementation(async (rows: typeof pending) => {
      pending.push(...rows);
    });
    moves.find.mockImplementation((filter?: { kind?: string }) =>
      makeCursor(filter?.kind === "deferred-turn-financial-log" ? [...pending] : [])
    );
    moves.deleteMany.mockImplementation(async (filter: { _id?: { $in?: string[] } }) => {
      const ids = new Set(filter._id?.$in ?? []);
      const opening = pending.length;
      for (let i = pending.length - 1; i >= 0; i--) {
        if (ids.has(pending[i]!._id)) pending.splice(i, 1);
      }
      return { deletedCount: opening - pending.length };
    });
  });
  afterEach(async () => {
    await drainDeferredTurnWork();
    vi.unstubAllEnvs();
  });

  it("returns zero counts when no active bonds exist", async () => {
    // bonds.find returns empty by default
    const result = await processBondTurn(10);

    expect(result.bondsProcessed).toBe(0);
    expect(result.couponsPaid).toBe(0);
    expect(result.bondsMatured).toBe(0);
    expect(result.bondsDefaulted).toBe(0);
  });

  it("captures only actual new at-par sovereign cash when requested", async () => {
    db.collectionMocks["bonds"]!.find.mockImplementation((query: { issuedAtTurn?: number }) =>
      makeCursor(query.issuedAtTurn === 10 ? [{ countryId: "US", totalIssued: 25_000 }] : [])
    );

    const result = await processBondTurn(10, { captureSovereignCashProceeds: true });

    expect(result.sovereignCashProceedsByCountry).toEqual({ US: 25_000 });
    expect(result.sovereignDebtFaceIssuedByCountry).toEqual({ US: 25_000 });
    expect(db.collectionMocks["bonds"]!.find).toHaveBeenCalledWith(
      {
        issuerType: "sovereign",
        issuedAtTurn: 10,
        reconcile: { $ne: true },
      },
      { projection: { countryId: 1, totalIssued: 1 } }
    );
  });

  it("captures durable funded issuance receipts including late maturity refunding", async () => {
    db.collection("financialTxLog").find.mockReturnValue(
      makeCursor([
        { countryId: "US", amount: 90, meta: { face: 100 } },
        { countryId: "US", amount: 20, meta: { face: 20 } },
      ])
    );
    const result = await processBondTurn(10, {
      treasuryCashLedgerEnabled: true,
      captureSovereignCashProceeds: true,
    });
    expect(result.sovereignCashProceedsByCountry).toEqual({ US: 110 });
    expect(result.sovereignDebtFaceIssuedByCountry).toEqual({ US: 120 });
    expect(db.collectionMocks.financialTxLog!.find).toHaveBeenCalledWith(
      { turn: 10, type: "gov_bond_issuance", "meta.ledgerOwnedBySettlement": true },
      { projection: { countryId: 1, amount: 1, "meta.face": 1 } }
    );
  });

  it.each([{}, { meta: {} }, { meta: { face: NaN } }])(
    "rejects a funded issuance receipt without valid face: %j",
    async (extra) => {
      db.collection("financialTxLog").find.mockReturnValue(
        makeCursor([{ countryId: "US", amount: 90, ...extra }])
      );
      await expect(
        processBondTurn(10, { treasuryCashLedgerEnabled: true, captureSovereignCashProceeds: true })
      ).rejects.toThrow(/face|cash event/);
    }
  );

  it("captures bank maturity escrow funding with no remaining active bonds and on replay", async () => {
    const funding = {
      projections: [
        {
          applied: true,
          projection: {
            collection: "ledgerEntries",
            insert: {
              txType: "gov_bond_maturity_payment",
              emitSite: "banking/bankSovereignClaims:funding",
              legs: [{ account: "government_cash:CA:CAD", amount: -2000, role: "primary" }],
            },
          },
        },
      ],
    };
    db.collection("bankMoneyMoves").find.mockReturnValue(makeCursor([funding]));
    const config = { treasuryCashLedgerEnabled: true, captureSovereignCashProceeds: true };
    const first = await processBondTurn(10, config);
    const replay = await processBondTurn(10, config);
    expect(first.sovereignMaturityCashPaidByCountry).toEqual({ CA: 2000 });
    expect(replay.sovereignMaturityCashPaidByCountry).toEqual(
      first.sovereignMaturityCashPaidByCountry
    );
    expect(first.sovereignDebtFaceRetiredByCountry).toEqual({});
    db.collection("bankMoneyMoves").find.mockReturnValue(makeCursor([]));
    expect((await processBondTurn(11, config)).sovereignMaturityCashPaidByCountry).toEqual({});
  });

  it("defers maturity while a funded bank treasury reservation is pending", async () => {
    const bond = {
      _id: new ObjectId(),
      issuerType: "sovereign",
      countryId: "US",
      couponRate: 5,
      maturityTurn: 10,
      matured: false,
      defaulted: false,
      holders: [
        {
          bankId: new ObjectId(),
          charteredTurn: 4,
          bankTreasuryTradeId: "pending-funded-buy",
          units: 5,
        },
      ],
      publicFloat: 0,
      corporationId: new ObjectId(),
    };
    mockBondFinds([bond], []);
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.bondsMatured).toBe(0);
    const writes = db.collectionMocks["bonds"]!.bulkWrite.mock.calls.flatMap(
      ([ops]) => ops as Array<{ updateOne?: { update?: { $set?: Record<string, unknown> } } }>
    );
    expect(writes.some((op) => op.updateOne?.update?.$set?.matured === true)).toBe(false);
  });

  it("continues legacy bridge recovery when no active bonds remain", async () => {
    db.collection("gameState");
    db.collectionMocks["gameState"]!.findOne.mockResolvedValue({ preset: "1991-default" });
    await processBondTurn(10);
    expect(processLegacyFederationServiceTurn).toHaveBeenCalledWith(db, 10, expect.any(Date), []);
    expect(processContinuingFederationServiceTurn).toHaveBeenCalledWith(
      db,
      10,
      expect.any(Date),
      []
    );
  });

  it("stops creditor payouts when continuing successor funding fails", async () => {
    db.collection("gameState");
    db.collectionMocks["gameState"]!.findOne.mockResolvedValue({ preset: "1991-default" });
    vi.mocked(processContinuingFederationServiceTurn).mockRejectedValueOnce(
      new Error("continuing funding failed")
    );
    await expect(processBondTurn(10)).rejects.toThrow("continuing funding failed");
    expect(db.collectionMocks["characters"]!.bulkWrite).not.toHaveBeenCalled();
  });

  it("stops creditor payouts when the legacy funding journal fails", async () => {
    db.collection("gameState");
    db.collectionMocks["gameState"]!.findOne.mockResolvedValue({ preset: "1991-default" });
    const bond = {
      _id: new ObjectId(),
      issuerType: "sovereign",
      countryId: "CS",
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      holders: [{ characterId: new ObjectId(), units: 5 }],
      publicFloat: 0,
      corporationId: new ObjectId(),
    };
    mockBondFinds([bond], []);
    vi.mocked(processLegacyFederationServiceTurn).mockRejectedValueOnce(
      new Error("funding failed")
    );
    await expect(processBondTurn(10)).rejects.toThrow("funding failed");
    expect(processLegacyFederationServiceTurn).toHaveBeenCalledWith(db, 10, expect.any(Date), [
      bond,
    ]);
    expect(db.collectionMocks["characters"]!.bulkWrite).not.toHaveBeenCalled();
  });

  it("processes coupon payments to character holders", async () => {
    const charId = new ObjectId();
    const bond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      holders: [{ characterId: charId, units: 5 }],
      publicFloat: 0,
      corporationId: new ObjectId(), // all bonds have corporationId in schema
    };

    // First bonds.find returns the active bond
    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1.02 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.bondsProcessed).toBe(1);
    expect(result.couponsPaid).toBeGreaterThan(0);
    // Character should receive payment via bulkWrite
    expect(db.collectionMocks["characters"]!.bulkWrite).toHaveBeenCalled();
  });

  it("debits a state-owned issuer for its coupons instead of paying them from nothing", async () => {
    const issuerCorpId = new ObjectId();
    const bond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [{ characterId: new ObjectId(), units: 5 }],
      publicFloat: 0,
      corporationId: issuerCorpId,
      currencyCode: "USD" as const,
    };
    vi.mocked(isCorporateBond).mockReturnValue(true);
    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1 }]);
    db.collectionMocks["corporations"]!.find.mockReturnValue(
      makeCursor([
        {
          _id: issuerCorpId,
          liquidCapital: 1_000_000,
          liquidCurrencyCode: "USD",
          countryId: "US",
          countryOwnerId: "US",
          name: "State Oil",
        },
      ])
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    await processBondTurn(10);

    const ops = db.collectionMocks["corporations"]!.bulkWrite.mock.calls.flatMap(
      (call) =>
        call[0] as { updateOne: { filter: { _id: ObjectId }; update: Record<string, any> } }[]
    );
    const issuerOp = ops.find((op) => op.updateOne.filter._id.equals(issuerCorpId));
    expect(issuerOp?.updateOne.update.$inc.liquidCapital).toBeLessThan(0);
  });

  it("pays the coupon on pool-held units into the currency's bond market pool", async () => {
    const charId = new ObjectId();
    const bond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      holders: [{ characterId: charId, units: 5 }],
      publicFloat: 20,
      corporationId: new ObjectId(),
      currencyCode: "USD" as const,
    };

    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1.02 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("bondMarketPools");

    await processBondTurn(10);

    // perTurnCouponPayment is mocked to 10 per unit: 20 pool units -> 200.
    expect(db.collectionMocks["bondMarketPools"]!.updateOne).toHaveBeenCalledWith(
      { _id: "USD" },
      expect.objectContaining({
        $inc: expect.objectContaining({ cashLocal: 200, "lifetime.couponsIn": 200 }),
      }),
      expect.objectContaining({ upsert: true })
    );
  });

  it("redeems pool-held units at face into the pool when a bond matures", async () => {
    const bond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 10,
      matured: false,
      defaulted: false,
      holders: [],
      publicFloat: 3,
      corporationId: new ObjectId(),
      currencyCode: "USD" as const,
    };

    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("bondMarketPools");

    const result = await processBondTurn(10);

    expect(result.bondsMatured).toBe(1);
    expect(db.collectionMocks["bondMarketPools"]!.updateOne).toHaveBeenCalledWith(
      { _id: "USD" },
      expect.objectContaining({
        $inc: expect.objectContaining({ cashLocal: 3000, "lifetime.maturitiesIn": 3000 }),
      }),
      expect.objectContaining({ upsert: true })
    );
  });

  it("does not eagerly retire or pay a funded sovereign maturity outside its receipt", async () => {
    const bond = {
      _id: new ObjectId(),
      issuerType: "sovereign",
      countryId: "US",
      couponRate: 0,
      maturityTurn: 10,
      matured: false,
      defaulted: false,
      holders: [],
      publicFloat: 3,
      totalIssued: 3_000,
      corporationId: new ObjectId(),
      currencyCode: "USD" as const,
    };
    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("bondMarketPools");
    db.collection("federalBudget");
    db.collection("bankMoneyMoves");
    db.collection("exchangeRates");
    db.collectionMocks["exchangeRates"]!.find.mockReturnValue(
      makeCursor([{ currencyCode: "USD", rate: 1 }])
    );

    const result = await processBondTurn(10, {
      treasuryCashLedgerEnabled: true,
      captureSovereignCashProceeds: true,
    });

    expect(result.bondsMatured).toBe(1);
    expect(result.sovereignDebtFaceRetiredByCountry).toEqual({ US: 3_000 });
    expect(result.sovereignMaturityCashPaidByCountry).toEqual({ US: 3_000 });
    expect(settleFundedSovereignBondMaturity).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ bond, dueTurn: 10, nonBankRepaymentLocal: 3_000 })
    );
    const writes = db.collectionMocks["bonds"]!.bulkWrite.mock.calls.flatMap(
      ([ops]) => ops as Array<{ updateOne?: { update?: { $set?: Record<string, unknown> } } }>
    );
    expect(writes.some((op) => op.updateOne?.update?.$set?.matured === true)).toBe(false);
  });

  it("freezes sovereign holders before bank claims and resumes the exact partial receipt", async () => {
    const bond = {
      _id: new ObjectId(),
      issuerType: "sovereign",
      countryId: "US",
      couponRate: 0,
      maturityTurn: 10,
      matured: false,
      defaulted: false,
      corporationId: new ObjectId(),
      holders: [{ bankId: new ObjectId(), charteredTurn: 4, units: 1 }],
      publicFloat: 1,
      currencyCode: "USD" as const,
    };
    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("bondMarketPools");
    db.collection("federalBudget");
    db.collection("bankMoneyMoves");
    db.collection("exchangeRates");
    db.collectionMocks["exchangeRates"]!.find.mockReturnValue(
      makeCursor([{ currencyCode: "USD", rate: 1 }])
    );
    vi.mocked(settleFundedSovereignBondMaturity).mockImplementationOnce(async (_db, input) => ({
      status: "partial",
      cashPaidLocal: input.nonBankRepaymentLocal,
      key: "sovereign-maturity:exact-receipt:payout",
      appliedLegs: [],
      appliedProjections: [],
      newlyAppliedProjections: [],
    }));
    const bankClaimId = `bank-sovereign-maturity:${bond._id.toHexString()}:bank:4`;
    db.collectionMocks["federalBudget"]!.findOne.mockResolvedValueOnce({
      _id: "federal",
      countryId: "US",
      bankSovereignClaims: [{ id: bankClaimId, kind: "maturity", bondId: bond._id.toHexString() }],
    });
    vi.mocked(settleBankSovereignClaims).mockResolvedValueOnce({
      paidClaimIds: [bankClaimId],
    });

    await processBondTurn(10, { treasuryCashLedgerEnabled: true });

    expect(
      vi.mocked(freezeFundedSovereignBondMaturityQuote).mock.invocationCallOrder[0]
    ).toBeLessThan(vi.mocked(addBankMaturityClaims).mock.invocationCallOrder[0]!);
    expect(vi.mocked(addBankMaturityClaims).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(settleBankSovereignClaims).mock.invocationCallOrder[0]!
    );
    expect(resumeSettlement).toHaveBeenCalledWith(db, "sovereign-maturity:exact-receipt:payout");
  });

  it("skips an overdue funded maturity its Treasury cannot fund, then settles it when cash arrives", async () => {
    const bond = {
      _id: new ObjectId(),
      issuerType: "sovereign",
      countryId: "US",
      couponRate: 0,
      maturityTurn: 48,
      matured: false,
      defaulted: false,
      holders: [],
      publicFloat: 1,
      corporationId: new ObjectId(),
      currencyCode: "USD" as const,
      sovereignMaturityClaim: {
        id: "sovereign-maturity:frozen-claim:48",
        dueTurn: 48,
        currencyCode: "USD",
        treasuryLocalPerAnchor: 1,
        amountLocal: 1_000,
        escrowLocal: 0,
        sourceHolders: [],
        sourcePublicFloat: 1,
        holderLegs: [],
      },
    };
    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("bondMarketPools");
    db.collection("federalBudget");
    db.collection("bankMoneyMoves");
    db.collection("exchangeRates");
    db.collectionMocks["exchangeRates"]!.find.mockReturnValue(
      makeCursor([{ currencyCode: "USD", rate: 1 }])
    );
    db.collectionMocks["federalBudget"]!.find.mockReturnValue(
      makeCursor([
        { _id: "federal", countryId: "US", treasuryCashLocal: 0, bankSovereignClaims: [] },
      ])
    );

    const short = await processBondTurn(60, { treasuryCashLedgerEnabled: true });

    expect(short.bondsMatured).toBe(0);
    expect(settleFundedSovereignBondMaturity).not.toHaveBeenCalled();
    expect(addBankMaturityClaims).not.toHaveBeenCalled();
    const shortWrites = db.collectionMocks["bonds"]!.bulkWrite.mock.calls.flatMap(
      ([ops]) => ops as Array<{ updateOne?: { update?: { $set?: Record<string, unknown> } } }>
    );
    expect(shortWrites.some((op) => op.updateOne?.update?.$set?.matured === true)).toBe(false);

    // The same due-turn claim settles once the Treasury can fund it.
    bond.sovereignMaturityClaim.escrowLocal = 500;
    db.collectionMocks["federalBudget"]!.find.mockReturnValue(
      makeCursor([
        { _id: "federal", countryId: "US", treasuryCashLocal: 500, bankSovereignClaims: [] },
      ])
    );
    const paid = await processBondTurn(61, { treasuryCashLedgerEnabled: true });

    expect(paid.bondsMatured).toBe(1);
    expect(settleFundedSovereignBondMaturity).toHaveBeenCalledTimes(1);
    expect(settleFundedSovereignBondMaturity).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ bond, dueTurn: 48, nonBankRepaymentLocal: 1_000 })
    );
  });

  it.each([
    "sovereign-maturity:frozen-partial:48:fund:59",
    "sovereign-refunding:sovereign-maturity:frozen-partial:48:holders:59",
  ])("keeps an overdue maturity with unfinished receipt %s eligible", async (receiptKey) => {
    const bond = {
      _id: new ObjectId(),
      issuerType: "sovereign",
      countryId: "US",
      couponRate: 0,
      maturityTurn: 48,
      matured: false,
      defaulted: false,
      holders: [],
      publicFloat: 1,
      corporationId: new ObjectId(),
      currencyCode: "USD" as const,
      sovereignMaturityClaim: {
        id: "sovereign-maturity:frozen-partial:48",
        dueTurn: 48,
        currencyCode: "USD",
        treasuryLocalPerAnchor: 1,
        amountLocal: 1_000,
        escrowLocal: 0,
        sourceHolders: [],
        sourcePublicFloat: 1,
        holderLegs: [],
      },
    };
    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("bondMarketPools");
    db.collection("federalBudget");
    db.collection("bankMoneyMoves");
    db.collection("exchangeRates");
    db.collectionMocks["exchangeRates"]!.find.mockReturnValue(
      makeCursor([{ currencyCode: "USD", rate: 1 }])
    );
    db.collectionMocks["federalBudget"]!.find.mockReturnValue(
      makeCursor([
        { _id: "federal", countryId: "US", treasuryCashLocal: 0, bankSovereignClaims: [] },
      ])
    );

    db.collectionMocks["bankMoneyMoves"]!.find.mockReturnValue(makeCursor([{ _id: receiptKey }]));

    await processBondTurn(60, { treasuryCashLedgerEnabled: true });

    expect(settleFundedSovereignBondMaturity).toHaveBeenCalledTimes(1);
    expect(settleFundedSovereignBondMaturity).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ bond, dueTurn: 48 })
    );
  });

  it("still attempts an overdue claim that can roll its pool float over", async () => {
    const bond = {
      _id: new ObjectId(),
      issuerType: "sovereign",
      countryId: "US",
      couponRate: 0,
      maturityTurn: 48,
      matured: false,
      defaulted: false,
      holders: [],
      publicFloat: 1,
      corporationId: new ObjectId(),
      currencyCode: "USD" as const,
      sovereignMaturityClaim: {
        id: "sovereign-maturity:frozen-float:48",
        dueTurn: 48,
        currencyCode: "USD",
        treasuryLocalPerAnchor: 1,
        amountLocal: 1_000,
        escrowLocal: 0,
        sourceHolders: [],
        sourcePublicFloat: 1,
        holderLegs: [
          {
            collection: "bondMarketPools",
            filter: { _id: "USD" },
            path: "cashLocal",
            amount: 1_000,
            currencyCode: "USD",
            localPerAnchor: 1,
            note: "Redeem public sovereign bond float to its funded pool",
          },
        ],
      },
    };
    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    for (const name of ["bondMarketPools", "federalBudget", "bankMoneyMoves", "exchangeRates"])
      db.collection(name);
    db.collectionMocks["exchangeRates"]!.find.mockReturnValue(
      makeCursor([{ currencyCode: "USD", rate: 1 }])
    );
    db.collectionMocks["federalBudget"]!.find.mockReturnValue(
      makeCursor([
        { _id: "federal", countryId: "US", treasuryCashLocal: 0, bankSovereignClaims: [] },
      ])
    );

    await processBondTurn(60, { treasuryCashLedgerEnabled: true });

    // Unfunded pool float is rolled into a par replacement rather than left
    // unpaid, so the phase must not skip this claim on the cash gate alone.
    expect(settleFundedSovereignBondMaturity).toHaveBeenCalledTimes(1);
  });

  it("processes coupon payments to NPP holders (v3)", async () => {
    const nppId = new ObjectId();
    const bond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      holders: [{ nppId, units: 5 }],
      publicFloat: 0,
      corporationId: new ObjectId(),
    };

    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1.02 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.couponsPaid).toBeGreaterThan(0);
    // V3 account wall: coupon income is an INVESTMENT return, credited to the
    // NPP's personal forex account (nppInvestmentCashAnchor, ₳): never to
    // campaign `funds` (see the nppPaymentsAnchor bulkWrite in bondTurn).
    expect(db.collectionMocks["npps"]!.bulkWrite).toHaveBeenCalled();
    const nppOps = db.collectionMocks["npps"]!.bulkWrite.mock.calls[0][0];
    expect(nppOps[0].updateOne.update.$inc.nppInvestmentCashAnchor).toBeGreaterThan(0);
    expect(nppOps[0].updateOne.update.$inc.funds).toBeUndefined();
  });

  it("credits bond coupon income to index fund holders", async () => {
    const fundId = new ObjectId();
    const bond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      holders: [{ fundId, units: 5 }],
      publicFloat: 0,
      corporationId: new ObjectId(),
      issuerName: "Sovereign Test",
      currencyCode: "USD" as const,
    };

    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1.02 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.bondsProcessed).toBe(1);
    expect(result.couponsPaid).toBe(1);
    expect(db.collectionMocks["indexFunds"]!.bulkWrite).toHaveBeenCalled();
    const fundUpdate = vi
      .mocked(db.collectionMocks["indexFunds"]!.bulkWrite)
      .mock.calls.flatMap(
        (call) =>
          call[0] as Array<{
            updateOne?: { filter: { _id: ObjectId }; update: unknown };
          }>
      )
      .find((op) => {
        return op.updateOne?.filter._id.toString() === fundId.toString();
      })?.updateOne;
    expect(fundUpdate).toBeDefined();
    const update = fundUpdate!.update as { $inc: { cashAnchor: number } };
    // perTurnCouponPayment mocked to 10; USD fx defaults to 1.0; 5 units => 50
    expect(update.$inc.cashAnchor).toBe(50);
  });

  it("matches aggregate fund cash rounding across fractional coupons and maturity", async () => {
    const fundId = new ObjectId();
    const bonds = [0, 1, 2].map((i) => ({
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: i === 2 ? 10 : 100,
      matured: false,
      defaulted: false,
      holders: [{ fundId, units: 1 }],
      publicFloat: 0,
      corporationId: new ObjectId(),
      issuerName: "Synthetic",
      currencyCode: "GBP" as const,
    }));
    mockBondFinds(bonds, []);
    db.collection("indexFunds");
    db.collectionMocks["indexFunds"]!.find.mockReturnValue(
      makeCursor([{ _id: fundId, anchorCurrencyCode: "USD", name: "Synthetic Fund" }])
    );
    db.collection("exchangeRates");
    db.collectionMocks["exchangeRates"]!.find.mockReturnValue(
      makeCursor([{ currencyCode: "GBP", rate: 3 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue(makeCursor([]));
    await processBondTurn(10);
    const writes = db.collectionMocks["indexFunds"]!.bulkWrite.mock.calls.flatMap(([ops]) => ops);
    const cashCredit = writes.reduce(
      (sum, op) => sum + (op.updateOne?.update.$inc?.cashAnchor ?? 0),
      0
    );
    await drainDeferredTurnWork();
    const entries = vi
      .mocked(emitTxBulk)
      .mock.calls.flatMap(([, rows]) => rows)
      .filter((row) => row.subjectType === "fund");
    expect(entries).toHaveLength(4);
    expect(cashCredit).toBe(343.33);
    expect(entries.reduce((sum, row) => sum + (row.anchorAmount ?? 0), 0)).toBeCloseTo(
      cashCredit,
      10
    );
    expect(entries.every((row) => row.meta?.roundingMethod === "cumulative_fund_credit")).toBe(
      true
    );
  });

  it("emits a bond_coupon tx for each character holder receiving a coupon", async () => {
    // Pre-fix Phase 1: bondTurn paid character coupons via charPayments map but
    // never pushed a `bond_coupon` row to txBondEntries. Multi-billion-dollar
    // coupon distributions to wealth-list players were therefore invisible in
    // the financial ledger. This regression test pins the new emission.
    const charId = new ObjectId();
    const issuerCorpId = new ObjectId();
    const bondId = new ObjectId();
    const bond = {
      _id: bondId,
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      holders: [{ characterId: charId, units: 5 }],
      publicFloat: 0,
      corporationId: issuerCorpId,
      issuerName: "Test Issuer",
      currencyCode: "USD" as const,
    };

    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1.02 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collectionMocks["characters"]!.find.mockReturnValue(
      makeCursor([{ _id: charId, name: "Test Holder" }])
    );

    await processBondTurn(10);

    expect(vi.mocked(emitTxBulk)).toHaveBeenCalled();
    await drainDeferredTurnWork();
    const allEntries = vi.mocked(emitTxBulk).mock.calls.flatMap((c) => c[1] as unknown[]);
    const couponEntry = allEntries.find(
      (e: unknown) => (e as { type?: string }).type === "bond_coupon"
    ) as
      | {
          type: string;
          subjectType: string;
          subjectId: ObjectId;
          subjectName: string;
          amount: number;
          currencyCode: string;
          counterpartyType?: string;
          meta?: { bondId?: string; units?: number };
        }
      | undefined;
    expect(couponEntry).toBeDefined();
    expect(couponEntry!.subjectType).toBe("character");
    expect(couponEntry!.subjectId.toString()).toBe(charId.toString());
    expect(couponEntry!.subjectName).toBe("Test Holder");
    expect(couponEntry!.amount).toBeGreaterThan(0);
    expect(couponEntry!.currencyCode).toBe("USD");
    expect(couponEntry!.meta?.bondId).toBe(bondId.toString());
    expect(couponEntry!.meta?.units).toBe(5);
  });

  it("waits for taxable character coupon ledger writes before returning", async () => {
    const charId = new ObjectId();
    const bond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      holders: [{ characterId: charId, units: 2 }],
      publicFloat: 0,
      corporationId: new ObjectId(),
      issuerName: "Await Test Issuer",
      currencyCode: "USD" as const,
    };

    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1.02 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collectionMocks["characters"]!.find.mockReturnValue(
      makeCursor([{ _id: charId, name: "Await Holder" }])
    );

    let releaseEmit: (() => void) | undefined;
    const emitDeferred = new Promise<void>((resolve) => {
      releaseEmit = resolve;
    });
    vi.mocked(emitTxBulk).mockReturnValueOnce(emitDeferred);

    let resolved = false;
    const pending = processBondTurn(10).then(() => {
      resolved = true;
    });

    await Promise.resolve();
    expect(resolved).toBe(false);

    releaseEmit?.();
    await pending;
    expect(resolved).toBe(true);
  });

  it("marks matured bonds and settles them", async () => {
    const bond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 10, // Matures this turn
      matured: false,
      defaulted: false,
      countryId: "US",
      corporationId: new ObjectId(),
      holders: [],
      publicFloat: 0,
    };

    mockBondFinds([bond], []);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(makeCursor([]));
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.bondsMatured).toBe(1);
    // Bond ops should include matured=true in bulkWrite
    expect(db.collectionMocks["bonds"]!.bulkWrite).toHaveBeenCalled();
    const ops = db.collectionMocks["bonds"]!.bulkWrite.mock.calls[0][0];
    const maturedOp = ops.find(
      (op: { updateOne: { update: { $set: { matured?: boolean } } } }) =>
        op.updateOne.update.$set.matured === true
    );
    expect(maturedOp).toBeDefined();
  });

  it("fires one bond-default pulse per newly defaulted issuer, not per bond", async () => {
    const issuerCorpId = new ObjectId();
    const firstBond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [],
      publicFloat: 0,
      corporationId: issuerCorpId,
    };
    const secondBond = {
      ...firstBond,
      _id: new ObjectId(),
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds(
      [firstBond, secondBond],
      [
        { _id: firstBond._id, marketPrice: 0.1 },
        { _id: secondBond._id, marketPrice: 0.1 },
      ]
    );
    db.collectionMocks["corporations"]!.find.mockReturnValue(
      makeCursor([
        {
          _id: issuerCorpId,
          liquidCapital: -100,
          countryId: "US",
          name: "Defaulting Corp",
        },
      ])
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(makeCursor([]));
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    await processBondTurn(10);

    expect(vi.mocked(fireBondDefaultPulse)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fireBondDefaultPulse)).toHaveBeenCalledWith(
      expect.anything(),
      issuerCorpId.toString()
    );
  });

  describe("ticket #1198: corporation actions paused", () => {
    // The pause skips `corporationTurn` (sector revenue, operating income,
    // dividends) but not bond servicing, so a paused corp keeps paying coupons
    // with its income switched off. Declaring it insolvent for the resulting
    // cash hole blames the corp for the admin's pause: corporation #624 was
    // defaulted twice that way at turns 416 and 418. Settlement still runs;
    // only the decision to liquidate waits for corporations to be live again.
    function arrangeCashNegativeIssuer(paused: boolean) {
      const issuerCorpId = new ObjectId();
      const bond = {
        _id: new ObjectId(),
        couponRate: 5,
        maturityTurn: 100,
        matured: false,
        defaulted: false,
        isCorporate: true,
        holders: [],
        publicFloat: 0,
        corporationId: issuerCorpId,
      };
      mockBondFinds([bond], [{ _id: bond._id, marketPrice: 0.1 }]);
      db.collectionMocks["corporations"]!.find.mockReturnValue(
        makeCursor([
          { _id: issuerCorpId, liquidCapital: -100, countryId: "US", name: "Paused Corp" },
        ])
      );
      db.collectionMocks["centralBanks"]!.find.mockReturnValue(makeCursor([]));
      db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([]),
      });
      db.collection("gameState");
      db.collectionMocks["gameState"]!.findOne.mockResolvedValue({
        _id: "current",
        currentTurn: 10,
        corporationActionsPaused: paused,
      });
      return issuerCorpId;
    }

    it("does NOT default a cash-negative issuer while paused", async () => {
      arrangeCashNegativeIssuer(true);
      const result = await processBondTurn(10);

      expect(result.bondsDefaulted).toBe(0);
      expect(vi.mocked(fireBondDefaultPulse)).not.toHaveBeenCalled();
    });

    it("does NOT stamp a credit penalty while paused", async () => {
      arrangeCashNegativeIssuer(true);
      await processBondTurn(10);

      // The only corporations.updateMany is the expiry sweep at the top of the
      // turn; no penalty is written while paused.
      const penaltyWrites = db.collectionMocks["corporations"]!.bulkWrite.mock.calls.filter(
        (call) => JSON.stringify(call[0] ?? "").includes("bondDefaultCreditPenaltyUntilTurn")
      );
      expect(penaltyWrites).toHaveLength(0);
    });

    it("still settles the turn's bond obligations while paused", async () => {
      arrangeCashNegativeIssuer(true);
      const result = await processBondTurn(10);

      // Settlement is contractual and must not be skipped: sovereign holders
      // would lose income for an unrelated corporation pause.
      expect(result.bondsProcessed).toBeGreaterThan(0);
    });

    it("DOES default the same issuer once corporations are live again", async () => {
      arrangeCashNegativeIssuer(false);
      const result = await processBondTurn(10);

      expect(result.bondsDefaulted).toBe(1);
      expect(vi.mocked(fireBondDefaultPulse)).toHaveBeenCalledTimes(1);
    });

    it("does NOT auto-resolve lingering defaults while paused", async () => {
      // Phase 7 can sell a corp's sectors. It justifies that by saying the CEO
      // had a turn to act, but all four cure routes are pause-gated, so during
      // a pause they were locked out of the very window being held against them.
      arrangeCashNegativeIssuer(true);
      const result = await processBondTurn(10);

      expect(result.bondsAutoRestructured).toBe(0);
      expect(result.bondsAutoRefinanced).toBe(0);
      expect(db.collectionMocks["bonds"]!.distinct).not.toHaveBeenCalled();
    });

    it("treats a missing gameState as not paused, so detection is never silently disabled", async () => {
      arrangeCashNegativeIssuer(false);
      db.collectionMocks["gameState"]!.findOne.mockResolvedValue(null);
      const result = await processBondTurn(10);

      expect(result.bondsDefaulted).toBe(1);
    });
  });

  it("clears expired bond default credit penalties", async () => {
    // bonds.find returns empty (no active bonds)
    await processBondTurn(10);

    // Should clear expired penalties
    expect(db.collectionMocks["corporations"]!.updateMany).toHaveBeenCalledWith(
      { bondDefaultCreditPenaltyUntilTurn: { $lte: 10 } },
      expect.objectContaining({ $unset: { bondDefaultCreditPenaltyUntilTurn: "" } })
    );
  });

  it("issues scheduled sovereign bonds", async () => {
    await processBondTurn(10);

    expect(issueScheduledSovereignBondSeries).toHaveBeenCalledWith(
      expect.anything(),
      10,
      expect.any(Date),
      expect.objectContaining({})
    );
  });

  it("invokes processSovereignImfFacilityPayments each turn", async () => {
    vi.mocked(processSovereignImfFacilityPayments).mockClear();
    await processBondTurn(100);
    expect(processSovereignImfFacilityPayments).toHaveBeenCalledTimes(1);
    expect(vi.mocked(processSovereignImfFacilityPayments).mock.calls[0][1]).toBe(100);
  });

  it("invokes processSovereignRecoveryTurn each turn", async () => {
    vi.mocked(processSovereignRecoveryTurn).mockClear();
    await processBondTurn(100);
    expect(processSovereignRecoveryTurn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(processSovereignRecoveryTurn).mock.calls[0][1]).toBe(100);
  });

  it("invokes processSovereignLegislativeTurn each turn", async () => {
    vi.mocked(processSovereignLegislativeTurn).mockClear();
    await processBondTurn(100);
    expect(processSovereignLegislativeTurn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(processSovereignLegislativeTurn).mock.calls[0][2]).toBe(100);
  });

  it("pays coupon income to corporate holders (not just characters)", async () => {
    const holderCorpId = new ObjectId(); // corporation that holds the bond
    const issuerCorpId = new ObjectId(); // corporation that issued the bond
    const bond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      // isCorporateBond returns true based on isCorporate flag mock: !!b.isCorporate
      isCorporate: false,
      // Holder is a corporation, not a character
      holders: [{ corporationId: holderCorpId, units: 3 }],
      publicFloat: 0,
      corporationId: issuerCorpId,
    };

    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1.01 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.couponsPaid).toBeGreaterThan(0);
    // Corp holding the bond should receive liquidCapital increment
    const corpBulkWrite = db.collectionMocks["corporations"]!.bulkWrite;
    expect(corpBulkWrite).toHaveBeenCalled();
    const allOps = corpBulkWrite.mock.calls.flatMap((call: unknown[]) => call[0] as unknown[]);
    const holderPayOp = allOps.find(
      (op: any) =>
        op.updateOne?.filter?._id?.toString() === holderCorpId.toString() &&
        op.updateOne?.update?.$inc?.liquidCapital > 0
    );
    expect(holderPayOp).toBeDefined();
  });

  it("anchor-normalizes LOCAL coupon before bond-country FX payout (forex)", async () => {
    // Post-Task-18B JP sovereign bond: perTurnCouponPayment mock = 10 (LOCAL JPY per unit).
    // bondTurn normalizes 10 JPY → 0.1 ₳ via JPY rate 100, then addCharPayment applies the
    // same rate again to land ¥40 in currencyBalances.personal.JPY: i.e. the bond's native
    // LOCAL coupon, NOT the pre-fix ¥4000 (which double-applied FX and over-paid by 100×).
    const charId = new ObjectId();
    const bond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: false,
      countryId: "JP",
      holders: [{ characterId: charId, units: 4 }],
      publicFloat: 0,
      corporationId: new ObjectId(),
    };

    vi.mocked(getBondCountryId).mockReturnValue("JP");

    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1.01 }]);

    db.collection("exchangeRates");
    db.collectionMocks["exchangeRates"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ currencyCode: "JPY", rate: 100 }]),
    });

    // Enable forex so credit routes to currencyBalances.personal.JPY (the broken path).
    db.collection("gameState");
    db.collectionMocks["gameState"]!.findOne.mockResolvedValue({
      _id: "current",
      forexEnabled: true,
    });

    db.collectionMocks["characters"]!.find.mockReturnValue(
      makeCursor([{ _id: charId, countryId: "JP" }])
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    await processBondTurn(10);

    const charBulkWrite = db.collectionMocks["characters"]!.bulkWrite;
    expect(charBulkWrite).toHaveBeenCalled();
    const allOps = charBulkWrite.mock.calls.flatMap(
      (call: unknown[]) => call[0] as unknown[]
    ) as Array<{
      updateOne?: {
        filter?: { _id?: ObjectId };
        update?: { $inc?: Record<string, number> };
      };
    }>;
    const jpyOp = allOps.find(
      (op) =>
        op.updateOne?.filter?._id?.toString() === charId.toString() &&
        typeof op.updateOne?.update?.$inc?.["currencyBalances.personal.JPY"] === "number"
    );
    expect(jpyOp).toBeDefined();
    const jpyAmt = jpyOp!.updateOne!.update!.$inc!["currencyBalances.personal.JPY"];
    // LOCAL JPY at source = 10 × 4 = 40. After LOCAL → ₳ (÷100) and ₳ → JPY (×100)
    // in addCharPayment, the holder lands at exactly ¥40: the bond's face LOCAL
    // coupon. Pre-A13 (broken) this path produced ¥4000 via double FX.
    expect(jpyAmt).toBe(40);
  });

  it("converts corporate holder coupon from anchor units to home currency (forex)", async () => {
    const holderCorpId = new ObjectId();
    const issuerCorpId = new ObjectId();
    const bond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: false,
      holders: [{ corporationId: holderCorpId, units: 3 }],
      publicFloat: 0,
      corporationId: issuerCorpId,
    };

    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1.01 }]);

    db.collection("exchangeRates");
    db.collectionMocks["exchangeRates"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ currencyCode: "JPY", rate: 106 }]),
    });

    db.collectionMocks["corporations"]!.find.mockReturnValue(
      makeCursor([
        {
          _id: holderCorpId,
          countryId: "JP",
          liquidCurrencyCode: "JPY",
          liquidCapital: 1_000_000,
        },
      ])
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    await processBondTurn(10);

    // Bond has no currencyCode/countryId (pre-migration convention) so it
    // resolves to USD; the JPY holder corp is cross-currency, so the 1% FX
    // spread is skimmed before crediting. perTurnCouponPayment mock = 10; 3 units
    // => 30 ₳; net after 0.4% spread = 29.88 ₳; anchorToCorpCapital(29.88, JPY, 106)
    // => 3167.28 JPY credited.
    const corpBulkWrite = db.collectionMocks["corporations"]!.bulkWrite;
    const allOps = corpBulkWrite.mock.calls.flatMap(
      (call: unknown[]) => call[0] as unknown[]
    ) as Array<{
      updateOne?: { filter?: { _id?: ObjectId }; update?: { $inc?: { liquidCapital?: number } } };
    }>;
    const holderPayOp = allOps.find(
      (op) =>
        op.updateOne?.filter?._id?.toString() === holderCorpId.toString() &&
        op.updateOne?.update?.$inc?.liquidCapital != null
    );
    expect(holderPayOp?.updateOne?.update?.$inc?.liquidCapital).toBeCloseTo(3167.28, 2);
  });

  it.each([true, false])(
    "settles member coupons only with a valid common anchor (available=%s)",
    async (anchorAvailable) => {
      const holderCorpId = new ObjectId();
      const issuerCorpId = new ObjectId();
      const bond = {
        _id: new ObjectId(),
        couponRate: 5,
        currencyCode: "EUR",
        maturityTurn: 100,
        matured: false,
        defaulted: false,
        isCorporate: false,
        holders: [{ corporationId: holderCorpId, units: 3 }],
        publicFloat: 0,
        corporationId: issuerCorpId,
      };

      vi.mocked(getBondCountryId).mockReturnValue("DE");
      db.collection("gameState");
      db.collectionMocks["gameState"]!.findOne.mockResolvedValue({
        _id: "current",
        forexEnabled: true,
        euroMonetaryUnion: {
          authorityId: "ECB",
          anchorCountryId: "DE",
          anchorCurrency: "EUR",
          anchorUnitsPerEuro: 1,
          establishedTurn: 1,
          revision: 1,
          members: {
            DE: {
              countryId: "DE",
              ledgerCurrency: "EUR",
              ledgerUnitsPerAnchorUnit: 1,
              joinedTurn: 1,
              source: "enacted-law",
            },
            IE: {
              countryId: "IE",
              ledgerCurrency: "IEP",
              ledgerUnitsPerAnchorUnit: 0.75,
              joinedTurn: 1,
              source: "enacted-law",
            },
          },
        },
      });
      mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1.01 }]);

      db.collection("exchangeRates");
      db.collectionMocks["exchangeRates"]!.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          { currencyCode: "EUR", rate: anchorAvailable ? 2 : 0 },
          { currencyCode: "IEP", rate: 99 },
        ]),
      });

      db.collectionMocks["corporations"]!.find.mockReturnValue(
        makeCursor([
          {
            _id: holderCorpId,
            countryId: "IE",
            liquidCurrencyCode: "IEP",
            liquidCapital: 1_000_000,
          },
        ])
      );
      db.collectionMocks["centralBanks"]!.find.mockReturnValue(
        makeCursor([{ countryId: "US", primeRate: 2.75 }])
      );
      db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([]),
      });

      if (!anchorAvailable) {
        await expect(processBondTurn(10)).rejects.toThrow("common monetary anchor quote");
        expect(db.collectionMocks["corporations"]!.bulkWrite).not.toHaveBeenCalled();
        return;
      }
      await processBondTurn(10);

      // Thirty EUR coupon units become 22.5 legacy IEP units, with no internal spread.
      const corpBulkWrite = db.collectionMocks["corporations"]!.bulkWrite;
      const allOps = corpBulkWrite.mock.calls.flatMap(
        (call: unknown[]) => call[0] as unknown[]
      ) as Array<{
        updateOne?: { filter?: { _id?: ObjectId }; update?: { $inc?: { liquidCapital?: number } } };
      }>;
      const holderPayOp = allOps.find(
        (op) =>
          op.updateOne?.filter?._id?.toString() === holderCorpId.toString() &&
          op.updateOne?.update?.$inc?.liquidCapital === 22.5
      );
      expect(holderPayOp).toBeDefined();
    }
  );

  it("charges corporate issuer for public float coupon costs", async () => {
    // Public float units incur coupon cost for the issuing corporation
    const issuerCorpId = new ObjectId();
    const bond = {
      _id: new ObjectId(),
      couponRate: 8,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [], // No named holders
      publicFloat: 10, // 10 units in the public float
      corporationId: issuerCorpId,
    };

    // isCorporateBond mock uses !!b.isCorporate
    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 1.0 }]);
    db.collectionMocks["corporations"]!.find.mockReturnValue(
      makeCursor([{ _id: issuerCorpId, liquidCapital: 500_000, countryId: "US" }])
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    await processBondTurn(10);

    // The issuing corporation should have liquidCapital decremented for public float coupons
    const corpBulkWrite = db.collectionMocks["corporations"]!.bulkWrite;
    expect(corpBulkWrite).toHaveBeenCalled();
    const allOps = corpBulkWrite.mock.calls.flatMap((call: unknown[]) => call[0] as unknown[]);
    const costDeductOp = allOps.find(
      (op: any) =>
        op.updateOne?.filter?._id?.toString() === issuerCorpId.toString() &&
        op.updateOne?.update?.$inc?.liquidCapital < 0
    );
    expect(costDeductOp).toBeDefined();
  });

  it("marks corporate bond as defaulted when issuer goes negative after coupon deductions", async () => {
    const issuerCorpId = new ObjectId();
    const bondId = new ObjectId();
    const bond = {
      _id: bondId,
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [{ characterId: new ObjectId(), units: 5 }],
      publicFloat: 0,
      corporationId: issuerCorpId,
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    // After price update, return bond still active
    mockBondFinds([bond], [{ _id: bondId, marketPrice: 0.5 }]);
    db.collectionMocks["corporations"]!.find.mockImplementation(() => {
      // The up-front corp read is unprojected; the solvency-gate re-read
      // chains .project() (bondTurn.ts). Route on that shape, not call order,
      // so a repeated execution can never swap the pre/post-deduction states.
      const initialCursor = makeCursor([{ _id: issuerCorpId, liquidCapital: 5, countryId: "US" }]);
      // After coupon deduction, corp is now negative (simulating deduction happened)
      const updatedCursor = makeCursor([{ _id: issuerCorpId, liquidCapital: -50 }]);
      updatedCursor.project = vi.fn().mockReturnValue(updatedCursor);
      initialCursor.project = vi.fn().mockReturnValue(updatedCursor);
      return initialCursor;
    });
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.bondsDefaulted).toBe(1);

    // Bond bulkWrite should include defaulted: true
    const bondBulkWrite = db.collectionMocks["bonds"]!.bulkWrite;
    expect(bondBulkWrite).toHaveBeenCalled();
    const allOps = bondBulkWrite.mock.calls.flatMap((call: unknown[]) => call[0] as unknown[]);
    const defaultOp = allOps.find((op: any) => op.updateOne?.update?.$set?.defaulted === true);
    expect(defaultOp).toBeDefined();
    expect((defaultOp as any).updateOne.update.$set.marketPrice).toBe(0.1);
  });

  it("returns face value to character holders when bond matures", async () => {
    const charId = new ObjectId();
    const bondId = new ObjectId();
    const bond = {
      _id: bondId,
      couponRate: 5,
      maturityTurn: 10, // Matures this turn
      matured: false,
      defaulted: false,
      isCorporate: false,
      holders: [{ characterId: charId, units: 2 }], // 2 units × $1000 face = $2000 return
      publicFloat: 0,
      corporationId: new ObjectId(),
    };

    mockBondFinds([bond], []);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(makeCursor([]));
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.bondsMatured).toBe(1);

    // Character should have received face value repayment via bulkWrite
    // Post-forex: payments go to currencyBalances.personal.<ccy> not cashOnHand.
    const charBulkWrite = db.collectionMocks["characters"]!.bulkWrite;
    expect(charBulkWrite).toHaveBeenCalled();
    const allOps = charBulkWrite.mock.calls.flatMap((call: unknown[]) => call[0] as unknown[]);
    const repayOp = allOps.find(
      (op: any) =>
        op.updateOne?.filter?._id?.toString() === charId.toString() &&
        Object.values(op.updateOne?.update?.$inc ?? {}).some((v: unknown) => (v as number) > 0)
    );
    expect(repayOp).toBeDefined();
    // 2 units × $1000 face value + coupon. Face value is $2000.
    // Post-forex the $inc key is currencyBalances.personal.USD (or bond currency).
    const inc = (repayOp as any).updateOne.update.$inc;
    const received = Object.values(inc).find((v: unknown) => (v as number) > 0) as number;
    expect(received).toBeGreaterThanOrEqual(2000);
  });

  it("auto-redeems a matured bond: pays face value exactly once and clears holders (#2974)", async () => {
    const charId = new ObjectId();
    const bondId = new ObjectId();
    const bond = {
      _id: bondId,
      couponRate: 5,
      maturityTurn: 10, // Matures this turn
      matured: false,
      defaulted: false,
      isCorporate: false,
      holders: [{ characterId: charId, units: 2 }], // 2 units × $1000 face = $2000
      publicFloat: 0,
      corporationId: new ObjectId(),
    };

    mockBondFinds([bond], []);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(makeCursor([]));
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.bondsMatured).toBe(1);

    // The bond bulkWrite op must mark it redeemed AND clear the holdings so the
    // position cannot linger as a phantom in holder-based views.
    const bondBulk = db.collectionMocks["bonds"]!.bulkWrite;
    expect(bondBulk).toHaveBeenCalled();
    const bondOps = bondBulk.mock.calls.flatMap((call: unknown[]) => call[0] as unknown[]);
    const maturedOp = bondOps.find(
      (op: any) =>
        op.updateOne?.filter?._id?.toString() === bondId.toString() &&
        op.updateOne?.update?.$set?.matured === true
    ) as any;
    expect(maturedOp).toBeDefined();
    expect(maturedOp.updateOne.update.$set.holders).toEqual([]);
    expect(maturedOp.updateOne.update.$set.redeemedAtTurn).toBe(10);
    expect(maturedOp.updateOne.update.$set.publicFloat).toBe(0);

    // Face value credited exactly once: a single positive credit to the holder.
    const charBulkWrite = db.collectionMocks["characters"]!.bulkWrite;
    const allOps = charBulkWrite.mock.calls.flatMap((call: unknown[]) => call[0] as unknown[]);
    const holderCredits = allOps.filter(
      (op: any) =>
        op.updateOne?.filter?._id?.toString() === charId.toString() &&
        Object.values(op.updateOne?.update?.$inc ?? {}).some((v: unknown) => (v as number) > 0)
    );
    expect(holderCredits).toHaveLength(1);
    const inc = (holderCredits[0] as any).updateOne.update.$inc;
    const received = Object.values(inc).find((v: unknown) => (v as number) > 0) as number;
    // $2000 face + one turn's coupon; must not be a double face-value payment.
    expect(received).toBeGreaterThanOrEqual(2000);
    expect(received).toBeLessThan(4000);
  });

  it("deducts total face value (including public float) from issuing corp on corporate bond maturity", async () => {
    const issuerCorpId = new ObjectId();
    const bondId = new ObjectId();
    const bond = {
      _id: bondId,
      couponRate: 5,
      maturityTurn: 10, // Matures this turn
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [{ characterId: new ObjectId(), units: 3 }],
      publicFloat: 7, // 7 units in float = 10 total units × $1000 = $10,000 repayment
      corporationId: issuerCorpId,
      countryId: undefined, // corporate bond, not sovereign
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds([bond], []);
    db.collectionMocks["corporations"]!.find.mockReturnValue(
      makeCursor([
        {
          _id: issuerCorpId,
          liquidCapital: 100_000,
          countryId: "US",
          userId: new ObjectId(),
          name: "Issuer Inc",
          sequentialId: 7,
        },
      ])
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(makeCursor([]));
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    vi.mocked(createNotifications).mockClear();

    const result = await processBondTurn(10);

    expect(result.bondsMatured).toBe(1);

    // Post default-ordering fix the issuer is debited via Phase 2's unified
    // delta bulkWrite. Total = $10,000 face value (10 units × $1000) plus
    // $100 turn coupon (10 units × mocked $10 coupon-per-unit): both flow
    // through the same per-corp delta so the default check observes them.
    const corpBulkWrite = db.collectionMocks["corporations"]!.bulkWrite;
    const allCorpOps = corpBulkWrite.mock.calls.flatMap(
      (call: unknown[]) => call[0] as unknown[]
    ) as Array<{
      updateOne?: { filter?: { _id?: ObjectId }; update?: { $inc?: { liquidCapital?: number } } };
    }>;
    const issuerDebit = allCorpOps.find(
      (op) => op.updateOne?.filter?._id?.toString() === bond.corporationId.toString()
    );
    expect(issuerDebit).toBeDefined();
    expect(issuerDebit!.updateOne!.update!.$inc!.liquidCapital!).toBe(-10_100);

    await drainDeferredTurnWork();
    expect(createNotifications).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          type: "corp_bond_repaid",
          title: "Corporate bond matured",
          metadata: expect.objectContaining({ bondId: bondId.toString() }),
        }),
      ])
    );
  });

  it("emits an issuer-side bond_coupon tx (negative) per corporate bond on each turn", async () => {
    // Pre-fix Phase 2: bondTurn aggregated coupon costs into corpCouponCosts,
    // deducted them via $inc, and never emitted a tx row. Holder-side coupon
    // inflows were logged (per Phase 1), but the issuer's matching outflow
    // was invisible: billions in coupon obligations went unaudited.
    const issuerCorpId = new ObjectId();
    const charHolderId = new ObjectId();
    const bondId = new ObjectId();
    const bond = {
      _id: bondId,
      couponRate: 5,
      maturityTurn: 100, // not maturing this turn
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [{ characterId: charHolderId, units: 4 }],
      publicFloat: 6, // 4 + 6 = 10 total units paying coupon
      corporationId: issuerCorpId,
      currencyCode: "USD" as const,
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds([bond], [{ _id: bondId, marketPrice: 1.02 }]);
    db.collectionMocks["corporations"]!.find.mockReturnValue(
      makeCursor([
        {
          _id: issuerCorpId,
          liquidCapital: 10_000,
          countryId: "US",
          name: "Issuer Inc",
          sequentialId: 7,
        },
      ])
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    await processBondTurn(10);

    await drainDeferredTurnWork();
    const allEntries = vi.mocked(emitTxBulk).mock.calls.flatMap((c) => c[1] as unknown[]);
    const issuerCouponEntry = allEntries.find(
      (e: unknown) =>
        (e as { type?: string }).type === "bond_coupon" &&
        (e as { subjectType?: string }).subjectType === "corporation" &&
        (e as { subjectId?: ObjectId }).subjectId?.toString() === issuerCorpId.toString()
    ) as
      | {
          subjectName: string;
          amount: number;
          currencyCode: string;
          meta?: { bondId?: string; source?: string; units?: number };
        }
      | undefined;
    expect(issuerCouponEntry).toBeDefined();
    expect(issuerCouponEntry!.subjectName).toBe("Issuer Inc");
    // Outflow: amount must be negative (issuer paying coupons out).
    expect(issuerCouponEntry!.amount).toBeLessThan(0);
    expect(issuerCouponEntry!.currencyCode).toBe("USD");
    expect(issuerCouponEntry!.meta?.bondId).toBe(bondId.toString());
    expect(issuerCouponEntry!.meta?.source).toBe("issuer_coupon");
    expect(issuerCouponEntry!.meta?.units).toBe(10);
  });

  it("emits a gov_bond_maturity_payment tx when a sovereign bond matures", async () => {
    // Pre-fix Phase 5 sovereign branch: bondTurn called settleSovereignBondMaturity
    // (which only adjusts federal budget debt/spending) and credited holders, but
    // never emitted a tx row for the government's outflow. The aggregated
    // gov_coupon_payment had a sibling pattern, but maturity payouts had none.
    const charHolderId = new ObjectId();
    const bondId = new ObjectId();
    const bond = {
      _id: bondId,
      couponRate: 5,
      maturityTurn: 10, // matures this turn
      matured: false,
      defaulted: false,
      isCorporate: false,
      totalIssued: 10_000,
      restructureHaircutPercent: 0.2,
      holders: [{ characterId: charHolderId, units: 3 }],
      publicFloat: 7, // 3 + 7 = 10 units × $1000
      corporationId: new ObjectId(), // schema requires it; sovereign path uses countryId
      countryId: "US",
      currencyCode: "USD" as const,
    };

    vi.mocked(isCorporateBond).mockReturnValue(false);

    mockBondFinds([bond], []);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(makeCursor([]));
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10, { captureSovereignCashProceeds: true });

    expect(result.sovereignCouponPaidByCountry).toEqual({ US: 100 });
    expect(result.sovereignMaturityCashPaidByCountry).toEqual({ US: 10_000 });
    expect(result.sovereignDebtFaceRetiredByCountry).toEqual({ US: 8_000 });

    await drainDeferredTurnWork();
    const allEntries = vi.mocked(emitTxBulk).mock.calls.flatMap((c) => c[1] as unknown[]);
    const govEntry = allEntries.find(
      (e: unknown) =>
        (e as { type?: string }).type === "gov_bond_maturity_payment" &&
        (e as { countryId?: string }).countryId === "US"
    ) as
      | {
          subjectType: string;
          subjectName: string;
          countryId: string;
          amount: number;
          currencyCode: string;
          meta?: { bondId?: string; units?: number };
        }
      | undefined;
    expect(govEntry).toBeDefined();
    expect(govEntry!.subjectType).toBe("government");
    expect(govEntry!.subjectName).toBe("US Government");
    // Outflow: amount must be negative.
    expect(govEntry!.amount).toBeLessThan(0);
    expect(govEntry!.currencyCode).toBe("USD");
    expect(govEntry!.meta?.bondId).toBe(bondId.toString());
    expect(govEntry!.meta?.units).toBe(10);
  });

  it("emits a bond_maturity tx for the issuing corp paying out face value", async () => {
    // Pre-fix Phase 5: bondTurn deducted face value from the issuing corp's
    // liquidCapital silently: no financialTxLog row recorded the outflow.
    // Holder-side rows captured inflows, but the corp's matching debit was
    // invisible to wealth audits and reconciliation. This pins the new
    // issuer-side emission so every maturity is double-entry visible.
    const issuerCorpId = new ObjectId();
    const charHolderId = new ObjectId();
    const bondId = new ObjectId();
    const bond = {
      _id: bondId,
      couponRate: 5,
      maturityTurn: 10, // matures this turn
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [{ characterId: charHolderId, units: 3 }],
      publicFloat: 7, // 3 + 7 = 10 units × $1000 = $10,000 repayment
      corporationId: issuerCorpId,
      countryId: undefined,
      currencyCode: "USD" as const,
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds([bond], []);
    db.collectionMocks["corporations"]!.find.mockReturnValue(
      makeCursor([
        {
          _id: issuerCorpId,
          liquidCapital: 100_000,
          countryId: "US",
          name: "Issuer Inc",
          sequentialId: 7,
        },
      ])
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(makeCursor([]));
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    await processBondTurn(10);

    await drainDeferredTurnWork();
    const allEntries = vi.mocked(emitTxBulk).mock.calls.flatMap((c) => c[1] as unknown[]);
    const issuerEntry = allEntries.find(
      (e: unknown) =>
        (e as { type?: string }).type === "bond_maturity" &&
        (e as { subjectType?: string }).subjectType === "corporation" &&
        (e as { subjectId?: ObjectId }).subjectId?.toString() === issuerCorpId.toString()
    ) as
      | {
          type: string;
          subjectType: string;
          subjectId: ObjectId;
          subjectName: string;
          amount: number;
          currencyCode: string;
          meta?: { bondId?: string; source?: string };
        }
      | undefined;
    expect(issuerEntry).toBeDefined();
    expect(issuerEntry!.subjectName).toBe("Issuer Inc");
    // Outflow: amount must be negative (issuer paying face value out).
    expect(issuerEntry!.amount).toBeLessThan(0);
    expect(issuerEntry!.currencyCode).toBe("USD");
    expect(issuerEntry!.meta?.bondId).toBe(bondId.toString());
    expect(issuerEntry!.meta?.source).toBe("issuer_repayment");
  });

  it("emits a bond_maturity tx for each corporation holder receiving face value", async () => {
    // Pre-fix Phase 5: corp-holder maturity payouts only credited the
    // corpPayments map and silently $inc'd liquidCapital: no
    // financialTxLog row was emitted. A corp holding e.g. a £500M
    // sovereign bond received the full face value at maturity with zero
    // ledger trail, while character/imperial holders got bond_maturity
    // rows. This regression test pins the new emission for corp holders.
    const corpHolderId = new ObjectId();
    const issuerCorpId = new ObjectId();
    const bondId = new ObjectId();
    const bond = {
      _id: bondId,
      couponRate: 5,
      maturityTurn: 10, // matures this turn
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [{ corporationId: corpHolderId, units: 4 }], // 4 × $1000 face = $4000
      publicFloat: 0,
      corporationId: issuerCorpId,
      issuerName: "Test Issuer",
      currencyCode: "USD" as const,
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds([bond], []);
    db.collectionMocks["corporations"]!.find.mockReturnValue(
      makeCursor([
        {
          _id: issuerCorpId,
          liquidCapital: 100_000,
          countryId: "US",
          name: "Issuer Inc",
          sequentialId: 7,
        },
        {
          _id: corpHolderId,
          liquidCapital: 50_000,
          countryId: "US",
          name: "Holder Corp",
          sequentialId: 9,
        },
      ])
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(makeCursor([]));
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    await processBondTurn(10);

    await drainDeferredTurnWork();
    const allEntries = vi.mocked(emitTxBulk).mock.calls.flatMap((c) => c[1] as unknown[]);
    const maturityEntry = allEntries.find(
      (e: unknown) =>
        (e as { type?: string }).type === "bond_maturity" &&
        (e as { subjectType?: string }).subjectType === "corporation"
    ) as
      | {
          type: string;
          subjectType: string;
          subjectId: ObjectId;
          subjectName: string;
          amount: number;
          currencyCode: string;
          meta?: { bondId?: string; units?: number };
        }
      | undefined;
    expect(maturityEntry).toBeDefined();
    expect(maturityEntry!.subjectId.toString()).toBe(corpHolderId.toString());
    expect(maturityEntry!.subjectName).toBe("Holder Corp");
    expect(maturityEntry!.amount).toBeGreaterThan(0);
    expect(maturityEntry!.currencyCode).toBe("USD");
    expect(maturityEntry!.meta?.bondId).toBe(bondId.toString());
    expect(maturityEntry!.meta?.units).toBe(4);
  });

  it.each([1, 1.5])(
    "logs corporate coupon cash using source spread strength %s",
    async (strength) => {
      const holderCorpId = new ObjectId();
      const issuerCorpId = new ObjectId();
      const bondId = new ObjectId();
      const bond = {
        _id: bondId,
        couponRate: 5,
        maturityTurn: 100,
        matured: false,
        defaulted: false,
        isCorporate: true,
        holders: [{ corporationId: holderCorpId, units: 3 }],
        publicFloat: 0,
        corporationId: issuerCorpId,
        issuerName: "Sterling Issuer",
        currencyCode: "GBP" as const,
      };

      vi.mocked(isCorporateBond).mockReturnValue(true);

      mockBondFinds([bond], [{ _id: bondId, marketPrice: 1.02 }]);
      db.collection("exchangeRates");
      db.collectionMocks["exchangeRates"]!.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          { currencyCode: "GBP", rate: 0.8, forexSpreadStrength: strength },
          { currencyCode: "JPY", rate: 100 },
        ]),
      });
      db.collectionMocks["corporations"]!.find.mockReturnValue(
        makeCursor([
          {
            _id: issuerCorpId,
            liquidCapital: 10_000,
            countryId: "UK",
            liquidCurrencyCode: "GBP",
            name: "Sterling Issuer",
          },
          {
            _id: holderCorpId,
            liquidCapital: 50_000,
            countryId: "JP",
            liquidCurrencyCode: "JPY",
            name: "Tokyo Holder",
          },
        ])
      );
      db.collectionMocks["centralBanks"]!.find.mockReturnValue(
        makeCursor([{ countryId: "UK", primeRate: 2.75 }])
      );
      db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([]),
      });

      await processBondTurn(10);

      await drainDeferredTurnWork();
      const allEntries = vi.mocked(emitTxBulk).mock.calls.flatMap((c) => c[1] as unknown[]);
      const couponEntry = allEntries.find(
        (e: unknown) =>
          (e as { type?: string }).type === "bond_coupon" &&
          (e as { subjectType?: string }).subjectType === "corporation" &&
          (e as { subjectId?: ObjectId }).subjectId?.toString() === holderCorpId.toString()
      ) as
        | {
            amount: number;
            currencyCode: string;
            meta?: { bondCurrency?: string; bondAmount?: number; fxSpreadAnchor?: number };
          }
        | undefined;
      expect(couponEntry).toBeDefined();
      expect(couponEntry!.currencyCode).toBe("JPY");
      expect(couponEntry!.amount).toBeCloseTo(3750 * (1 - 0.004 * strength));
      expect(couponEntry!.meta?.bondCurrency).toBe("GBP");
      expect(couponEntry!.meta?.bondAmount).toBe(30);
      expect(couponEntry!.meta?.fxSpreadAnchor).toBeCloseTo(0.15 * strength);
      expect(db.collectionMocks["corporations"]!.bulkWrite).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            updateOne: expect.objectContaining({
              filter: { _id: holderCorpId },
              update: expect.objectContaining({ $inc: { liquidCapital: couponEntry!.amount } }),
            }),
          }),
        ])
      );
    }
  );

  it("logs corporate holder maturity receipts in holder currency with bond-side meta", async () => {
    const holderCorpId = new ObjectId();
    const issuerCorpId = new ObjectId();
    const bondId = new ObjectId();
    const bond = {
      _id: bondId,
      couponRate: 5,
      maturityTurn: 10,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [{ corporationId: holderCorpId, units: 4 }],
      publicFloat: 0,
      corporationId: issuerCorpId,
      issuerName: "Sterling Issuer",
      currencyCode: "GBP" as const,
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds([bond], []);
    db.collection("exchangeRates");
    db.collectionMocks["exchangeRates"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { currencyCode: "GBP", rate: 0.8 },
        { currencyCode: "JPY", rate: 100 },
      ]),
    });
    db.collectionMocks["corporations"]!.find.mockReturnValue(
      makeCursor([
        {
          _id: issuerCorpId,
          liquidCapital: 100_000,
          countryId: "UK",
          liquidCurrencyCode: "GBP",
          userId: new ObjectId(),
          name: "Sterling Issuer",
        },
        {
          _id: holderCorpId,
          liquidCapital: 50_000,
          countryId: "JP",
          liquidCurrencyCode: "JPY",
          name: "Tokyo Holder",
        },
      ])
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(makeCursor([]));
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    await processBondTurn(10);

    await drainDeferredTurnWork();
    const allEntries = vi.mocked(emitTxBulk).mock.calls.flatMap((c) => c[1] as unknown[]);
    const maturityEntry = allEntries.find(
      (e: unknown) =>
        (e as { type?: string }).type === "bond_maturity" &&
        (e as { subjectType?: string }).subjectType === "corporation" &&
        (e as { subjectId?: ObjectId }).subjectId?.toString() === holderCorpId.toString()
    ) as
      | {
          amount: number;
          currencyCode: string;
          meta?: { bondCurrency?: string; bondAmount?: number };
        }
      | undefined;
    expect(maturityEntry).toBeDefined();
    expect(maturityEntry!.currencyCode).toBe("JPY");
    expect(maturityEntry!.amount).toBe(500000);
    expect(maturityEntry!.meta?.bondCurrency).toBe("GBP");
    expect(maturityEntry!.meta?.bondAmount).toBe(4000);
  });

  it("notifies issuer when a corporate bond is due soon (12 turns before maturity)", async () => {
    const issuerCorpId = new ObjectId();
    const userId = new ObjectId();
    const bondId = new ObjectId();
    const bond = {
      _id: bondId,
      couponRate: 5,
      maturityTurn: 112,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [{ characterId: new ObjectId(), units: 1 }],
      publicFloat: 0,
      corporationId: issuerCorpId,
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds([bond], [{ _id: bondId, marketPrice: 1.02 }]);
    db.collectionMocks["corporations"]!.find.mockReturnValue(
      makeCursor([
        {
          _id: issuerCorpId,
          liquidCapital: 500_000,
          countryId: "US",
          userId,
          name: "Acme Corp",
          sequentialId: 42,
        },
      ])
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    vi.mocked(createNotifications).mockClear();

    await processBondTurn(100);

    await drainDeferredTurnWork();
    expect(createNotifications).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          userId,
          type: "corp_bond_due_soon",
          title: "Corporate bond nearing maturity",
          metadata: expect.objectContaining({
            bondId: bondId.toString(),
            turnsRemaining: 12,
            corporationSequentialId: 42,
          }),
        }),
      ])
    );
  });

  it("writes bond price history snapshot for active non-matured bonds", async () => {
    const bondId = new ObjectId();
    const bond = {
      _id: bondId,
      couponRate: 5,
      maturityTurn: 50, // Not maturing this turn
      matured: false,
      defaulted: false,
      isCorporate: false,
      holders: [{ characterId: new ObjectId(), units: 1 }],
      publicFloat: 0,
      corporationId: new ObjectId(),
    };

    mockBondFinds([bond], [{ _id: bondId, marketPrice: 1.02 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 3.0 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.bondHistorySnapshots).toBe(1);
    expect(db.collectionMocks["bondHistory"]!.insertMany).not.toHaveBeenCalled();
    await drainDeferredTurnWork();
    expect(db.collectionMocks["bondHistory"]!.insertMany).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          bondId,
          turn: 10,
          marketPrice: 1.02,
          totalInterestPaid: expect.any(Number),
        }),
      ]),
      { ordered: false }
    );
  });

  it("accumulates totalInterestPaid from prior history when writing bond snapshots", async () => {
    const bondId = new ObjectId();
    const bond = {
      _id: bondId,
      couponRate: 5,
      maturityTurn: 50,
      matured: false,
      defaulted: false,
      isCorporate: false,
      holders: [{ characterId: new ObjectId(), units: 2 }],
      publicFloat: 0,
      corporationId: new ObjectId(),
    };

    mockBondFinds([bond], [{ _id: bondId, marketPrice: 0.99 }]);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(makeCursor([]));
    // Simulate prior history: bond has already paid $50 interest
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: bondId, maxInterest: 50 }]),
    });

    await processBondTurn(10);
    await drainDeferredTurnWork();

    const insertCalls = db.collectionMocks["bondHistory"]!.insertMany.mock.calls;
    expect(insertCalls.length).toBe(1);
    const historyDoc = insertCalls[0][0][0];
    // totalInterestPaid should be prior ($50) + this turn's coupon
    // perTurnCouponPayment mock returns 10 per call, 2 units = 20 this turn
    expect(historyDoc.totalInterestPaid).toBeGreaterThan(50);
  });

  it("does not write bond history when all bonds have matured (no active bonds after turn)", async () => {
    const bond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 10,
      matured: false,
      defaulted: false,
      isCorporate: false,
      holders: [],
      publicFloat: 0,
      corporationId: new ObjectId(),
    };

    mockBondFinds([bond], []);
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(makeCursor([]));
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.bondHistorySnapshots).toBe(0);
    expect(db.collectionMocks["bondHistory"]!.insertMany).not.toHaveBeenCalled();
  });

  // ── Default-ordering bug regression tests ────────────────────────────────
  // Pre-fix order: deduct issuer coupon costs (Phase 2) → check default
  // (Phase 3) → credit holder coupon income (Phase 6). A corp that issued
  // small coupons but received large coupons could be incorrectly defaulted
  // when its income would have covered the cost. Costco (corp 170) on T478
  // is the production manifestation. These tests pin the post-fix invariant:
  // the default check uses NET coupon + maturity flow, not just outflows.
  //
  // To test production logic genuinely (rather than asserting the answers we
  // hand-fed to the find mock), the helper below stitches a stateful
  // liquidCapital simulator on top of the static mock DB: bulkWrite +
  // updateOne $inc operations mutate per-corp balances, and subsequent
  // corporations.find calls reflect those mutations. This makes the default
  // check observe what the production code actually wrote.

  function installCorpBalanceSimulator(
    initial: Map<string, number>,
    otherFields: Record<string, Record<string, unknown>> = {}
  ) {
    const balances = new Map(initial);
    function snapshot(): Array<Record<string, unknown>> {
      return [...balances.entries()].map(([id, liquidCapital]) => ({
        _id: new ObjectId(id),
        liquidCapital,
        ...(otherFields[id] ?? {}),
      }));
    }
    db.collectionMocks["corporations"]!.find.mockImplementation(() => makeCursor(snapshot()));
    db.collectionMocks["corporations"]!.bulkWrite.mockImplementation(async (ops: any[]) => {
      for (const op of ops) {
        const id = op?.updateOne?.filter?._id?.toString();
        const inc = op?.updateOne?.update?.$inc?.liquidCapital;
        if (id && balances.has(id) && typeof inc === "number") {
          balances.set(id, balances.get(id)! + inc);
        }
      }
      return { modifiedCount: ops.length, matchedCount: ops.length };
    });
    db.collectionMocks["corporations"]!.updateOne.mockImplementation(
      async (filter: any, update: any) => {
        const id = filter?._id?.toString();
        const inc = update?.$inc?.liquidCapital;
        if (id && balances.has(id) && typeof inc === "number") {
          balances.set(id, balances.get(id)! + inc);
        }
        return { modifiedCount: 1, matchedCount: 1 };
      }
    );
    db.collectionMocks["corporations"]!.updateMany.mockResolvedValue({ modifiedCount: 0 });
    return balances;
  }

  it("does NOT default an issuer whose coupon income covers its coupon cost", async () => {
    // Target corp is BOTH issuer (5 units publicFloat → 50 ₳ coupon owed)
    // AND holder (50 units of someone else's bond → 500 ₳ coupon income).
    // Pre-turn liquidCapital is 2: less than the gross coupon cost (50)
    // but well covered by net flow (+450). Pre-fix: -48 → DEFAULT. Post-fix
    // (income credited before default check): +452 → solvent.
    const targetCorpId = new ObjectId();
    const otherIssuerCorpId = new ObjectId();

    const issuedBond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [],
      publicFloat: 5,
      corporationId: targetCorpId,
    };
    const heldBond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [{ corporationId: targetCorpId, units: 50 }],
      publicFloat: 0,
      corporationId: otherIssuerCorpId,
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds(
      [issuedBond, heldBond],
      [
        { _id: issuedBond._id, marketPrice: 1.0 },
        { _id: heldBond._id, marketPrice: 1.0 },
      ]
    );
    const balances = installCorpBalanceSimulator(
      new Map([
        [targetCorpId.toString(), 2],
        [otherIssuerCorpId.toString(), 1_000_000],
      ]),
      {
        [targetCorpId.toString()]: { countryId: "US" },
        [otherIssuerCorpId.toString()]: { countryId: "US" },
      }
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.bondsDefaulted).toBe(0);
    // Final liquidCapital reflects net (+450) plus the rounded coupon income.
    expect(balances.get(targetCorpId.toString())!).toBeGreaterThan(0);
    const bondBulkWrite = db.collectionMocks["bonds"]!.bulkWrite;
    const allBondOps = bondBulkWrite.mock.calls.flatMap((c: unknown[]) => c[0] as unknown[]);
    const defaultMark = allBondOps.find(
      (op: any) => op.updateOne?.update?.$set?.defaulted === true
    );
    expect(defaultMark).toBeUndefined();
  });

  it("does NOT default a holder corp whose maturity income covers its coupon cost", async () => {
    // Target corp owes a small coupon (50 ₳) on cash of 10. It holds a bond
    // maturing THIS TURN: 5 units × 1000 face = 5000 ₳ income inbound. Plus
    // 50 ₳ coupon income on the same bond. Pre-fix: maturity income lands
    // after the default check → DEFAULT. Post-fix: net (+5000) prevents it.
    const targetCorpId = new ObjectId();
    const otherIssuerCorpId = new ObjectId();

    const issuedBond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [],
      publicFloat: 5,
      corporationId: targetCorpId,
    };
    const heldBond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 10,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [{ corporationId: targetCorpId, units: 5 }],
      publicFloat: 0,
      corporationId: otherIssuerCorpId,
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds([issuedBond, heldBond], [{ _id: issuedBond._id, marketPrice: 1.0 }]);
    const balances = installCorpBalanceSimulator(
      new Map([
        [targetCorpId.toString(), 10],
        [otherIssuerCorpId.toString(), 1_000_000],
      ]),
      {
        [targetCorpId.toString()]: { countryId: "US" },
        [otherIssuerCorpId.toString()]: {
          countryId: "US",
          userId: new ObjectId(),
          name: "Issuer Inc",
        },
      }
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.bondsDefaulted).toBe(0);
    expect(result.bondsMatured).toBe(1);
    expect(balances.get(targetCorpId.toString())!).toBeGreaterThan(0);
  });

  it("DOES default an issuer whose own bond maturity face value pushes net flow negative", async () => {
    // Target corp owes a small coupon (50 ₳) and has a bond maturing THIS
    // TURN with 5 units × 1000 = 5000 ₳ face value owed. Cash 100. Net flow
    // = -50 (coupon) - 50 (maturity coupon) - 5000 (maturity face) = -5100;
    // projected balance -5000 → MUST DEFAULT. Pre-fix: Phase 2 only deducts
    // 100 ₳ coupon → balance 0 → no default; then Phase 5 silently debits
    // 5000 face value → -5000 with no default check after.
    const issuerCorpId = new ObjectId();
    const couponBond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [],
      publicFloat: 5,
      corporationId: issuerCorpId,
    };
    const maturingBond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 10,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [],
      publicFloat: 5,
      corporationId: issuerCorpId,
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds([couponBond, maturingBond], []);
    installCorpBalanceSimulator(new Map([[issuerCorpId.toString(), 100]]), {
      [issuerCorpId.toString()]: {
        countryId: "US",
        userId: new ObjectId(),
        name: "Doomed Corp",
        sequentialId: 1,
      },
    });
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    // Both bonds belong to the defaulted issuer; the maturing bond is marked
    // defaulted instead of matured (existing Phase 4 semantics: defaultedCorps
    // wins over isMatured).
    expect(result.bondsDefaulted).toBeGreaterThanOrEqual(1);
    expect(result.bondsMatured).toBe(0);
  });

  it("cascades default to a holder corp whose solvency depended on a defaulting issuer's maturity", async () => {
    // Two issuers:
    //  - B issues bondY (maturing this turn). B has no cash → defaults on its
    //    own coupon + maturity obligation.
    //  - A issues bondZ (regular coupon, not maturing). A holds 4 units of
    //    bondY, expecting 4000 ₳ maturity income. A's coupon obligation on
    //    bondZ is 1000 ₳; cash 100. With B's maturity income, A's projected
    //    balance is positive (3140). But B defaults → maturity is rolled back
    //    in Phase 3.5 → A's actual balance becomes -860. Without cascade
    //    handling A would silently sit underwater. With cascade, A defaults
    //    too and bondZ is marked defaulted.
    const issuerBId = new ObjectId();
    const issuerAId = new ObjectId();
    const bondY = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 10, // matures THIS TURN
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [{ corporationId: issuerAId, units: 4 }],
      publicFloat: 5,
      corporationId: issuerBId,
    };
    const bondZ = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [],
      publicFloat: 100, // A owes 100 × 10 = 1000 ₳ coupon
      corporationId: issuerAId,
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds([bondY, bondZ], [{ _id: bondZ._id, marketPrice: 0.5 }]);
    installCorpBalanceSimulator(
      new Map([
        [issuerBId.toString(), 0],
        [issuerAId.toString(), 100],
      ]),
      {
        [issuerBId.toString()]: { countryId: "US" },
        [issuerAId.toString()]: { countryId: "US" },
      }
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    // Both bondY (B's, primary default) AND bondZ (A's, cascaded default)
    // should be marked defaulted. bondY's matured-into-defaulted transition
    // counts as one of the bondsDefaulted; bondZ becomes defaulted from A's
    // cascade.
    expect(result.bondsDefaulted).toBeGreaterThanOrEqual(2);

    // Bond bulkWrite should mark BOTH bonds defaulted
    const bondBulkWrite = db.collectionMocks["bonds"]!.bulkWrite;
    const allBondOps = bondBulkWrite.mock.calls.flatMap((c: unknown[]) => c[0] as unknown[]);
    const defaultedBondIds = allBondOps
      .filter((op: any) => op.updateOne?.update?.$set?.defaulted === true)
      .map((op: any) => op.updateOne.filter._id.toString());
    expect(defaultedBondIds).toContain(bondY._id.toString());
    expect(defaultedBondIds).toContain(bondZ._id.toString());
  });

  it("cascades default through three levels (A defaults → B → C)", async () => {
    // Three issuers. C issues bondYC (matures this turn): C has no cash and
    // big maturity obligation → defaults. B holds bondYC for face-value income
    // it relies on to cover its own coupon: clawback when C defaults pushes
    // B underwater → cascade. A holds B's maturing bondYB for the same kind
    // of dependency: second clawback push A underwater. Each cascading corp
    // also issues a non-maturing bond Z to verify the issuer's bond gets
    // marked defaulted.
    const idC = new ObjectId();
    const idB = new ObjectId();
    const idA = new ObjectId();

    const bondYC = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 10,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [{ corporationId: idB, units: 4 }],
      publicFloat: 5,
      corporationId: idC,
    };
    const bondYB = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 10,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [{ corporationId: idA, units: 4 }],
      publicFloat: 5,
      corporationId: idB,
    };
    const bondZA = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [],
      publicFloat: 100, // A's coupon obligation
      corporationId: idA,
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds([bondYC, bondYB, bondZA], [{ _id: bondZA._id, marketPrice: 0.5 }]);
    installCorpBalanceSimulator(
      new Map([
        [idC.toString(), 0],
        [idB.toString(), 100],
        [idA.toString(), 100],
      ]),
      {
        [idC.toString()]: { countryId: "US" },
        [idB.toString()]: { countryId: "US" },
        [idA.toString()]: { countryId: "US" },
      }
    );
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    // All three bonds should be marked defaulted (C's matured-into-defaulted,
    // B's matured-into-defaulted via cascade, A's regular bond via cascade).
    expect(result.bondsDefaulted).toBeGreaterThanOrEqual(3);
    const bondBulkWrite = db.collectionMocks["bonds"]!.bulkWrite;
    const allBondOps = bondBulkWrite.mock.calls.flatMap((c: unknown[]) => c[0] as unknown[]);
    const defaultedBondIds = new Set(
      allBondOps
        .filter((op: any) => op.updateOne?.update?.$set?.defaulted === true)
        .map((op: any) => op.updateOne.filter._id.toString())
    );
    expect(defaultedBondIds.has(bondYC._id.toString())).toBe(true);
    expect(defaultedBondIds.has(bondYB._id.toString())).toBe(true);
    expect(defaultedBondIds.has(bondZA._id.toString())).toBe(true);
  });

  it("credits a corp holder of a maturing sovereign bond before the default check", async () => {
    // Sovereign bond maturing this turn, held by a corp. The corp also owes
    // a small coupon on its own issued bond. Without the maturity income the
    // corp would default; with it (credited in Phase 2 alongside coupons),
    // the corp survives. Sovereign issuer has no corp default exposure so
    // there's no rollback risk.
    const sovereignBondId = new ObjectId();
    const issuerCorpId = new ObjectId();
    const govPlaceholderId = new ObjectId(); // sovereign bonds still carry a corporationId

    const sovereignBond = {
      _id: sovereignBondId,
      couponRate: 5,
      maturityTurn: 10,
      matured: false,
      defaulted: false,
      isCorporate: false, // SOVEREIGN
      countryId: "US",
      holders: [{ corporationId: issuerCorpId, units: 5 }], // 5 × 1000 = 5000 ₳ face
      publicFloat: 0,
      corporationId: govPlaceholderId,
    };
    const issuedBond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [],
      publicFloat: 5, // 50 ₳ coupon owed
      corporationId: issuerCorpId,
    };

    vi.mocked(isCorporateBond).mockImplementation((b: any) => !!b.isCorporate);

    mockBondFinds([sovereignBond, issuedBond], [{ _id: issuedBond._id, marketPrice: 1.0 }]);
    const balances = installCorpBalanceSimulator(new Map([[issuerCorpId.toString(), 10]]), {
      [issuerCorpId.toString()]: { countryId: "US" },
    });
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.bondsDefaulted).toBe(0);
    expect(result.bondsMatured).toBe(1);
    // 10 + 50 (coupon Y) + 5000 (maturity Y) - 50 (coupon Z) = 5010
    expect(balances.get(issuerCorpId.toString())!).toBeGreaterThan(0);
  });

  it("regression: pure issuer with no bond income still defaults when underwater", async () => {
    // Guard against the fix suppressing legitimate defaults. Corp owes
    // coupons (100 ₳), holds nothing, has 5 cash → must still default.
    const issuerCorpId = new ObjectId();
    const bond = {
      _id: new ObjectId(),
      couponRate: 5,
      maturityTurn: 100,
      matured: false,
      defaulted: false,
      isCorporate: true,
      holders: [],
      publicFloat: 10,
      corporationId: issuerCorpId,
    };

    vi.mocked(isCorporateBond).mockReturnValue(true);

    mockBondFinds([bond], [{ _id: bond._id, marketPrice: 0.5 }]);
    installCorpBalanceSimulator(new Map([[issuerCorpId.toString(), 5]]), {
      [issuerCorpId.toString()]: { countryId: "US" },
    });
    db.collectionMocks["centralBanks"]!.find.mockReturnValue(
      makeCursor([{ countryId: "US", primeRate: 2.75 }])
    );
    db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const result = await processBondTurn(10);

    expect(result.bondsDefaulted).toBe(1);
  });

  describe("Phase 7 auto-resolution ordering (refinance → restructure → stand)", () => {
    function installLingeringDefault(corp: { _id: ObjectId; name: string; userId: ObjectId }) {
      const activeBond = {
        _id: new ObjectId(),
        couponRate: 5,
        maturityTurn: 100,
        matured: false,
        defaulted: false,
        holders: [],
        publicFloat: 0,
        corporationId: new ObjectId(),
      };
      mockBondFinds([activeBond], []);
      db.collectionMocks["centralBanks"]!.find.mockReturnValue(
        makeCursor([{ countryId: "US", primeRate: 2.75 }])
      );
      db.collectionMocks["bondHistory"]!.aggregate.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([]),
      });
      // Lingering-default corp for Phase 7.
      db.collectionMocks["bonds"]!.distinct.mockResolvedValue([corp._id]);
      db.collectionMocks["corporations"]!.find.mockReturnValue(makeCursor([corp]));
    }

    it("prefers refinance (no sector sale) when the corp can refinance", async () => {
      const corp = { _id: new ObjectId(), name: "AutoRefi Co", userId: new ObjectId() };
      vi.mocked(isCorporateBond).mockReturnValue(false);
      installLingeringDefault(corp);

      vi.mocked(executeCorporationBondRefinance).mockResolvedValue({
        ok: true,
        bondId: "newbond",
        faceValueAnchor: 1_000_000,
        couponRate: 6.5,
        maturityTurn: 106,
        retiredBondIds: ["old1", "old2"],
        bondsMatured: 2,
      });

      const result = await processBondTurn(10);

      expect(result.bondsAutoRefinanced).toBe(2);
      expect(result.bondsAutoRestructured).toBe(0);
      // Restructure (the sector-sale path) is never reached when refinance succeeds.
      expect(vi.mocked(executeCorporationBondRestructure)).not.toHaveBeenCalled();
      // CEO notified with the refinance notification type (ticket #900 tracking).
      const notifs = vi
        .mocked(createNotifications)
        .mock.calls.flatMap((c) => c[0] as { type: string }[]);
      expect(notifs.some((n) => n.type === "corp_bond_auto_refinanced")).toBe(true);
      // Audit row written to adminLogs.
      const auditRows = db.collectionMocks["adminLogs"]!.insertMany.mock.calls.flatMap(
        (c) => c[0] as { method: string }[]
      );
      expect(auditRows.some((r) => r.method === "refinance")).toBe(true);
    });

    it("falls back to restructure (sector sale) when refinance is infeasible", async () => {
      const corp = { _id: new ObjectId(), name: "SellSectors Co", userId: new ObjectId() };
      vi.mocked(isCorporateBond).mockReturnValue(false);
      installLingeringDefault(corp);

      vi.mocked(executeCorporationBondRefinance).mockResolvedValue({
        ok: false,
        reason: "Cannot refinance within debt limits",
      });
      vi.mocked(executeCorporationBondRestructure).mockResolvedValue({
        paid: 1_000,
        bondsMatured: 1,
        sectorsLiquidated: 1,
        proceeds: 1_500,
        residualLiquidCapital: 500,
      });

      const result = await processBondTurn(10);

      expect(vi.mocked(executeCorporationBondRestructure)).toHaveBeenCalledTimes(1);
      expect(result.bondsAutoRestructured).toBe(1);
      expect(result.bondsAutoRefinanced).toBe(0);
      // CEO notified about the forced sector sale (the notification whose absence caused #900).
      const notifs = vi
        .mocked(createNotifications)
        .mock.calls.flatMap((c) => c[0] as { type: string }[]);
      expect(notifs.some((n) => n.type === "corp_bond_auto_restructured")).toBe(true);
      const auditRows = db.collectionMocks["adminLogs"]!.insertMany.mock.calls.flatMap(
        (c) => c[0] as { method: string }[]
      );
      expect(auditRows.some((r) => r.method === "restructure")).toBe(true);
    });
  });
});

vi.mock("@/lib/budget/incomePayout", async () => {
  const { untaxedIncomePayout } = await import("@/lib/test-utils/untaxedIncomePayout");
  return { creditIncomeAfterTax: vi.fn(untaxedIncomePayout) };
});

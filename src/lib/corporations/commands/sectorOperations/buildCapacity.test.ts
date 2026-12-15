// Collection-spy route fixtures isolate admission and session transport.
vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({
  withAtomicEconomicCommand: (db: unknown, work: (db: unknown) => unknown) => work(db),
  fenceEconomicTurn: async () => null,
}));
vi.mock("@/lib/turn/withTurnValueSettlement", async (original) => ({
  ...(await original<typeof import("@/lib/turn/withTurnValueSettlement")>()),
  withTurnValueSettlement: (
    db: unknown,
    _phase: string,
    _turn: number,
    work: (db: unknown) => unknown
  ) => work(db),
}));
vi.mock("@/lib/db/sessionDb", async (original) => ({
  ...(await original<typeof import("@/lib/db/sessionDb")>()),
  boundSession: () => undefined,
  withSessionDb: async (
    db: import("mongodb").Db,
    work: (tx: import("mongodb").Db) => Promise<unknown>
  ) => work(db),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { createAsyncIterableCursor, createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import {
  CAPACITY_ANCHOR_YEAR,
  CAPACITY_BUILD_CANCEL_REFUND,
  CAPACITY_BUILD_TURNS,
  computeBuildCost,
} from "@/lib/constants/capacityEconomy";
import { plantSizeUnits } from "@/lib/constants/facilityQuantum";
import { pacedBuildTurns } from "@/lib/corporations/rules/capexPacing";
import { DOMINANCE_DENSITY_CROWDED_COMPETITORS } from "@/lib/constants/corporations";

// Hoisted to collection: awaiting a dynamic import inside each test charged
// the whole route-module graph load to the first tests' timeout budgets, so
// host load arrived as cascading per-test timeouts. `vi.mock` is hoisted
// above these imports, and no test resets the module registry, so one shared
// import is behavior-identical to the per-test awaits it replaces.
import {
  rejectConstructionFinance,
  requestConstructionFinance,
} from "@/lib/banking/constructionFinance";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { BANKING_POLICY_ALL_ON, BANKING_POLICY_OFF } from "@/lib/banking/rules/policy";
import { reconcileLastTurn } from "@/lib/corporations/rules/lastTurnReconciliation";
import { reportingCashFlows } from "@/lib/corporations/rules/cashWalkEvidence";
import { buildCashFlowBridge } from "@/lib/corporations/rules/cashFlowBridge";
import { buildCapacity } from "./buildCapacity";
import { POST } from "@/app/api/corporations/[id]/sectors/[sectorId]/build/route";

/**
 * P3a: the capacity command surface — build, cancel (partial refund),
 * mothball/reactivate — plus the plants gate that fences all of it off below
 * the tier.
 */

vi.mock("@/lib/banking/constructionFinance", () => ({
  requestConstructionFinance: vi.fn(),
  rejectConstructionFinance: vi.fn(),
}));
vi.mock("@/lib/banking/constructionCancellation", () => ({ cancelFinancedConstruction: vi.fn() }));
vi.mock("@/lib/banking/policy", () => ({ loadBankingPolicy: vi.fn() }));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: vi.fn().mockReturnValue(null),
}));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/currency/marketMaker", async (original) => {
  const { safeDistributeConversionSpread } =
    await original<typeof import("@/lib/currency/marketMaker")>();
  return { safeDistributeConversionSpread: vi.fn(safeDistributeConversionSpread) };
});
vi.mock("@/lib/corporations/marketShare", () => ({
  fetchSectorMarketSharePercent: vi.fn().mockResolvedValue(0),
  fetchAttackerDefenderShares: vi.fn().mockResolvedValue({ attackerSharePercent: 0 }),
  fetchCorporationNationalSectorSharePercent: vi.fn().mockResolvedValue(0),
  // Crowded, so these cases price at the undiscounted dominance toll and the
  // hand-computed expectations below are unaffected by the density scaling.
  fetchSectorCompetitorCount: vi.fn().mockResolvedValue(DOMINANCE_DENSITY_CROWDED_COMPETITORS),
}));
vi.mock("@/lib/corporations/sectorGrowthCost", () => ({
  resolveCountryPrimeRate: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/lib/corporations/economicActionLog", () => ({
  logEconomicAction: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/corporations/capacityDecisionTelemetry/persistence", () => ({
  recordCapacityDecisionBestEffort: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/market/featureFlag", () => ({
  getMarketSystemMode: vi.fn().mockResolvedValue("plants"),
  isMarketSystemMode: (m: string) => typeof m === "string",
  marketAtLeast: vi.fn().mockReturnValue(true),
}));

let db: MockDb;
const CORP_ID = new ObjectId();
const SECTOR_ID = new ObjectId();
const CURRENT_TURN = 1000;

const corporation = {
  _id: CORP_ID,
  name: "Plantsco",
  countryId: "US",
  type: "manufacturing",
  ceoId: new ObjectId(),
  liquidCapital: 100_000_000,
  liquidCurrencyCode: "USD",
};

function sectorDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: SECTOR_ID,
    corporationId: CORP_ID,
    countryId: "US",
    stateId: "US-CA",
    sectorType: "manufacturing",
    revenue: 1_000_000,
    ...overrides,
  };
}

async function wireMocks(sector: Record<string, unknown>, owner = corporation, rate = 1) {
  // Re-assert the plants gate: `vi.clearAllMocks()` clears call history but
  // keeps implementations, so the "fenced off below plants" case would
  // otherwise poison every later test in the file.
  const { marketAtLeast } = await import("@/lib/market/featureFlag");
  vi.mocked(marketAtLeast).mockReturnValue(true);
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({ ok: true, user: { userId: "user-1" } } as never);
  const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({ ok: true, corporation: owner } as never);
  db.collectionMocks.corporateSectors.findOne.mockResolvedValue(sector);
  db.collectionMocks.corporateSectors.updateOne.mockResolvedValue({
    matchedCount: 1,
    modifiedCount: 1,
  });
  db.collectionMocks.corporations.updateOne.mockResolvedValue({
    matchedCount: 1,
    modifiedCount: 1,
  });
  db.collection("exchangeRates").find.mockReturnValue(
    createAsyncIterableCursor([
      { _id: owner.countryId, currencyCode: owner.liquidCurrencyCode, rate },
    ])
  );
  db.collectionMocks.characters.findOne.mockResolvedValue(null);
  db.collectionMocks.gameState.findOne.mockResolvedValue({
    _id: "current",
    currentTurn: CURRENT_TURN,
    currentYear: CAPACITY_ANCHOR_YEAR,
  });
}

function request(body: unknown) {
  return new Request("http://localhost/api/corporations/1/sectors/2/build", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

const params = Promise.resolve({ id: CORP_ID.toString(), sectorId: SECTOR_ID.toString() });

/** The `$set` the command wrote to corporateSectors. */
function sectorSet(): Record<string, unknown> {
  const call = db.collectionMocks.corporateSectors.updateOne.mock.calls[0];
  return (call?.[1] as { $set: Record<string, unknown> }).$set;
}

describe("buildCapacity — build", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("corporations");
    db.collection("corporateSectors");
    db.collection("characters");
    db.collection("gameState");
    db.collection("gameConfig");
  });

  it("quotes a separate site in the alternate strategy's facility units without writes", async () => {
    await wireMocks(sectorDoc({ sectorType: "technology", strategyId: "standard" }));
    const response = await POST(
      request({
        action: "build",
        units: 80,
        preview: true,
        newSite: {
          strategyId: "hardware",
          requestId: "a92c8fb1-0b79-4aaa-bf04-9caa73ad8f08",
        },
      }),
      { params }
    );
    expect(await response.json()).toMatchObject({
      success: true,
      preview: true,
      units: 80,
      totalCostAnchor: expect.any(Number),
    });
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.corporateSectors.insertOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
  });

  it("rejects a new site when its strategy is the same as the existing site's", async () => {
    await wireMocks(sectorDoc({ sectorType: "technology", strategyId: "standard" }));
    const response = await POST(
      request({
        action: "build",
        units: 80,
        preview: true,
        newSite: {
          strategyId: "standard",
          requestId: "a92c8fb1-0b79-4aaa-bf04-9caa73ad8f08",
        },
      }),
      { params }
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "Choose a different strategy to open a separate site.",
    });
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
  });

  it("routes an explicitly consented term loan to the funded build shell without a cash-only debit", async () => {
    await wireMocks(sectorDoc());
    vi.mocked(loadBankingPolicy).mockResolvedValue(BANKING_POLICY_ALL_ON);
    vi.mocked(requestConstructionFinance).mockResolvedValue({
      ok: true,
      pending: true,
      loanId: "loan",
      claimId: "claim",
    });
    const financing = {
      bankId: new ObjectId().toHexString(),
      requestId: "build-quote",
      principal: 1000,
      termTurns: 48,
      maximumCostLocal: 1e12,
      maximumRatePercent: 5,
      pledgeConsent: true,
    };
    const response = await buildCapacity(request({ action: "build", units: 1000, financing }), {
      params,
    });
    expect(await response.json()).toMatchObject({ success: true, financed: true, pending: true });
    expect(requestConstructionFinance).toHaveBeenCalledWith(
      expect.objectContaining({
        principal: 1000,
        termTurns: 48,
        maximumRatePercent: 5,
        order: expect.objectContaining({ unitsOrdered: 1000 }),
        buildContext: { destinationCurrency: expect.any(String) },
      })
    );
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
  });
  it("refuses new loan funding while disabled before any lending snapshot or cash writer", async () => {
    await wireMocks(sectorDoc());
    vi.mocked(loadBankingPolicy).mockResolvedValue(BANKING_POLICY_OFF);
    const response = await buildCapacity(
      request({
        action: "build",
        units: 1000,
        financing: {
          bankId: new ObjectId().toHexString(),
          requestId: "build-quote",
          principal: 1000,
          termTurns: 48,
          maximumCostLocal: 1e12,
          maximumRatePercent: 5,
          pledgeConsent: true,
        },
      }),
      { params }
    );
    expect(response.status).toBe(400);
    expect(requestConstructionFinance).not.toHaveBeenCalled();
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
  });

  it.each(["awaiting_approval", "funding"])(
    "refuses cash-only builds during %s without debiting",
    async (status) => {
      await wireMocks(sectorDoc({ constructionFinancing: { status } }));
      const response = await buildCapacity(request({ action: "build", units: 1000 }), { params });
      expect(response.status).toBe(409);
      expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
      expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
    }
  );
  it("aborts a cash build when a reservation wins after the quote was loaded", async () => {
    await wireMocks(sectorDoc());
    db.collectionMocks.corporateSectors.updateOne.mockResolvedValueOnce({
      matchedCount: 0,
      modifiedCount: 0,
    });
    const response = await buildCapacity(request({ action: "build", units: 1000 }), { params });
    expect(response.status).toBe(409);
    const filter = db.collectionMocks.corporateSectors.updateOne.mock.calls[0][0];
    expect(filter).toMatchObject({
      corporationId: CORP_ID,
      forSale: null,
      constructionPropertyTransition: { $exists: false },
      "constructionFinancing.status": { $nin: ["awaiting_approval", "funding"] },
    });
    const writes = db.collectionMocks.corporations.updateOne.mock.calls;
    expect(writes).toHaveLength(1);
    expect(writes[0][1].$inc.liquidCapital).toBeLessThan(0);
    expect(db.collectionMocks.unownedSectors).toBeUndefined();
  });
  it("withdraws only the borrower's exact noncash request, including recovery while new finance is disabled", async () => {
    const bankId = new ObjectId();
    const loanId = new ObjectId();
    await wireMocks(
      sectorDoc({
        constructionFinancing: {
          claimId: "original",
          borrowerId: CORP_ID.toHexString(),
          bankId: bankId.toHexString(),
          loanId: loanId.toHexString(),
          status: "awaiting_approval",
        },
      })
    );
    vi.mocked(rejectConstructionFinance).mockResolvedValue({
      ok: true,
      pending: false,
      loanId: loanId.toHexString(),
      claimId: "original",
    });
    const response = await buildCapacity(
      request({ action: "withdraw_financing", claimId: "original" }),
      { params }
    );
    expect(response.status).toBe(200);
    expect(rejectConstructionFinance).toHaveBeenCalledWith(
      db,
      bankId,
      loanId,
      true,
      "Borrower withdrew the construction request"
    );
    expect(loadBankingPolicy).not.toHaveBeenCalled();
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
  });
  it("refuses withdrawal of a different claim before invoking the financial shell", async () => {
    await wireMocks(
      sectorDoc({
        constructionFinancing: { claimId: "original", borrowerId: CORP_ID.toHexString() },
      })
    );
    const response = await buildCapacity(
      request({ action: "withdraw_financing", claimId: "other" }),
      { params }
    );
    expect(response.status).toBe(409);
    expect(rejectConstructionFinance).not.toHaveBeenCalled();
  });
  it("reports a withdrawal lost to lender approval without a cash writer", async () => {
    await wireMocks(
      sectorDoc({
        constructionFinancing: {
          claimId: "original",
          borrowerId: CORP_ID.toHexString(),
          bankId: new ObjectId().toHexString(),
          loanId: new ObjectId().toHexString(),
        },
      })
    );
    vi.mocked(rejectConstructionFinance).mockResolvedValue({
      ok: false,
      error: "Construction approval already owns this request",
    });
    const response = await buildCapacity(
      request({ action: "withdraw_financing", claimId: "original" }),
      { params }
    );
    expect(response.status).toBe(409);
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
  });

  // ─── no market pool ─────────────────────────────────────────────
  //
  // Building is limited by cash and the goods market, never by a stored
  // market size, so an order neither reads nor writes any pool document.

  it("queues an order without touching any market pool", async () => {
    await wireMocks(sectorDoc());
    const res = await buildCapacity(request({ action: "build", units: 1_000 }), { params });
    expect(res.status).toBe(201);
    expect(db.collectionMocks.unownedSectors).toBeUndefined();
  });

  it("pauses new Retail capacity during the demand unwind", async () => {
    await wireMocks(sectorDoc({ sectorType: "retail" }));
    db.collectionMocks.gameConfig.findOne.mockResolvedValue({
      _id: "default",
      retailDemandTransitionStartTurn: CURRENT_TURN - 48,
      retailDemandTransitionTurns: 192,
    });
    const res = await buildCapacity(request({ action: "build", units: 1_000 }), { params });
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toContain("144 turns remaining");
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
  });

  it("queues an order and charges computeBuildCost while leaving CIP to the turn", async () => {
    await wireMocks(sectorDoc());
    const res = await buildCapacity(request({ action: "build", units: 1_000 }), { params });
    expect(res.status).toBe(201);

    const expected = computeBuildCost({
      strategyId: null,
      eraUnitScale: 1,
      sectorType: "manufacturing",
      units: 1_000,
      year: CAPACITY_ANCHOR_YEAR,
      marketSharePercent: 0,
      primeRate: 0,
    });
    const body = (await res.json()) as Record<string, number>;
    expect(body.costAnchor).toBe(Math.round(expected.totalAnchor));
    expect(body.onlineTurn).toBe(
      CURRENT_TURN +
        pacedBuildTurns({
          baseTurns: CAPACITY_BUILD_TURNS("manufacturing"),
          unitsOrdered: 1_000,
          plantUnits: plantSizeUnits("manufacturing"),
        })
    );

    const set = sectorSet();
    const queue = set.buildQueue as Array<Record<string, number>>;
    expect(queue.length).toBe(1);
    expect(queue[0].unitsOrdered).toBe(1_000);
    expect(queue[0].deliveryBaseFraction).toBe(0);
    expect(queue[0].costPaidAnchor).toBeCloseTo(expected.totalAnchor, 6);
    expect(queue[0].materialBudgetAnchor).toBeCloseTo(expected.materialCostAnchor, 6);
    expect(set).not.toHaveProperty("constructionInProgressAnchor");

    // Cash left the corp.
    const inc = db.collectionMocks.corporations.updateOne.mock.calls[0][1] as {
      $inc: { liquidCapital: number };
    };
    expect(inc.$inc.liquidCapital).toBeCloseTo(-expected.totalAnchor, 6);
  });

  it("reuses a new site's request ID without a second cash debit or exchange fee", async () => {
    const { safeDistributeConversionSpread } = await import("@/lib/currency/marketMaker");
    const source = sectorDoc({ sectorType: "technology", strategyId: "standard" });
    await wireMocks(source, { ...corporation, countryId: "CA", liquidCurrencyCode: "CAD" }, 1.37);
    const sites = db.collectionMocks.corporateSectors;
    sites.findOne.mockImplementation(async (filter) => {
      if (SECTOR_ID.equals(filter._id)) return source;
      const saved = sites.insertOne.mock.calls[0]?.[0];
      return saved?._id.equals(filter._id) &&
        saved.nationalizationSiteKey === filter.nationalizationSiteKey
        ? saved
        : null;
    });
    const newSite = { strategyId: "hardware", requestId: "a92c8fb1-0b79-4aaa-bf04-9caa73ad8f08" };
    const order = { action: "build", units: 80, newSite };
    const quote = await buildCapacity(request({ ...order, preview: true }), { params });
    expect(quote.status).toBe(200);
    const { totalCostAnchor } = await quote.json();
    const submit = () =>
      buildCapacity(
        request({ ...order, newSite: { ...newSite, maximumCostAnchor: totalCostAnchor } }),
        { params }
      );
    const first = await submit();
    expect(first.status).toBe(201);
    const { newSiteId } = await first.json();
    const retry = await submit();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ success: true, newSiteId });
    expect(sites.insertOne).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.corporations.updateOne).toHaveBeenCalledTimes(1);
    expect(safeDistributeConversionSpread).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.financialTxLog.insertOne.mock.calls.map(([row]) => row.type)).toEqual(
      ["corp_capacity_build", "corp_capacity_build_fx_fee"]
    );
  });

  it.each([
    { currency: "CAD", rate: 1.37, spread: 0.005 },
    { currency: "CAD", rate: 1.5, spread: 0.005 },
    { currency: "USD", rate: 1.37, spread: 0 },
  ])(
    "reconciles a $currency expansion and cancellation on an existing site at $rate per anchor",
    async ({ currency, rate, spread }) => {
      const { safeDistributeConversionSpread } = await import("@/lib/currency/marketMaker");
      const { logEconomicAction } = await import("@/lib/corporations/economicActionLog");
      const owner = {
        ...corporation,
        countryId: currency === "CAD" ? "CA" : "US",
        liquidCurrencyCode: currency,
      };
      const active = {
        unitsOrdered: 6,
        costPaidAnchor: 24_000,
        startTurn: CURRENT_TURN - 5,
        onlineTurn: CURRENT_TURN + 17,
        smooth: true,
        deliveryBaseFraction: 0,
        plantUnits: 3,
      };
      await wireMocks(sectorDoc({ sectorType: "construction", buildQueue: [active] }), owner, rate);
      db.collection("financialTxLog");
      const entries = db.collectionMocks.financialTxLog.insertOne;
      const order = { action: "build", units: 3 };
      const quote = await buildCapacity(request({ ...order, preview: true }), { params });
      expect(quote.status).toBe(200);
      const preview = await quote.json();
      expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
      expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
      expect(safeDistributeConversionSpread).not.toHaveBeenCalled();
      expect(entries).not.toHaveBeenCalled();
      const result = await buildCapacity(request(order), { params });
      expect(result.status).toBe(201);
      const receipt = await result.json();
      const { buildQueue } = sectorSet() as { buildQueue: (typeof active)[] };
      const debit = -db.collectionMocks.corporations.updateOne.mock.calls[0][1].$inc.liquidCapital;
      const rows = entries.mock.calls.map(([row]) => row);
      const base = buildQueue[1].costPaidAnchor;
      const fee = base * spread;
      const paid = (base + fee) * rate;
      expect(buildQueue).toHaveLength(2);
      expect(buildQueue[0]).toEqual(active);
      expect(preview.currency).toBe(currency);
      expect(preview.collateralCostLocal).toBeCloseTo(base * rate, 8);
      expect(preview.totalCostAnchor).toBeCloseTo(base + fee, 8);
      expect(preview.totalCostLocal).toBeCloseTo(paid, 8);
      expect(preview.buildTurns).toBe(
        pacedBuildTurns({
          baseTurns: CAPACITY_BUILD_TURNS("construction"),
          plantUnits: 3,
          unitsOrdered: 3,
          queuedUndeliveredUnits: (6 * 17) / 22,
        })
      );
      expect(receipt.onlineTurn).toBe(preview.onlineTurn);
      expect(receipt.chargedAnchor).toBe(Math.round(base + fee));
      expect(db.collectionMocks.corporations.updateOne).toHaveBeenCalledTimes(1);
      expect(debit).toBeCloseTo(paid, 8);
      expect(logEconomicAction).toHaveBeenCalledWith(
        db,
        expect.objectContaining({
          currencyCode: currency,
          result: expect.objectContaining({ fundsChange: -debit }),
        })
      );
      expect(rows).toHaveLength(spread ? 2 : 1);
      expect(rows[0]).toMatchObject({
        type: "corp_capacity_build",
        currencyCode: currency,
        amount: expect.closeTo(-base * rate, 8),
        anchorAmount: -base,
        meta: expect.objectContaining({
          sectorId: SECTOR_ID.toHexString(),
          spreadAnchor: expect.closeTo(fee, 8),
        }),
      });
      if (spread) {
        expect(rows[1]).toMatchObject({
          type: "corp_capacity_build_fx_fee",
          currencyCode: currency,
          amount: expect.closeTo(-fee * rate, 8),
          anchorAmount: expect.closeTo(-fee, 8),
        });
        expect(safeDistributeConversionSpread).toHaveBeenCalledExactlyOnceWith(
          db,
          Math.round(fee * rate),
          "CAD",
          "USD"
        );
      } else expect(safeDistributeConversionSpread).not.toHaveBeenCalled();
      expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBeCloseTo(-debit, 8);
      function checkCashFlow(refunded: number) {
        // Each transaction type occurs once in this order's reporting window.
        const { flows, unconvertedMovements } = reportingCashFlows(
          entries.mock.calls.map(([row]) => ({
            _id: { type: row.type, currencyCode: row.currencyCode },
            amount: row.amount,
            anchorAmount: row.anchorAmount,
            count: 1,
            missingAnchor: 0,
          })),
          currency,
          rate
        );
        expect(unconvertedMovements).toBe(0);
        const rec = reconcileLastTurn(
          {
            turn: CURRENT_TURN,
            revenue: 0,
            totalCosts: 0,
            retained: 0,
            dividendPaid: 0,
            tax: 0,
            cashBefore: owner.liquidCapital,
            cashAfter: owner.liquidCapital - debit + refunded,
          },
          flows
        );
        expect(rec.cash.unitemised).toBe(0);
        const bridge = buildCashFlowBridge(rec);
        expect(bridge.investingLines.map((line) => line.key)).toEqual(
          spread ? ["construction", "construction_fx_fee"] : ["construction"]
        );
        if (spread) expect(rec.cash.lines[1].amount).toBeCloseTo(-fee * rate, 2);
        expect(bridge.investingTotal).toBe(Math.round(refunded - debit));
        expect(bridge.summedFlows).toBe(bridge.investingTotal);
      }
      checkCashFlow(0);

      // Cancel just the new order before its first delivery. Its fee stays spent.
      db.collectionMocks.corporateSectors.findOne.mockResolvedValue(
        sectorDoc({ sectorType: "construction", buildQueue })
      );
      const cancel = await buildCapacity(request({ action: "cancel", orderIndex: 1 }), { params });
      expect(cancel.status).toBe(200);
      const refundAnchor = base * CAPACITY_BUILD_CANCEL_REFUND;
      const refund = Math.round(refundAnchor * rate);
      expect((await cancel.json()).refunded).toBe(refund);
      expect(
        db.collectionMocks.corporateSectors.updateOne.mock.calls[1][1].$set.buildQueue
      ).toEqual([active]);
      expect(db.collectionMocks.corporations.updateOne.mock.calls[1][1].$inc.liquidCapital).toBe(
        refund
      );
      expect(entries).toHaveBeenCalledTimes(rows.length + 1);
      expect(entries.mock.calls[rows.length][0]).toMatchObject({
        type: "corp_capacity_build_refund",
        currencyCode: currency,
        amount: refund,
        anchorAmount: expect.closeTo(refundAnchor, 8),
      });
      checkCashFlow(refund);
    }
  );

  it("charges the national dominance toll when local share is below threshold", async () => {
    const { fetchSectorMarketSharePercent, fetchCorporationNationalSectorSharePercent } =
      await import("@/lib/corporations/marketShare");
    vi.mocked(fetchSectorMarketSharePercent).mockResolvedValueOnce(20);
    vi.mocked(fetchCorporationNationalSectorSharePercent).mockResolvedValueOnce(60);
    await wireMocks(sectorDoc());

    const res = await buildCapacity(request({ action: "build", units: 1_000, preview: true }), {
      params,
    });
    const body = (await res.json()) as Record<string, number>;
    const expected = computeBuildCost({
      strategyId: null,
      eraUnitScale: 1,
      sectorType: "manufacturing",
      units: 1_000,
      year: CAPACITY_ANCHOR_YEAR,
      marketSharePercent: 20,
      nationalMarketSharePercent: 60,
      primeRate: 0,
    });

    expect(body.costAnchor).toBe(Math.round(expected.totalAnchor));
    expect(body.dominanceMultiplier).toBeCloseTo(expected.dominanceMultiplier, 3);
  });

  it("stamps the priced strategy on the order it queues", async () => {
    await wireMocks(sectorDoc({ sectorType: "extraction", strategyId: "rare_earth_mining" }));
    const res = await buildCapacity(request({ action: "build", units: 1 }), { params });
    expect(res.status).toBe(201);

    const queue = sectorSet().buildQueue as Array<Record<string, unknown>>;
    expect(queue[0].strategyId).toBe("rare_earth_mining");
  });

  it("charges a rare-earth build at the rare-earth price, not the diversified one", async () => {
    await wireMocks(sectorDoc({ sectorType: "extraction", strategyId: "rare_earth_mining" }));
    const res = await buildCapacity(request({ action: "build", units: 1 }), { params });
    const rareBody = (await res.json()) as Record<string, number>;

    const diversified = computeBuildCost({
      strategyId: "standard",
      eraUnitScale: 1,
      sectorType: "extraction",
      units: 1,
      year: CAPACITY_ANCHOR_YEAR,
      marketSharePercent: 0,
      primeRate: 0,
    });
    // The whole defect in one assertion: this used to be charged at the
    // diversified price, a 326.9x subsidy on the capacity it actually buys.
    expect(rareBody.costAnchor / diversified.totalAnchor).toBeGreaterThan(300);
  });

  it("previews without charging or queueing", async () => {
    await wireMocks(sectorDoc());
    const res = await buildCapacity(request({ action: "build", units: 500, preview: true }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
    const { recordCapacityDecisionBestEffort } =
      await import("@/lib/corporations/capacityDecisionTelemetry/persistence");
    expect(vi.mocked(recordCapacityDecisionBestEffort)).toHaveBeenCalledWith(
      db,
      CURRENT_TURN,
      expect.objectContaining({
        actor: "player",
        stage: "quote",
        outcome: "quoted",
        requestedUnits: 500,
      })
    );
  });

  it("rejects a build the corp cannot afford", async () => {
    await wireMocks(sectorDoc());
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: { ...corporation, liquidCapital: 1 },
    } as never);
    const res = await buildCapacity(request({ action: "build", units: 1_000 }), { params });
    expect(res.status).toBe(400);
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
    const { recordCapacityDecisionBestEffort } =
      await import("@/lib/corporations/capacityDecisionTelemetry/persistence");
    expect(vi.mocked(recordCapacityDecisionBestEffort)).toHaveBeenCalledWith(
      db,
      CURRENT_TURN,
      expect.objectContaining({ actor: "player", stage: "order", outcome: "insufficient_cash" })
    );
  });

  describe("operating reserve (suggestion 409)", () => {
    // Plants that ran 40M a turn last turn: a 3-turn reserve of 120M is more
    // than the corp's 100M, so any cash build breaks it.
    const wireReceipts = (turn = CURRENT_TURN - 1) =>
      db.collectionMocks.corporateSectors.find.mockReturnValue(
        createAsyncIterableCursor([
          {
            _id: SECTOR_ID,
            producerSettlement: {
              turn,
              labourPaid: 20_000_000,
              otherOperatingPaid: 5_000_000,
              purchases: 15_000_000,
            },
          },
        ])
      );

    it("refuses a cash build that leaves less than three turns of running bills", async () => {
      await wireMocks(sectorDoc());
      wireReceipts();
      const res = await buildCapacity(request({ action: "build", units: 1_000 }), { params });
      expect(res.status).toBe(409);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.code).toBe("OPERATING_RESERVE_SHORT");
      expect(body.reserveTurns).toBe(3);
      expect(body.operatingReserveLocal).toBe(120_000_000);
      expect(body.maxAffordableLocal).toBe(0);
      expect(String(body.error)).toContain("$120,000,000 your plants need to run for 3 turns");
      expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
      expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
    });

    it("builds past the reserve when the CEO confirms the override", async () => {
      await wireMocks(sectorDoc());
      wireReceipts();
      const res = await buildCapacity(
        request({ action: "build", units: 1_000, overrideOperatingReserve: true }),
        { params }
      );
      expect(res.status).toBe(201);
      expect(db.collectionMocks.corporations.updateOne).toHaveBeenCalled();
    });

    const financing = (principal: number) => ({
      bankId: new ObjectId().toHexString(),
      requestId: "build-quote",
      principal,
      termTurns: 48,
      maximumCostLocal: 1e12,
      maximumRatePercent: 5,
      pledgeConsent: true,
    });

    it("holds a financed build to the reserve for the part the lender does not fund (ticket 1785)", async () => {
      await wireMocks(sectorDoc());
      wireReceipts();
      vi.mocked(loadBankingPolicy).mockResolvedValue(BANKING_POLICY_ALL_ON);
      // A bond that covers a sliver of the cost leaves the rest on the running cash.
      const res = await buildCapacity(
        request({ action: "build", units: 1_000, financing: financing(1_000) }),
        { params }
      );
      expect(res.status).toBe(409);
      expect(((await res.json()) as Record<string, unknown>).code).toBe("OPERATING_RESERVE_SHORT");
      expect(requestConstructionFinance).not.toHaveBeenCalled();
    });

    it("lets a financed build through when the lender funds all of it", async () => {
      await wireMocks(sectorDoc());
      wireReceipts();
      vi.mocked(loadBankingPolicy).mockResolvedValue(BANKING_POLICY_ALL_ON);
      vi.mocked(requestConstructionFinance).mockResolvedValue({
        ok: true,
        pending: true,
        loanId: "loan",
        claimId: "claim",
      });
      const res = await buildCapacity(
        request({ action: "build", units: 1_000, financing: financing(1e12) }),
        { params }
      );
      expect(res.status).toBe(200);
      expect(requestConstructionFinance).toHaveBeenCalled();
    });

    it("quotes the bills and sales behind the next-run warning", async () => {
      await wireMocks(sectorDoc());
      db.collectionMocks.corporateSectors.find.mockReturnValue(
        createAsyncIterableCursor([
          {
            _id: SECTOR_ID,
            producerSettlement: {
              turn: CURRENT_TURN - 1,
              labourPaid: 20_000_000,
              purchases: 10_000_000,
              revenue: 25_000_000,
              internalSupplyIncome: 5_000_000,
            },
          },
        ])
      );
      const res = await buildCapacity(request({ action: "build", units: 1_000, preview: true }), {
        params,
      });
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.runningBillsLocal).toBe(30_000_000);
      expect(body.runRevenueLocal).toBe(30_000_000);
    });

    it("quotes the reserve on a preview", async () => {
      await wireMocks(sectorDoc());
      wireReceipts();
      const res = await buildCapacity(request({ action: "build", units: 1_000, preview: true }), {
        params,
      });
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.belowOperatingReserve).toBe(true);
      expect(body.operatingReserveLocal).toBe(120_000_000);
    });

    it("keeps no reserve on stale receipts or when the config turns it off", async () => {
      await wireMocks(sectorDoc());
      wireReceipts(CURRENT_TURN - 10);
      expect(
        (await buildCapacity(request({ action: "build", units: 1_000 }), { params })).status
      ).toBe(201);
      vi.clearAllMocks();
      await wireMocks(sectorDoc());
      wireReceipts();
      db.collectionMocks.gameConfig.findOne.mockResolvedValue({ capacityBuildReserveTurns: 0 });
      expect(
        (await buildCapacity(request({ action: "build", units: 1_000 }), { params })).status
      ).toBe(201);
    });
  });

  it("rejects an owner build while an NPP operates the corporation", async () => {
    await wireMocks(sectorDoc());
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        ...corporation,
        ceoType: "npp",
      },
    } as never);

    const { buildCapacity } = await import("./buildCapacity");
    const res = await buildCapacity(request({ action: "build", units: 1 }), { params });
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.error).toContain("Resume player control");
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
  });

  it("rejects non-positive and absurd unit counts while accepting large energy orders within the cap", async () => {
    await wireMocks(sectorDoc());
    expect((await buildCapacity(request({ action: "build", units: 0 }), { params })).status).toBe(
      400
    );
    expect(
      (await buildCapacity(request({ action: "build", units: 250_000_001 }), { params })).status
    ).toBe(400);
    expect(
      (await buildCapacity(request({ action: "build", units: 1e15 }), { params })).status
    ).toBe(400);
    expect(
      (
        await buildCapacity(request({ action: "build", units: 12_500_000, preview: true }), {
          params,
        })
      ).status
    ).toBe(200);
  });

  it("is fenced off below the plants tier", async () => {
    await wireMocks(sectorDoc());
    const { marketAtLeast } = await import("@/lib/market/featureFlag");
    vi.mocked(marketAtLeast).mockReturnValue(false);
    const res = await buildCapacity(request({ action: "build", units: 10 }), { params });
    expect(res.status).toBe(400);
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
  });
});

describe("buildCapacity — cancel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("corporations");
    db.collection("corporateSectors");
    db.collection("characters");
    db.collection("gameState");
  });

  const outstanding = {
    unitsOrdered: 1_000,
    costPaidAnchor: 400_000,
    startTurn: CURRENT_TURN,
    onlineTurn: CURRENT_TURN + 50,
  };

  it("cancelling an order never touches any market pool", async () => {
    await wireMocks(
      sectorDoc({ buildQueue: [outstanding], constructionInProgressAnchor: 400_000 })
    );
    const res = await buildCapacity(request({ action: "cancel", orderIndex: 0 }), { params });
    expect(res.status).toBe(200);
    expect(db.collectionMocks.unownedSectors).toBeUndefined();
  });

  it("removes the order and refunds the documented share — never all of it", async () => {
    await wireMocks(
      sectorDoc({ buildQueue: [outstanding], constructionInProgressAnchor: 400_000 })
    );
    const res = await buildCapacity(request({ action: "cancel", orderIndex: 0 }), { params });
    expect(res.status).toBe(200);

    const expectedRefund = 400_000 * CAPACITY_BUILD_CANCEL_REFUND;
    expect(expectedRefund).toBeLessThan(400_000);
    const inc = db.collectionMocks.corporations.updateOne.mock.calls[0][1] as {
      $inc: { liquidCapital: number };
    };
    expect(inc.$inc.liquidCapital).toBe(Math.round(expectedRefund));

    const set = sectorSet();
    expect(set.buildQueue).toEqual([]);
    expect(set).not.toHaveProperty("constructionInProgressAnchor");
  });

  it("refunds only the UNDELIVERED share of a half-built smooth order", async () => {
    // Half-way through its window: 50% of capacity is already delivered and
    // kept. Cancelling must refund 75% of the remaining HALF, not of the whole.
    const halfBuilt = {
      unitsOrdered: 1_000,
      costPaidAnchor: 400_000,
      startTurn: 940,
      onlineTurn: 1_060, // (1000 − 940) / (1060 − 940) = 0.5 delivered
      smooth: true,
    };
    await wireMocks(sectorDoc({ buildQueue: [halfBuilt], constructionInProgressAnchor: 200_000 }));
    const res = await buildCapacity(request({ action: "cancel", orderIndex: 0 }), { params });
    expect(res.status).toBe(200);

    const undelivered = 400_000 * 0.5;
    const expectedRefund = undelivered * CAPACITY_BUILD_CANCEL_REFUND;
    const inc = db.collectionMocks.corporations.updateOne.mock.calls[0][1] as {
      $inc: { liquidCapital: number };
    };
    expect(inc.$inc.liquidCapital).toBe(Math.round(expectedRefund));
    // Strictly less than refunding the whole order's undelivered-as-if-full.
    expect(expectedRefund).toBeLessThan(400_000 * CAPACITY_BUILD_CANCEL_REFUND);
    expect(sectorSet().buildQueue).toEqual([]);
  });

  it("refuses to cancel a build that already landed", async () => {
    await wireMocks(sectorDoc({ buildQueue: [{ ...outstanding, onlineTurn: CURRENT_TURN - 1 }] }));
    const res = await buildCapacity(request({ action: "cancel", orderIndex: 0 }), { params });
    expect(res.status).toBe(400);
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
  });

  it("404s on an unknown order index", async () => {
    await wireMocks(sectorDoc({ buildQueue: [] }));
    const res = await buildCapacity(request({ action: "cancel", orderIndex: 3 }), { params });
    expect(res.status).toBe(404);
  });

  it("refunds nothing for the free flip-compensation order", async () => {
    await wireMocks(sectorDoc({ buildQueue: [{ ...outstanding, costPaidAnchor: 0 }] }));
    const res = await buildCapacity(request({ action: "cancel", orderIndex: 0 }), { params });
    expect(res.status).toBe(200);
    expect(
      db.collectionMocks.corporations.updateOne.mock.calls.every(
        (call) => call[1].$inc.liquidCapital === 0
      )
    ).toBe(true);
  });
});

describe("buildCapacity — mothball / reactivate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("corporations");
    db.collection("corporateSectors");
    db.collection("characters");
    db.collection("gameState");
  });

  it("mothballs an active sector", async () => {
    await wireMocks(sectorDoc());
    const res = await buildCapacity(request({ action: "mothball" }), { params });
    expect(res.status).toBe(200);
    expect(sectorSet().mothballed).toBe(true);
    // Free: no cash movement either way.
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
  });

  it("reactivates a mothballed sector for free, with no cooldown", async () => {
    await wireMocks(sectorDoc({ mothballed: true }));
    const res = await buildCapacity(request({ action: "reactivate" }), { params });
    expect(res.status).toBe(200);
    expect(sectorSet().mothballed).toBe(false);
  });

  it("owner reactivate clears the loss counters and records the restart turn", async () => {
    await wireMocks(sectorDoc({ mothballed: true }));
    await buildCapacity(request({ action: "reactivate" }), { params });
    expect(sectorSet()).toMatchObject({
      mothballed: false,
      pnlLossTurns: 0,
      producerZeroSalesTurns: 0,
      manualReactivatedTurn: CURRENT_TURN,
    });
  });

  it("owner mothball does not write a restart marker", async () => {
    await wireMocks(sectorDoc());
    await buildCapacity(request({ action: "mothball" }), { params });
    expect(sectorSet()).not.toHaveProperty("manualReactivatedTurn");
    expect(sectorSet()).not.toHaveProperty("pnlLossTurns");
  });

  it("rejects a no-op toggle", async () => {
    await wireMocks(sectorDoc({ mothballed: true }));
    const res = await buildCapacity(request({ action: "mothball" }), { params });
    expect(res.status).toBe(400);
  });
});

describe("capacity recovery route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    for (const name of [
      "corporations",
      "corporateSectors",
      "characters",
      "gameState",
      "gameConfig",
      "states",
    ])
      db.collection(name);
  });

  it("parks only the requested share, retains plants and paid builds, and moves no cash", async () => {
    await wireMocks(sectorDoc({ capitalStock: 10000, capacityBookAnchor: 500000 }));
    const response = await POST(request({ action: "resize", activePercent: 25 }), { params });
    expect(response.status).toBe(200);
    expect(sectorSet()).toMatchObject({ activeCapacityPercent: 25, mothballed: false });
    expect(sectorSet()).not.toHaveProperty("capitalStock");
    expect(sectorSet()).not.toHaveProperty("capacityBookAnchor");
    expect(sectorSet()).not.toHaveProperty("buildQueue");
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.corporateSectors.updateOne.mock.calls[0][0]).toEqual({
      _id: SECTOR_ID,
      corporationId: CORP_ID,
      forSale: null,
      constructionPropertyTransition: { $exists: false },
      "constructionFinancing.status": { $nin: ["awaiting_approval", "funding"] },
    });
  });

  it.each([0, -10, 101, 25.5, "25"])(
    "rejects invalid active capacity %s",
    async (activePercent) => {
      await wireMocks(sectorDoc());
      const response = await POST(request({ action: "resize", activePercent }), { params });
      expect(response.status).toBe(400);
      expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
    }
  );

  it("refuses a setting after ownership or listing changed", async () => {
    await wireMocks(sectorDoc());
    db.collectionMocks.corporateSectors.updateOne.mockResolvedValue({
      matchedCount: 0,
      modifiedCount: 0,
    });
    const response = await POST(request({ action: "resize", activePercent: 25 }), { params });
    expect(response.status).toBe(409);
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
  });

  it("reactivation restores all parked capacity", async () => {
    await wireMocks(sectorDoc({ activeCapacityPercent: 25 }));
    expect((await POST(request({ action: "reactivate" }), { params })).status).toBe(200);
    expect(sectorSet()).toMatchObject({ activeCapacityPercent: 100, mothballed: false });
  });
});

describe("buildCapacity — material-gated capex (Phase 2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    for (const name of [
      "corporations",
      "corporateSectors",
      "characters",
      "gameState",
      "gameConfig",
      "states",
      "commodityPrices",
      "macroMetrics",
    ])
      db.collection(name);
  });

  it("places a material_v1 order with frozen bomTotal and 15% contingency escrow when materialCapexStage >= 1", async () => {
    await wireMocks(sectorDoc());
    db.collectionMocks.gameConfig.findOne.mockResolvedValue({
      _id: "default",
      materialCapexStage: 1,
    });
    const res = await buildCapacity(request({ action: "build", units: 1000 }), { params });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { materialCapexEnabled?: boolean; escrowAnchor?: number };
    expect(body.materialCapexEnabled).toBe(true);
    expect(body.escrowAnchor).toBeGreaterThan(0);

    const queue = sectorSet().buildQueue as Array<Record<string, unknown>>;
    expect(queue).toHaveLength(1);
    expect(queue[0].capexMode).toBe("material_v1");
    expect(queue[0].unitsDelivered).toBe(0);
    expect(queue[0].escrowAnchor).toBe(queue[0].initialEscrowAnchor);
    expect(Object.keys((queue[0].bomTotal as Record<string, number>) ?? {}).length).toBeGreaterThan(
      0
    );
    expect(queue[0]).not.toHaveProperty("quotedLiveBomCostAnchor");
    expect(queue[0]).not.toHaveProperty("escrowBufferAnchor");
  });

  it("cancels an overdue material_v1 order and refunds 100% of unspent escrow plus 75% of undelivered fees", async () => {
    const overdueMaterialOrder = {
      unitsOrdered: 1000,
      unitsDelivered: 500,
      costPaidAnchor: 13_500,
      materialBudgetAnchor: 11_500,
      startTurn: CURRENT_TURN - 20,
      onlineTurn: CURRENT_TURN - 2,
      smooth: true,
      deliveryBaseFraction: 0,
      capexMode: "material_v1",
      maxUnitsPerTurn: 100,
      bomTotal: { steel: 100 },
      bomDelivered: { steel: 50 },
      escrowAnchor: 6_500,
      initialEscrowAnchor: 11_500,
      spentOnMaterialsAnchor: 5_000,
      nonMaterialFeesAnchor: 2_000,
      bookReleasedAnchor: 3_500,
      awaitingFunding: false,
      bottleneckCommodity: "steel",
    };
    await wireMocks(sectorDoc({ buildQueue: [overdueMaterialOrder] }));
    const res = await buildCapacity(request({ action: "cancel", orderIndex: 0 }), { params });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { refunded: number };
    // 6,500 unspent escrow + 0.75 * (2,000 * 0.5 undelivered fees) = 7,250.
    expect(body.refunded).toBe(7_250);
    expect(sectorSet().buildQueue).toEqual([]);
  });

  it("tops up material escrow on a funding-paused material_v1 order and rejects non-material orders", async () => {
    const pausedOrder = {
      unitsOrdered: 1000,
      unitsDelivered: 200,
      costPaidAnchor: 11_500,
      materialBudgetAnchor: 11_500,
      startTurn: CURRENT_TURN - 5,
      onlineTurn: CURRENT_TURN + 5,
      smooth: true,
      deliveryBaseFraction: 0,
      capexMode: "material_v1",
      maxUnitsPerTurn: 100,
      bomTotal: { steel: 100 },
      bomDelivered: { steel: 20 },
      escrowAnchor: 0,
      initialEscrowAnchor: 11_500,
      spentOnMaterialsAnchor: 11_500,
      nonMaterialFeesAnchor: 0,
      bookReleasedAnchor: 2_300,
      awaitingFunding: true,
      bottleneckCommodity: null,
    };
    await wireMocks(sectorDoc({ buildQueue: [pausedOrder] }));
    const res = await buildCapacity(
      request({ action: "topUp", orderIndex: 0, amountLocal: 5_000 }),
      { params }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      escrowAnchor: number;
      awaitingFunding: boolean;
      addedLocal: number;
    };
    expect(body.addedLocal).toBe(5_000);
    expect(body.escrowAnchor).toBe(5_000);
    expect(body.awaitingFunding).toBe(false);
    const nextQueue = sectorSet().buildQueue as Array<Record<string, unknown>>;
    expect(nextQueue[0].awaitingFunding).toBe(false);
    expect(nextQueue[0].escrowAnchor).toBe(5_000);
    expect(nextQueue[0].costPaidAnchor).toBe(16_500);

    // Non-material orders reject top-up with 400.
    await wireMocks(
      sectorDoc({
        buildQueue: [
          {
            unitsOrdered: 500,
            costPaidAnchor: 5_000,
            startTurn: CURRENT_TURN - 1,
            onlineTurn: CURRENT_TURN + 10,
          },
        ],
      })
    );
    const legacyRes = await buildCapacity(
      request({ action: "topUp", orderIndex: 0, amountLocal: 1_000 }),
      { params }
    );
    expect(legacyRes.status).toBe(400);
  });

  it("blocks cancelling a Treasury-funded SOE material_v1 order into corporate cash", async () => {
    const soeTreasuryOrder = {
      unitsOrdered: 1000,
      unitsDelivered: 0,
      costPaidAnchor: 11_500,
      materialBudgetAnchor: 11_500,
      startTurn: CURRENT_TURN - 1,
      onlineTurn: CURRENT_TURN + 10,
      smooth: true,
      deliveryBaseFraction: 0,
      capexMode: "material_v1",
      maxUnitsPerTurn: 100,
      bomTotal: { steel: 100 },
      bomDelivered: { steel: 0 },
      escrowAnchor: 11_500,
      initialEscrowAnchor: 11_500,
      spentOnMaterialsAnchor: 0,
      nonMaterialFeesAnchor: 0,
      bookReleasedAnchor: 0,
      awaitingFunding: false,
      bottleneckCommodity: null,
      escrowRefundTreasuryCountryId: "usa",
    };
    await wireMocks(sectorDoc({ buildQueue: [soeTreasuryOrder] }));
    const res = await buildCapacity(request({ action: "cancel", orderIndex: 0 }), { params });
    expect(res.status).toBe(403);
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
  });
});

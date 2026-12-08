import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { IndexFund } from "@/lib/db/types/indexFund";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";

const orderMocks = vi.hoisted(() => ({
  cancelFundShareOrder: vi.fn(),
  placeFundShareBuyOrder: vi.fn(),
  placeFundShareSellOrder: vi.fn(),
  // These cases pin the one-order-at-a-time path, which the batched helpers
  // fall back to when they decline. fundShareOrders tests cover the batches.
  cancelFacilityQuoteChunk: vi.fn().mockResolvedValue(false),
  placeFacilityQuoteChunk: vi.fn().mockResolvedValue(null),
  placeFundQuotesBatch: vi.fn().mockResolvedValue(null),
}));
const ledgerMocks = vi.hoisted(() => ({
  emitTx: vi.fn().mockResolvedValue(undefined),
  emitTxBulk: vi.fn().mockResolvedValue(undefined),
  loadTxThresholds: vi.fn().mockResolvedValue({}),
}));
const cadenceMocks = vi.hoisted(() => ({ loadTurnLengthMinutes: vi.fn() }));
const fundQueryMocks = vi.hoisted(() => ({
  insertFundTransactionsBulk: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/indexFunds/fundShareOrders", () => orderMocks);
vi.mock("@/lib/financialTxLog/emit", () => ledgerMocks);
vi.mock("@/lib/financialTxLog/expiresAt", () => cadenceMocks);
vi.mock("@/lib/indexFunds/fundQueries", () => fundQueryMocks);

import {
  EQUITY_LIQUIDITY_MAX_QUOTES_PER_FUND,
  planEquityLiquidityQuotes,
  refreshEquityLiquidityFacility,
  type EquityLiquidityListing,
} from "./equityLiquidityFacility";
import { equityLiquidityBidHeadroom } from "./equityLiquidity/rules";
import { getIndexFundHeavyPasses } from "./fundCron";

describe("index fund heavy pass cadence", () => {
  it.each([
    [1, true, true],
    [2, true, true],
    [3, false, true],
    [4, true, false],
  ])(
    "selects the scheduled passes on turn %i",
    (currentTurn, deployBondReserves, refreshEquityQuotes) => {
      expect(getIndexFundHeavyPasses({ currentTurn })).toEqual({
        deployBondReserves,
        refreshEquityQuotes,
      });
    }
  );

  it("allows callers to run both passes regardless of parity", () => {
    expect(getIndexFundHeavyPasses({ currentTurn: 4, heavyPassCadence: "every-turn" })).toEqual({
      deployBondReserves: true,
      refreshEquityQuotes: true,
    });
    expect(getIndexFundHeavyPasses()).toEqual({
      deployBondReserves: true,
      refreshEquityQuotes: true,
    });
  });
});

function fund(corporationIds: ObjectId[]): IndexFund {
  return {
    _id: new ObjectId(),
    slug: "test",
    name: "Test Fund",
    tickerSymbol: "TEST",
    scope: "global",
    kind: "broad",
    anchorCurrencyCode: "USD",
    status: "active",
    quotedNav: 100,
    unitSupply: 1_000_000,
    reserveUnits: 0,
    cashAnchor: 10_000_000,
    targetConstituents: [],
    holdings: corporationIds.map((corporationId) => ({
      corporationId,
      shares: 100_000,
      lastValueAnchor: 10_000_000,
    })),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function listing(corporationId: ObjectId): EquityLiquidityListing {
  return {
    corporationId,
    referencePriceLocal: 100,
    referencePriceAnchor: 100,
    totalShares: 1_000_000,
    fxRate: 1,
    corporation: { _id: corporationId, countryId: "US", liquidCurrencyCode: "USD" },
  };
}

function facilityDb(
  priorOrders: Array<{
    _id: ObjectId;
    placerFundId?: ObjectId;
    corporationId?: ObjectId;
    type?: "buy" | "sell";
    shares?: number;
    sharesRemaining?: number;
    pricePerShare?: number;
    escrowAnchor?: number;
  }> = [],
  openAsks: Array<{ placerFundId: ObjectId; corporationId: ObjectId; sharesRemaining: number }> = []
): {
  db: Db;
  replaceOne: ReturnType<typeof vi.fn>;
  findShareOrders: ReturnType<typeof vi.fn>;
} {
  const replaceOne = vi.fn().mockResolvedValue({ acknowledged: true });
  const findShareOrders = vi.fn((filter: { liquidityProvider?: boolean }) => ({
    toArray: vi.fn().mockResolvedValue(filter.liquidityProvider ? priorOrders : openAsks),
  }));
  const db = {
    collection: vi.fn((name: string) => {
      if (name === "shareOrders") {
        return {
          find: findShareOrders,
        };
      }
      if (name === "indexFunds") return { find: () => ({ toArray: async () => [] }) };
      if (name === "equityLiquidityFacilitySnapshots") return { replaceOne };
      throw new Error(`Unexpected collection ${name}`);
    }),
  } as unknown as Db;
  return { db, replaceOne, findShareOrders };
}

beforeEach(() => {
  vi.clearAllMocks();
  orderMocks.cancelFundShareOrder.mockResolvedValue(undefined);
  ledgerMocks.loadTxThresholds.mockResolvedValue({});
  cadenceMocks.loadTurnLengthMinutes.mockResolvedValue(60);
});

describe("planEquityLiquidityQuotes", () => {
  it("keeps cash and bond reserves intact even if every bid fills", () => {
    const corporationId = new ObjectId();
    const provider = fund([corporationId]);
    provider.cashAnchor = 7_120_196;
    provider.holdings[0]!.lastValueAnchor = 53_024_996;
    const headroom = equityLiquidityBidHeadroom({
      cashAnchor: provider.cashAnchor,
      bondValueAnchor: 10_942_229,
      holdingValueAnchor: 53_024_996,
      openBidEscrowAnchor: 0,
    });
    expect(headroom).toBeGreaterThan(0);
    expect(headroom).toBeLessThan(400_000);

    const ids = Array.from({ length: 40 }, () => new ObjectId());
    provider.targetConstituents = ids.map((id) => ({
      corporationId: id,
      targetWeight: 0.025,
      marketCapAnchor: 1_000_000,
    }));
    const plans = planEquityLiquidityQuotes({
      funds: [provider],
      listings: ids.map(listing),
      totalListings: ids.length,
      turn: 74,
      bidHeadroomByFundId: new Map([[provider._id.toString(), headroom]]),
    });
    expect(plans.length).toBeGreaterThan(0);
    expect(plans.reduce((sum, plan) => sum + plan.bidNotionalAnchor, 0)).toBeLessThanOrEqual(
      headroom
    );

    const exhausted = equityLiquidityBidHeadroom({
      cashAnchor: 5_730_599,
      bondValueAnchor: 10_942_229,
      holdingValueAnchor: 53_024_996,
      openBidEscrowAnchor: 1_781_493,
    });
    expect(exhausted).toBe(0);
  });

  it("creates symmetric executable quotes inside every risk cap", () => {
    const corporationId = new ObjectId();
    const provider = fund([corporationId]);
    const plans = planEquityLiquidityQuotes({
      funds: [provider],
      listings: [listing(corporationId)],
      totalListings: 10,
      turn: 50,
    });

    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      fundId: provider._id,
      corporationId,
      bidPriceLocal: 99,
      askPriceLocal: 101,
      bidShares: 500,
      askShares: 500,
    });
    expect(plans[0].stressLossAnchor).toBe(5_000);
  });

  it("caps participation per fund even when it holds every listing", () => {
    const ids = Array.from(
      { length: EQUITY_LIQUIDITY_MAX_QUOTES_PER_FUND + 16 },
      () => new ObjectId()
    );
    const provider = fund(ids);
    provider.cashAnchor = 100_000_000;
    const plans = planEquityLiquidityQuotes({
      funds: [provider],
      listings: ids.map(listing),
      totalListings: ids.length,
      turn: 51,
    });

    expect(plans).toHaveLength(EQUITY_LIQUIDITY_MAX_QUOTES_PER_FUND);
  });

  it("places a mandate-backed bid without inventing ask inventory", () => {
    const held = new ObjectId();
    const unheld = new ObjectId();
    const plans = planEquityLiquidityQuotes({
      funds: [fund([held])],
      listings: [listing(unheld)],
      totalListings: 10,
      turn: 52,
    });
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ bidShares: 500, askShares: 0 });
  });

  it("rotates capped listing coverage across turns", () => {
    const ids = Array.from({ length: 10 }, () => new ObjectId()).sort((a, b) =>
      a.toString().localeCompare(b.toString())
    );
    const provider = fund(ids);
    const input = {
      funds: [provider],
      listings: ids.map(listing),
      totalListings: 5,
    };

    const first = planEquityLiquidityQuotes({ ...input, turn: 0 });
    const second = planEquityLiquidityQuotes({ ...input, turn: 1 });

    expect(first).toHaveLength(5);
    expect(second).toHaveLength(5);
    expect(first[0].corporationId).toEqual(ids[0]);
    expect(second[0].corporationId).toEqual(ids[1]);
  });
});

describe("refreshEquityLiquidityFacility", () => {
  it("retains an open quote pair within the price tolerance", async () => {
    const corporationId = new ObjectId();
    const provider = fund([corporationId]);
    const target = planEquityLiquidityQuotes({
      funds: [provider],
      listings: [listing(corporationId)],
      totalListings: 10,
      turn: 62,
    })[0]!;
    const escrowAnchor = target.bidShares * target.bidPriceLocal;
    const { db } = facilityDb([
      {
        _id: new ObjectId(),
        placerFundId: provider._id,
        corporationId,
        type: "buy",
        shares: target.bidShares,
        sharesRemaining: target.bidShares,
        pricePerShare: target.bidPriceLocal * 1.01,
        escrowAnchor,
      },
      {
        _id: new ObjectId(),
        placerFundId: provider._id,
        corporationId,
        type: "sell",
        shares: target.askShares,
        sharesRemaining: target.askShares,
        pricePerShare: target.askPriceLocal,
      },
    ]);
    const snapshot = await refreshEquityLiquidityFacility({
      db,
      turn: 63,
      enabled: true,
      funds: [{ ...provider, cashAnchor: provider.cashAnchor - escrowAnchor }],
      listings: [listing(corporationId)],
      totalListings: 10,
    });
    expect(snapshot.priorQuotesCancelled).toBe(0);
    expect(snapshot.quotePairsPlaced).toBe(1);
    expect(orderMocks.cancelFundShareOrder).not.toHaveBeenCalled();
    expect(orderMocks.placeFundShareBuyOrder).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "retains the bid while refreshing a changed ask (chunk applied %s)",
    async (batched) => {
      const corporationId = new ObjectId();
      const provider = fund([corporationId]);
      const target = planEquityLiquidityQuotes({
        funds: [provider],
        listings: [listing(corporationId)],
        totalListings: 10,
        turn: 62,
      })[0]!;
      const escrowAnchor = target.bidShares * target.bidPriceLocal;
      const oldAskId = new ObjectId();
      const { db } = facilityDb([
        {
          _id: new ObjectId(),
          placerFundId: provider._id,
          corporationId,
          type: "buy",
          shares: target.bidShares,
          sharesRemaining: target.bidShares,
          pricePerShare: target.bidPriceLocal,
          escrowAnchor,
        },
        {
          _id: oldAskId,
          placerFundId: provider._id,
          corporationId,
          type: "sell",
          shares: target.askShares,
          sharesRemaining: target.askShares,
          pricePerShare: target.askPriceLocal * 1.02,
        },
      ]);
      orderMocks.placeFundShareSellOrder.mockResolvedValue({ ok: true, orderId: new ObjectId() });
      if (batched) {
        orderMocks.placeFacilityQuoteChunk.mockResolvedValueOnce([[{ ask: { ok: true } }]]);
      }
      const snapshot = await refreshEquityLiquidityFacility({
        db,
        turn: 63,
        enabled: true,
        funds: [{ ...provider, cashAnchor: provider.cashAnchor - escrowAnchor }],
        listings: [listing(corporationId)],
        totalListings: 10,
      });
      expect(snapshot.priorQuotesCancelled).toBe(1);
      expect(snapshot.quotePairsPlaced).toBe(1);
      expect(orderMocks.cancelFundShareOrder).toHaveBeenCalledWith(
        db,
        oldAskId,
        63,
        expect.any(Object)
      );
      expect(orderMocks.placeFundShareBuyOrder).not.toHaveBeenCalled();
      expect(orderMocks.placeFacilityQuoteChunk).toHaveBeenCalledOnce();
      expect(orderMocks.placeFacilityQuoteChunk.mock.calls[0][1][0].placements[0]).toEqual({
        ask: expect.objectContaining({ shares: target.askShares }),
      });
      expect(orderMocks.placeFundShareSellOrder).toHaveBeenCalledTimes(batched ? 0 : 1);
    }
  );
  it("shares one threshold snapshot across cancellations and replacements", async () => {
    const corporationId = new ObjectId();
    const priorOrderId = new ObjectId();
    const provider = fund([corporationId]);
    const { db } = facilityDb([{ _id: priorOrderId, placerFundId: provider._id }]);
    const thresholds = { testThreshold: 1 };
    ledgerMocks.loadTxThresholds.mockResolvedValue(thresholds);
    orderMocks.placeFundShareBuyOrder.mockResolvedValue({ ok: true, orderId: new ObjectId() });
    orderMocks.placeFundShareSellOrder.mockResolvedValue({ ok: true, orderId: new ObjectId() });

    await refreshEquityLiquidityFacility({
      db,
      turn: 58,
      enabled: true,
      funds: [provider],
      listings: [listing(corporationId)],
      totalListings: 10,
    });

    expect(ledgerMocks.loadTxThresholds).toHaveBeenCalledTimes(1);
    expect(cadenceMocks.loadTurnLengthMinutes).toHaveBeenCalledTimes(1);
    expect(orderMocks.cancelFundShareOrder).toHaveBeenCalledWith(
      db,
      priorOrderId,
      58,
      expect.objectContaining({ thresholds, turnLengthMinutes: 60, fund: provider })
    );
    expect(orderMocks.placeFundShareBuyOrder).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ thresholds, turnLengthMinutes: 60, ledgerSink: expect.any(Array) })
    );
  });

  it("batches completed cancellation refund rows for each fund", async () => {
    const provider = fund([]);
    const priorOrders = [
      { _id: new ObjectId(), placerFundId: provider._id },
      { _id: new ObjectId(), placerFundId: provider._id },
    ];
    const { db } = facilityDb(priorOrders);
    orderMocks.cancelFundShareOrder.mockImplementation(
      async (_db: Db, _id: ObjectId, _turn: number, options: { ledgerSink: unknown[] }) => {
        options.ledgerSink.push({ type: "stock_order_refund", amount: 10 });
      }
    );

    await refreshEquityLiquidityFacility({
      db,
      turn: 59,
      enabled: false,
      funds: [provider],
      listings: [],
      totalListings: 0,
    });

    expect(orderMocks.cancelFundShareOrder).toHaveBeenCalledTimes(2);
    expect(orderMocks.cancelFundShareOrder.mock.calls[0][3].fund).toBe(provider);
    expect(ledgerMocks.emitTxBulk).toHaveBeenCalledTimes(1);
    expect(ledgerMocks.emitTxBulk.mock.calls[0][1]).toHaveLength(2);
  });

  it("still cancels quotes when the ledger threshold read fails", async () => {
    const provider = fund([]);
    const order = { _id: new ObjectId(), placerFundId: provider._id };
    const { db } = facilityDb([order]);
    ledgerMocks.loadTxThresholds.mockRejectedValueOnce(new Error("threshold unavailable"));
    orderMocks.cancelFundShareOrder.mockImplementation(
      async (_db: Db, _id: ObjectId, _turn: number, options: { ledgerSink: unknown[] }) => {
        options.ledgerSink.push({ type: "stock_order_refund", amount: 10 });
      }
    );

    await refreshEquityLiquidityFacility({
      db,
      turn: 59,
      enabled: false,
      funds: [provider],
      listings: [],
      totalListings: 0,
    });

    expect(orderMocks.cancelFundShareOrder).toHaveBeenCalledTimes(1);
    expect(ledgerMocks.emitTx).toHaveBeenCalledTimes(1);
  });

  it("still settles quotes when the turn-cadence preload fails", async () => {
    // Adapted from Track #1's fail-fast preload test: the merged facility
    // keeps development's non-fatal preload, so a failed cadence read falls
    // back to per-row emission instead of aborting the refresh. Thresholds
    // still load, so the queued refund row still flushes through the bulk path.
    const provider = fund([]);
    const order = { _id: new ObjectId(), placerFundId: provider._id };
    const { db } = facilityDb([order]);
    cadenceMocks.loadTurnLengthMinutes.mockRejectedValueOnce(new Error("cadence unavailable"));
    orderMocks.cancelFundShareOrder.mockImplementation(
      async (_db: Db, _id: ObjectId, _turn: number, options: { ledgerSink: unknown[] }) => {
        options.ledgerSink.push({ type: "stock_order_refund", amount: 10 });
      }
    );

    await refreshEquityLiquidityFacility({
      db,
      turn: 59,
      enabled: false,
      funds: [provider],
      listings: [],
      totalListings: 0,
    });

    expect(orderMocks.cancelFundShareOrder).toHaveBeenCalledTimes(1);
    expect(orderMocks.cancelFundShareOrder).toHaveBeenCalledWith(
      db,
      order._id,
      59,
      expect.objectContaining({ thresholds: expect.anything(), ledgerSink: expect.any(Array) })
    );
    expect(ledgerMocks.emitTxBulk).toHaveBeenCalledTimes(1);
    expect(ledgerMocks.emitTxBulk.mock.calls[0][1]).toHaveLength(1);
  });

  it("flushes completed refunds when a later cancellation fails", async () => {
    const provider = fund([]);
    const priorOrders = [
      { _id: new ObjectId(), placerFundId: provider._id },
      { _id: new ObjectId(), placerFundId: provider._id },
    ];
    const { db } = facilityDb(priorOrders);
    orderMocks.cancelFundShareOrder
      .mockImplementationOnce(
        async (_db: Db, _id: ObjectId, _turn: number, options: { ledgerSink: unknown[] }) => {
          options.ledgerSink.push({ type: "stock_order_refund", amount: 10 });
        }
      )
      .mockRejectedValueOnce(new Error("cancel failed"));

    await expect(
      refreshEquityLiquidityFacility({
        db,
        turn: 59,
        enabled: false,
        funds: [provider],
        listings: [],
        totalListings: 0,
      })
    ).rejects.toThrow("cancel failed");

    expect(ledgerMocks.emitTxBulk).toHaveBeenCalledTimes(1);
    expect(ledgerMocks.emitTxBulk.mock.calls[0][1]).toHaveLength(1);
  });

  it("batches completed bid escrow rows for each fund", async () => {
    const corporationId = new ObjectId();
    const provider = fund([corporationId]);
    const { db } = facilityDb();
    orderMocks.placeFundShareBuyOrder.mockImplementation(
      async (_db: Db, input: { ledgerSink: unknown[]; txSink: unknown[] }) => {
        input.ledgerSink.push({ type: "stock_order_escrow", amount: -50 });
        input.txSink.push({ kind: "public_float_buy", amountAnchor: 50 });
        return { ok: true, orderId: new ObjectId() };
      }
    );
    orderMocks.placeFundShareSellOrder.mockResolvedValue({ ok: true, orderId: new ObjectId() });

    await refreshEquityLiquidityFacility({
      db,
      turn: 59,
      enabled: true,
      funds: [provider],
      listings: [listing(corporationId)],
      totalListings: 10,
    });

    expect(ledgerMocks.emitTxBulk).toHaveBeenCalledTimes(1);
    expect(ledgerMocks.emitTxBulk.mock.calls[0][1]).toMatchObject([
      { type: "stock_order_escrow", amount: -50 },
    ]);
    expect(fundQueryMocks.insertFundTransactionsBulk).toHaveBeenCalledTimes(1);
    expect(fundQueryMocks.insertFundTransactionsBulk.mock.calls[0][1]).toMatchObject([
      { kind: "public_float_buy", amountAnchor: 50 },
    ]);
  });

  it("leaves ask reservation reads to the order transaction", async () => {
    const corporationId = new ObjectId();
    const provider = fund([corporationId]);
    const { db, findShareOrders } = facilityDb(
      [],
      [{ placerFundId: provider._id, corporationId, sharesRemaining: 25 }]
    );
    orderMocks.placeFundShareBuyOrder.mockResolvedValue({ ok: true, orderId: new ObjectId() });
    orderMocks.placeFundShareSellOrder.mockResolvedValue({ ok: true, orderId: new ObjectId() });

    await refreshEquityLiquidityFacility({
      db,
      turn: 59,
      enabled: true,
      funds: [provider],
      listings: [listing(corporationId)],
      totalListings: 10,
    });

    expect(findShareOrders).toHaveBeenCalledTimes(1);
    expect(orderMocks.placeFundShareSellOrder).toHaveBeenCalledOnce();
  });

  it("flushes one receipt batch and one journal batch for every quoting fund", async () => {
    const firstId = new ObjectId();
    const secondId = new ObjectId();
    const first = fund([firstId]);
    const second = fund([secondId]);
    const { db } = facilityDb();
    orderMocks.placeFundShareBuyOrder.mockImplementation(
      async (_db: Db, input: { ledgerSink: unknown[]; txSink: unknown[]; fund: IndexFund }) => {
        input.txSink.push({ kind: "public_float_buy", fundId: input.fund._id, amountAnchor: 50 });
        input.ledgerSink.push({ type: "stock_order_escrow", amount: -50 });
        return { ok: true, orderId: new ObjectId() };
      }
    );
    orderMocks.placeFundShareSellOrder.mockResolvedValue({ ok: true, orderId: new ObjectId() });

    await refreshEquityLiquidityFacility({
      db,
      turn: 59,
      enabled: true,
      funds: [first, second],
      listings: [listing(firstId), listing(secondId)],
      totalListings: 10,
    });

    expect(fundQueryMocks.insertFundTransactionsBulk).toHaveBeenCalledTimes(1);
    expect(fundQueryMocks.insertFundTransactionsBulk.mock.calls[0][1]).toHaveLength(2);
    expect(ledgerMocks.emitTxBulk).toHaveBeenCalledTimes(1);
    expect(ledgerMocks.emitTxBulk.mock.calls[0][1]).toHaveLength(2);
  });

  it("flushes a committed bid when a later quote fails", async () => {
    const ids = [new ObjectId(), new ObjectId()];
    const provider = fund(ids);
    const { db } = facilityDb();
    orderMocks.placeFundShareBuyOrder
      .mockImplementationOnce(
        async (_db: Db, input: { ledgerSink: unknown[]; txSink: unknown[] }) => {
          input.ledgerSink.push({ type: "stock_order_escrow", amount: -50 });
          input.txSink.push({ kind: "public_float_buy", amountAnchor: 50 });
          return { ok: true, orderId: new ObjectId() };
        }
      )
      .mockRejectedValueOnce(new Error("bid failed"));
    orderMocks.placeFundShareSellOrder.mockResolvedValue({ ok: true, orderId: new ObjectId() });

    await expect(
      refreshEquityLiquidityFacility({
        db,
        turn: 59,
        enabled: true,
        funds: [provider],
        listings: ids.map(listing),
        totalListings: 10,
      })
    ).rejects.toThrow("bid failed");

    expect(ledgerMocks.emitTxBulk).toHaveBeenCalledTimes(1);
    expect(ledgerMocks.emitTxBulk.mock.calls[0][1]).toHaveLength(1);
    expect(fundQueryMocks.insertFundTransactionsBulk.mock.calls[0][1]).toHaveLength(1);
  });

  it("flushes escrow ledger rows if the bulk transaction insert fails", async () => {
    const corporationId = new ObjectId();
    const provider = fund([corporationId]);
    const { db } = facilityDb();
    orderMocks.placeFundShareBuyOrder.mockImplementation(
      async (_db: Db, input: { ledgerSink: unknown[]; txSink: unknown[] }) => {
        input.txSink.push({ kind: "public_float_buy", amountAnchor: 50 });
        input.ledgerSink.push({ type: "stock_order_escrow", amount: -50 });
        return { ok: true, orderId: new ObjectId() };
      }
    );
    orderMocks.placeFundShareSellOrder.mockResolvedValue({ ok: true, orderId: new ObjectId() });
    fundQueryMocks.insertFundTransactionsBulk.mockRejectedValueOnce(new Error("insert failed"));

    await expect(
      refreshEquityLiquidityFacility({
        db,
        turn: 59,
        enabled: true,
        funds: [provider],
        listings: [listing(corporationId)],
        totalListings: 10,
      })
    ).rejects.toThrow("insert failed");

    expect(ledgerMocks.emitTxBulk).toHaveBeenCalledTimes(1);
    expect(ledgerMocks.emitTxBulk.mock.calls[0][1]).toHaveLength(1);
  });

  it("cancels different funds concurrently while preserving each fund's order", async () => {
    const firstFundId = new ObjectId();
    const secondFundId = new ObjectId();
    const priorOrders = [
      { _id: new ObjectId(), placerFundId: firstFundId },
      { _id: new ObjectId(), placerFundId: firstFundId },
      { _id: new ObjectId(), placerFundId: secondFundId },
      { _id: new ObjectId(), placerFundId: secondFundId },
    ];
    const fundByOrder = new Map(
      priorOrders.map((order) => [order._id.toString(), order.placerFundId.toString()])
    );
    const activeByFund = new Map<string, number>();
    let activeFunds = 0;
    let peakActiveFunds = 0;
    orderMocks.cancelFundShareOrder.mockImplementation(async (_db: unknown, orderId: ObjectId) => {
      const fundId = fundByOrder.get(orderId.toString())!;
      const active = activeByFund.get(fundId) ?? 0;
      expect(active).toBe(0);
      activeByFund.set(fundId, active + 1);
      activeFunds++;
      peakActiveFunds = Math.max(peakActiveFunds, activeFunds);
      await new Promise((resolve) => setTimeout(resolve, 10));
      activeFunds--;
      activeByFund.set(fundId, 0);
    });
    const { db } = facilityDb(priorOrders);

    await refreshEquityLiquidityFacility({
      db,
      turn: 59,
      enabled: false,
      funds: [],
      listings: [],
      totalListings: 0,
    });

    expect(peakActiveFunds).toBe(2);
    expect(ledgerMocks.loadTxThresholds).toHaveBeenCalledTimes(1);
    expect(cadenceMocks.loadTurnLengthMinutes).toHaveBeenCalledTimes(1);
    expect(orderMocks.cancelFundShareOrder).toHaveBeenCalledWith(
      db,
      priorOrders[0]._id,
      59,
      expect.objectContaining({
        thresholds: expect.anything(),
        turnLengthMinutes: 60,
        ledgerSink: expect.any(Array),
      })
    );
    expect(orderMocks.cancelFundShareOrder.mock.calls.map((call) => call[1])).toEqual([
      priorOrders[0]._id,
      priorOrders[2]._id,
      priorOrders[1]._id,
      priorOrders[3]._id,
    ]);
  });

  it("cancels prior quotes and places none when disabled", async () => {
    const priorOrders = [{ _id: new ObjectId() }, { _id: new ObjectId() }];
    const { db, replaceOne } = facilityDb(priorOrders);

    const snapshot = await refreshEquityLiquidityFacility({
      db,
      turn: 60,
      enabled: false,
      funds: [],
      listings: [],
      totalListings: 0,
    });

    expect(orderMocks.cancelFundShareOrder).toHaveBeenCalledTimes(2);
    expect(orderMocks.placeFundShareBuyOrder).not.toHaveBeenCalled();
    expect(snapshot).toMatchObject({
      enabled: false,
      priorQuotesCancelled: 2,
      quotePairsPlaced: 0,
    });
    expect(replaceOne).toHaveBeenCalledWith({ turn: 60 }, snapshot, { upsert: true });
  });

  it("keeps a funded bid when the paired ask cannot be placed", async () => {
    const corporationId = new ObjectId();
    const provider = fund([corporationId]);
    const bidOrderId = new ObjectId();
    const { db } = facilityDb();
    orderMocks.placeFundShareBuyOrder.mockResolvedValue({ ok: true, orderId: bidOrderId });
    orderMocks.placeFundShareSellOrder.mockResolvedValue({ ok: false });

    const snapshot = await refreshEquityLiquidityFacility({
      db,
      turn: 61,
      enabled: true,
      funds: [provider],
      listings: [listing(corporationId)],
      totalListings: 10,
    });

    expect(orderMocks.cancelFundShareOrder).not.toHaveBeenCalledWith(db, bidOrderId);
    expect(ledgerMocks.loadTxThresholds).toHaveBeenCalledTimes(1);
    expect(cadenceMocks.loadTurnLengthMinutes).toHaveBeenCalledTimes(1);
    expect(orderMocks.placeFundShareBuyOrder).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ txSink: expect.any(Array), ledgerSink: expect.any(Array) })
    );
    expect(snapshot).toMatchObject({
      quotePairsPlanned: 1,
      quotePairsPlaced: 0,
      quotePairsFailed: 1,
      bidQuotesPlaced: 1,
      askQuotesPlaced: 0,
      bidDepthAnchor: 49_500,
      askDepthAnchor: 0,
    });
  });

  it("records executable depth and stress exposure for completed pairs", async () => {
    const corporationId = new ObjectId();
    const provider = fund([corporationId]);
    const { db } = facilityDb();
    orderMocks.placeFundShareBuyOrder.mockResolvedValue({ ok: true, orderId: new ObjectId() });
    orderMocks.placeFundShareSellOrder.mockResolvedValue({ ok: true, orderId: new ObjectId() });

    const snapshot = await refreshEquityLiquidityFacility({
      db,
      turn: 62,
      enabled: true,
      funds: [provider],
      listings: [listing(corporationId)],
      totalListings: 10,
    });

    expect(snapshot).toMatchObject({
      quotePairsPlanned: 1,
      quotePairsPlaced: 1,
      quotePairsFailed: 0,
      bidQuotesPlaced: 1,
      askQuotesPlaced: 1,
      bidDepthAnchor: 49_500,
      askDepthAnchor: 50_500,
      stressLossAtRiskAnchor: 5_000,
      participatingFunds: 1,
    });
  });
});

describe("facility quote chunks", () => {
  it("commits escrow and issuer fences across funds, then refunds the same escrow", async () => {
    const { placeFacilityQuoteChunk, cancelFacilityQuoteChunk } =
      await vi.importActual<typeof import("./fundShareOrders")>("./fundShareOrders");
    const { db, memory } = createTransactionalMemoryDb();
    const issuer = listing(new ObjectId()).corporation;
    const providers = [fund([issuer._id]), fund([issuer._id])];
    memory.seed("corporations", [issuer]);
    memory.seed("indexFunds", providers as unknown as Record<string, unknown>[]);
    const groups = providers.map((provider, i) => ({
      fundId: provider._id,
      placements: [
        {
          bid: {
            fund: provider,
            corp: issuer,
            shares: 2 + i,
            limitPriceLocal: 10,
            fxRate: 1,
            turn: 8,
          },
        },
      ],
    }));

    const refused = await placeFacilityQuoteChunk(
      db,
      [
        groups[0],
        {
          ...groups[1],
          placements: [
            {
              bid: {
                ...groups[1].placements[0].bid,
                corp: { ...issuer, liquidCurrencyCode: "CAD" },
              },
            },
          ],
        },
      ],
      { turnLengthMinutes: 60 }
    );
    expect(refused).toBeNull();
    expect(memory.collection("shareOrders").docs).toHaveLength(0);
    expect(memory.collection("indexFunds").docs.map((row) => row.cashAnchor)).toEqual([
      10_000_000, 10_000_000,
    ]);

    const placed = await placeFacilityQuoteChunk(db, groups, { turnLengthMinutes: 60 });
    expect(placed?.map((rows) => rows[0].bid?.ok)).toEqual([true, true]);
    expect(memory.collection("corporations").docs[0].shareMarketRevision).toBe(2);
    expect(memory.collection("indexFunds").docs.map((row) => row.cashAnchor)).toEqual([
      9_999_980, 9_999_970,
    ]);

    const cancellationGroups = providers.map((provider, i) => ({
      fund: provider,
      orderIds: [placed![i][0].bid!.orderId!],
    }));
    await cancelFacilityQuoteChunk(db, cancellationGroups, 8, { turnLengthMinutes: 60 });
    await cancelFacilityQuoteChunk(db, cancellationGroups, 8, { turnLengthMinutes: 60 });
    expect(memory.collection("shareOrders").docs.map((row) => row.status)).toEqual([
      "cancelled",
      "cancelled",
    ]);
    expect(memory.collection("indexFunds").docs.map((row) => row.cashAnchor)).toEqual([
      10_000_000, 10_000_000,
    ]);
  });
});

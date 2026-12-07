import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import type { EquityMarketPool } from "@/lib/db/types";
import type { SettlementFund } from "./fundFloatSettlement";
import { emitTxBulk } from "@/lib/financialTxLog/emit";
import {
  planProportionalHoldingsSale,
  sellFundHoldingsForRedemptionCash,
} from "./fundRedemptionLiquidity";

vi.mock("@/lib/financialTxLog/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/financialTxLog/emit")>()),
  emitTxBulk: vi.fn().mockResolvedValue(undefined),
}));

describe("planProportionalHoldingsSale", () => {
  const corpA = new ObjectId();
  const corpB = new ObjectId();

  it("returns empty when no cash is needed", () => {
    expect(
      planProportionalHoldingsSale(
        [{ corporationId: corpA, shares: 100, pricePerShareAnchor: 10 }],
        0
      )
    ).toEqual([]);
  });

  it("sells all holdings when cash need exceeds portfolio value", () => {
    expect(
      planProportionalHoldingsSale(
        [
          { corporationId: corpA, shares: 10, pricePerShareAnchor: 100 },
          { corporationId: corpB, shares: 5, pricePerShareAnchor: 20 },
        ],
        2000
      )
    ).toEqual([
      {
        corporationId: corpA,
        shares: 10,
        pricePerShareAnchor: 100,
        sharesToSell: 10,
        proceedsAnchor: 1000,
      },
      {
        corporationId: corpB,
        shares: 5,
        pricePerShareAnchor: 20,
        sharesToSell: 5,
        proceedsAnchor: 100,
      },
    ]);
  });

  it("allocates sales proportionally by holding value", () => {
    const plan = planProportionalHoldingsSale(
      [
        { corporationId: corpA, shares: 100, pricePerShareAnchor: 10 },
        { corporationId: corpB, shares: 50, pricePerShareAnchor: 10 },
      ],
      750
    );

    const totalProceeds = plan.reduce((sum, row) => sum + row.proceedsAnchor, 0);
    expect(totalProceeds).toBeGreaterThanOrEqual(500);
    expect(totalProceeds).toBeLessThanOrEqual(750);
    expect(plan.find((p) => p.corporationId.equals(corpA))?.sharesToSell).toBeGreaterThan(
      plan.find((p) => p.corporationId.equals(corpB))?.sharesToSell ?? 0
    );
  });
});

it("liquidates two queued equity holdings with one guarded debit to their shared pool", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  const fundId = new ObjectId();
  const corps = [new ObjectId(), new ObjectId()].map((_id) => ({
    _id,
    name: "Issuer",
    sharePrice: 100,
    countryId: "US" as const,
    publicFloat: 90,
    totalShares: 100,
    shareholders: [{ fundId, shares: 10, avgCostPerShare: 100 }],
  }));
  const fund = {
    _id: fundId,
    name: "Fund",
    anchorCurrencyCode: "USD",
    cashAnchor: 0,
    holdings: corps.map(({ _id }) => ({ corporationId: _id, shares: 10 })),
  } as SettlementFund;
  const pool: EquityMarketPool = {
    _id: "USD",
    cashLocal: 50_000,
    targetCashLocal: 50_000,
    lifetime: {},
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  memory.seed("corporations", corps);
  memory.seed("indexFunds", [{ ...fund }]);
  memory.seed("equityMarketPools", [{ ...pool }]);
  const debits = vi.spyOn(memory.collection("equityMarketPools"), "bulkWrite");
  const released = vi.spyOn(memory.collection("corporations"), "bulkWrite");

  const result = await sellFundHoldingsForRedemptionCash(db, fund, 5000, {
    corps,
    equityPools: new Map([["USD", pool]]),
    fxByCurrency: new Map([["USD", 1]]),
    audit: { thresholds: {}, turnLength: 60, ledgerTurn: 7, shadow: false, auditEnabled: false },
    turn: 7,
    batchQueuedSales: true,
  });

  expect(result).toMatchObject({ sharesSold: 20, salesExecuted: 2 });
  expect(result.cashRaisedAnchor).toBeGreaterThan(0);
  expect(debits).toHaveBeenCalledOnce();
  expect(released).toHaveBeenCalledOnce();
  expect(memory.collection("corporations").docs.map((row) => row.publicFloat)).toEqual([100, 100]);
  expect(memory.collection("indexFunds").docs[0]).toMatchObject({
    holdings: [],
    cashAnchor: result.cashRaisedAnchor,
    floatSettlementGeneration: 2,
  });
  expect(memory.collection("indexFundTransactions").docs).toHaveLength(2);
  expect(memory.collection("shareTradeHistory").docs).toHaveLength(2);
  expect(emitTxBulk).toHaveBeenCalledWith(
    expect.anything(),
    expect.arrayContaining([expect.objectContaining({ type: "stock_trade_sell" })]),
    {},
    expect.objectContaining({ turnLengthMinutes: 60 })
  );
});

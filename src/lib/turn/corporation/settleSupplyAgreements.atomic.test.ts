import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { lastTurnSupplyAgreementCash } from "@/lib/corporations/supplyAgreementCash";
import { supplyAgreementsCollection } from "@/lib/db/repositories/supplyAgreements";
import { settleSupplyAgreements, resumePendingSupplyProjections } from "./settleSupplyAgreements";
import { pendingSupplyCashPlans } from "./supplyAgreementPlan";
import type { CorporationLookups } from "./types";
vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTxBulk: vi.fn(async (db: Db, rows: Record<string, unknown>[]) => {
    await db
      .collection("financialTxLog")
      .insertMany(rows.map((row) => ({ ...row, _id: new ObjectId() })));
  }),
}));
vi.mock("@/lib/notifications", () => ({ createNotifications: vi.fn(async () => {}) }));
function fixture() {
  const fixture = createTransactionalMemoryDb(),
    supplierId = new ObjectId(),
    buyerId = new ObjectId(),
    agreementId = new ObjectId();
  const supplier = {
    _id: supplierId,
    name: "Supplier",
    countryId: "US",
    liquidCurrencyCode: "USD",
    liquidCapital: 100000,
  };
  const buyer = {
    _id: buyerId,
    name: "Buyer",
    countryId: "CA",
    liquidCurrencyCode: "CAD",
    liquidCapital: 200000,
  };
  fixture.memory.seed("gameState", [{ _id: "current", currentTurn: 5 }]);
  fixture.memory.seed("corporations", [supplier, buyer]);
  fixture.memory.seed("supplyAgreements", [
    { _id: agreementId, supplierCorpId: supplierId, buyerCorpId: buyerId },
  ]);
  const lookups = {
    eraUnitScale: 1,
    exchangeRatesByCurrency: new Map([
      ["USD", 1],
      ["CAD", 2],
    ]),
    corpById: new Map([
      [supplierId.toString(), supplier],
      [buyerId.toString(), buyer],
    ]),
  } as unknown as CorporationLookups;
  const args = {
    db: fixture.db,
    lookups,
    agreements: [
      {
        agreementId: agreementId.toString(),
        supplierCorpId: supplierId.toString(),
        buyerCorpId: buyerId.toString(),
        commodity: "food" as const,
        volumeCap: 1000,
        pricePremium: 0.1,
      },
    ],
    contractSettlementByCorp: new Map([
      [supplierId.toString(), new Map([["food" as const, 1000]])],
    ]),
    priceRatioByCommodity: new Map([["food" as const, 1]]),
    turn: 5,
    now: new Date(0),
    thresholds: {} as never,
  };
  return { ...fixture, args, buyerId, supplierId, agreementId };
}
describe("supply agreement cash recovery", () => {
  it.each([
    { name: "the native cash boundary", cash: 1.55, premium: 0.1, paidLocal: 1.55 },
    { name: "a non-finite payer balance", cash: NaN, premium: 0.1, paidLocal: 0 },
    { name: "a negative recipient balance", cash: -1_000_000, premium: -0.1, paidLocal: 0 },
    { name: "an unrepresentable credit", cash: 1e30, premium: -0.1, paidLocal: 0 },
  ])("reconciles independent cash legs at $name", async ({ cash, premium, paidLocal }) => {
    const { memory, args, buyerId, supplierId } = fixture();
    const distressedId = new ObjectId();
    const agreementId = new ObjectId();
    const distressed = {
      ...args.lookups.corpById.get(buyerId.toString())!,
      _id: distressedId,
      name: "Distressed",
      liquidCapital: 200000,
    };
    args.lookups.corpById.set(distressedId.toString(), distressed);
    await memory.collection("corporations").insertOne({ ...distressed, liquidCapital: cash });
    await memory
      .collection("supplyAgreements")
      .insertOne({ _id: agreementId, supplierCorpId: supplierId, buyerCorpId: distressedId });
    args.agreements.unshift({
      ...args.agreements[0]!,
      agreementId: agreementId.toString(),
      buyerCorpId: distressedId.toString(),
      pricePremium: premium,
    });
    args.contractSettlementByCorp.get(supplierId.toString())!.set("food", 2000);
    args.lookups.exchangeRatesByCurrency.set("CAD", 1.5);

    const result = await settleSupplyAgreements(args);

    const [seller, buyer, other] = memory.collection("corporations").docs;
    const rows = memory.collection("financialTxLog").docs;
    expect(result.settledCount).toBe(paidLocal > 0 ? 2 : 1);
    expect(rows).toHaveLength(result.settledCount * 2);
    const validPayment = result.deliveries[1]!.supplierCashDeltaLocal!;
    expect(validPayment).toBeGreaterThan(0);
    expect(other.liquidCapital).toBe(cash - paidLocal);
    expect(Number(seller.liquidCapital) - 100000).toBeCloseTo(validPayment + paidLocal / 1.5, 8);
    expect((200000 - Number(buyer.liquidCapital)) / 1.5).toBeCloseTo(validPayment, 8);
    expect(result.deliveries[0]!.unpaidSettlementAnchor).toBeCloseTo(
      validPayment - paidLocal / 1.5
    );
    expect(memory.collection("supplyAgreements").docs[1]).toMatchObject({
      lastDeliveryTurn: 5,
      lastDeliveredUnits: 1000,
      lastBuyerCashDelta: paidLocal === 0 ? 0 : -paidLocal,
      lastSupplierCashDelta: paidLocal / 1.5,
    });
    const agreementIds = args.agreements.map((agreement) => new ObjectId(agreement.agreementId));
    const projectedAgreements = await supplyAgreementsCollection(args.db)
      .find({ _id: { $in: agreementIds } })
      .toArray();
    const sellerCash = lastTurnSupplyAgreementCash({
      corpId: supplierId.toString(),
      turn: 5,
      agreements: projectedAgreements,
    });
    expect(sellerCash.netLocal).toBeCloseTo(Number(seller.liquidCapital) - 100000, 8);
    expect(
      lastTurnSupplyAgreementCash({
        corpId: distressedId.toString(),
        turn: 5,
        agreements: projectedAgreements,
      })
    ).toEqual({
      netLocal: paidLocal === 0 ? 0 : -paidLocal,
      unpaidAnchor: result.deliveries[0]!.unpaidSettlementAnchor,
    });
    const receiptTotal = rows.reduce(
      (sum, row) => sum + Number(row.amount) / (row.currencyCode === "CAD" ? 1.5 : 1),
      0
    );
    expect(receiptTotal).toBeCloseTo(0, 8);
  });

  it("replays a fully settled turn without charging or crediting either party again", async () => {
    const { memory, args } = fixture();
    const initial = await settleSupplyAgreements(args);
    const balances = memory.collection("corporations").docs.map((row) => row.liquidCapital);
    const delivery = { ...memory.collection("supplyAgreements").docs[0] };
    const receipts = memory.collection("financialTxLog").docs.slice();
    expect(initial.settledCount).toBe(1);
    expect(receipts).toHaveLength(2);
    expect(balances[0]).toBeGreaterThan(100000);
    expect(balances[1]).toBeLessThan(200000);
    expect(await pendingSupplyCashPlans(args.db)).toEqual([]);

    args.agreements[0]!.pricePremium = 0.2;
    const retry = await settleSupplyAgreements(args);

    expect(retry).toEqual(initial);
    expect(memory.collection("corporations").docs.map((row) => row.liquidCapital)).toEqual(
      balances
    );
    expect(memory.collection("supplyAgreements").docs).toEqual([delivery]);
    expect(memory.collection("financialTxLog").docs).toEqual(receipts);
  });

  it("rolls back cash and the frozen plan if the cash receipt acknowledgement is lost", async () => {
    const { memory, args } = fixture();
    const fault = withInjectedCrash(memory, {
      collection: "bankMoneyMoves",
      op: "insertOne",
      onCall: 1,
      afterWrite: true,
      matches: (args) => (args[0] as { phase?: string }).phase === "supply-agreement-cash",
    });
    await expect(settleSupplyAgreements({ ...args, db: fault.db })).rejects.toThrow();
    expect(fault.crashed).toBe(true);
    expect(memory.collection("corporations").docs.map((row) => row.liquidCapital)).toEqual([
      100000, 200000,
    ]);
    expect(memory.collection("bankMoneyMoves").docs).toHaveLength(0);
    expect((await settleSupplyAgreements({ ...args, db: fault.db })).settledCount).toBe(1);
    const [seller, buyer] = memory.collection("corporations").docs;
    expect(Number(seller.liquidCapital) + Number(buyer.liquidCapital) / 2).toBeCloseTo(200000, 8);
    expect(memory.collection("financialTxLog").docs).toHaveLength(2);
  });
  it.each(["delivery", "receipt"])(
    "replays an interrupted %s without moving cash again or using changed quotes",
    async (boundary) => {
      const { memory, args, buyerId, agreementId } = fixture();
      const fault = withInjectedCrash(
        memory,
        boundary === "delivery"
          ? { collection: "supplyAgreements", op: "bulkWrite", onCall: 1, afterWrite: true }
          : { collection: "financialTxLog", op: "insertMany", onCall: 1, afterWrite: true }
      );
      await expect(settleSupplyAgreements({ ...args, db: fault.db })).rejects.toThrow();
      expect(fault.crashed).toBe(true);
      const before = memory.collection("corporations").docs.map((row) => Number(row.liquidCapital));
      expect(before[0]).toBeGreaterThan(100000);
      expect(memory.collection("financialTxLog").docs).toHaveLength(0);
      await memory
        .collection("corporations")
        .updateOne({ _id: buyerId }, { $inc: { liquidCapital: 50 } });
      args.lookups.exchangeRatesByCurrency.set("CAD", 20);
      const result = await settleSupplyAgreements({ ...args, db: fault.db });
      expect(result.settledCount).toBe(1);
      expect(
        memory.collection("corporations").docs.map((row) => Number(row.liquidCapital))
      ).toEqual([before[0], before[1] + 50]);
      expect(args.lookups.corpById.get(buyerId.toString())?.liquidCapital).toBe(before[1] + 50);
      expect(memory.collection("financialTxLog").docs).toHaveLength(2);
      expect(await pendingSupplyCashPlans(fault.db)).toEqual([]);
      expect(memory.collection("supplyAgreements").docs[0]).toMatchObject({
        _id: agreementId,
        lastDeliveryTurn: 5,
        lastDeliveredUnits: 1000,
      });
    }
  );
  it("recovers receipts on a later turn without recomputing or paying an inactive agreement again", async () => {
    const { memory, args } = fixture();
    const fault = withInjectedCrash(memory, {
      collection: "supplyAgreements",
      op: "bulkWrite",
      onCall: 1,
      afterWrite: true,
    });
    await expect(settleSupplyAgreements({ ...args, db: fault.db })).rejects.toThrow();
    expect(fault.crashed).toBe(true);
    const balances = memory.collection("corporations").docs.map((row) => row.liquidCapital);
    memory.collection("gameState").docs[0].currentTurn = 6;
    await resumePendingSupplyProjections(fault.db, {} as never, new Date());
    expect(memory.collection("corporations").docs.map((row) => row.liquidCapital)).toEqual(
      balances
    );
    expect(memory.collection("financialTxLog").docs).toHaveLength(2);
    expect(memory.collection("financialTxLog").docs.every((row) => row.turn === 5)).toBe(true);
  });
});

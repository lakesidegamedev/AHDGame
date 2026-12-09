import { MongoClient, ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import type { Corporation } from "@/lib/db/types";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  createMediaProductAdvertisingObligation,
  settleMediaProductAdvertisingObligations,
} from "@/lib/products/mediaProductAdvertisingSettlement";
import { productAdvertisingDenominationWitness } from "@/lib/products/rules/productAdvertising";
import type { CorpSnapshot } from "./types";
import { applyOperatingCashThenDevelopmentCash } from "./manufacturingDevelopmentCashSettlement";

describe("manufacturing development cash settlement", () => {
  it.each([0, 2])(
    "witnesses only a funded guarded receipt without duplicate cash at journal stage %s",
    async (stage) => {
      const memory = createInMemoryDb();
      const paid = corporation(new ObjectId()),
        refused = corporation(new ObjectId());
      memory.seed("corporations", [
        { ...paid, liquidCapital: 1_000 },
        { ...refused, liquidCapital: 100 },
      ]);
      const args = {
        db: memory as unknown as Db,
        operations: [
          developmentDebit(paid._id, 250, "paid"),
          developmentDebit(refused._id, 250, "refused"),
        ],
        turn: 5,
        corporations: [paid, refused],
        snapshots: [snapshot(paid._id, 1_000), snapshot(refused._id, 100)],
        exchangeRatesByCurrency: new Map<import("@/lib/constants/currencies").CurrencyCode, number>(
          [["USD", 1]]
        ),
        bondsByCorpId: new Map(),
        sectorsByCorp: new Map(),
        journal: { db: memory as unknown as Db, stage, turn: 5, worldEpoch: "cash-test" },
        applyOperatingCashWrites: async () => undefined,
      };
      if (stage === 2) {
        vi.stubEnv("AHD_CORP_TURN_FAULT", "developmentCash@0:throw");
        try {
          await expect(applyOperatingCashThenDevelopmentCash(args)).rejects.toThrow(
            "rehearsal fault at developmentCash@0"
          );
          expect(memory.collection("corporations").docs.map((row) => row.liquidCapital)).toEqual([
            750, 100,
          ]);
          expect(memory.collection("ledgerEntries").docs).toHaveLength(0);
        } finally {
          vi.unstubAllEnvs();
        }
      }
      await applyOperatingCashThenDevelopmentCash(args);
      await applyOperatingCashThenDevelopmentCash(args);
      expect(memory.collection("corporations").docs.map((row) => row.liquidCapital)).toEqual([
        750, 100,
      ]);
      const entries = memory.collection("ledgerEntries").docs;
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        turn: 5,
        legs: [{ account: `corporation:${paid._id}:USD`, amount: -250 }, { amount: 250 }],
      });
    }
  );
  it("runs after operating cash and snapshots only the actual live balance and receipt", async () => {
    const paidId = new ObjectId();
    const refusedId = new ObjectId();
    const paidCorp = corporation(paidId);
    const refusedCorp = corporation(refusedId);
    const events: string[] = [];
    const developmentOps: AnyBulkWriteOperation<Corporation>[] = [
      { updateOne: { filter: { _id: paidId }, update: { $inc: { liquidCapital: -250 } } } },
      { updateOne: { filter: { _id: refusedId }, update: { $inc: { liquidCapital: -250 } } } },
    ];
    const rows = [
      {
        _id: paidId,
        liquidCapital: 750,
        manufacturingProductDevelopmentPaidTurnV2: 5,
        manufacturingProductDevelopmentReceiptV2: {
          projectId: "project-paid",
          turn: 5,
          amountAnchor: 250,
        },
      },
      { _id: refusedId, liquidCapital: 1_000 },
    ];
    const bulkWrite = vi.fn(async (operations: AnyBulkWriteOperation<Corporation>[]) => {
      const update = "updateOne" in operations[0] ? operations[0].updateOne.update : {};
      events.push("$inc" in update ? "development-debit" : "credit-snapshot");
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    });
    const find = vi.fn(() => {
      events.push("cash-and-receipt-read");
      return { toArray: async () => rows };
    });
    const ledgerWrite = vi
      .fn<(operations: unknown[]) => Promise<{ acknowledged: boolean }>>()
      .mockResolvedValue({ acknowledged: true });
    const db = {
      collection: (name: string) =>
        name === "ledgerEntries" ? { bulkWrite: ledgerWrite } : { bulkWrite, find },
    } as unknown as Db;
    const snapshots = [snapshot(paidId, 1_000), snapshot(refusedId, 1_000)];

    const result = await applyOperatingCashThenDevelopmentCash({
      db,
      operations: developmentOps,
      turn: 5,
      corporations: [paidCorp, refusedCorp],
      snapshots,
      exchangeRatesByCurrency: new Map([["USD", 1]]),
      bondsByCorpId: new Map(),
      sectorsByCorp: new Map(),
      applyOperatingCashWrites: async () => {
        events.push("operating-p-and-l");
      },
    });

    expect(events).toEqual([
      "operating-p-and-l",
      "development-debit",
      "cash-and-receipt-read",
      "credit-snapshot",
    ]);
    expect(bulkWrite).toHaveBeenNthCalledWith(1, developmentOps, {
      ordered: false,
    });
    expect(result).toEqual({ paidReceipts: 1, paidAmountAnchor: 250 });
    expect(ledgerWrite).toHaveBeenCalledTimes(1);
    expect(ledgerWrite.mock.calls[0]?.[0]).toMatchObject([
      {
        updateOne: {
          upsert: true,
          update: {
            $setOnInsert: {
              legs: expect.arrayContaining([
                expect.objectContaining({
                  account: `corporation:${paidId}:USD`,
                  amount: -250,
                  role: "primary",
                }),
              ]),
            },
          },
        },
      },
    ]);
    expect(snapshots.map((item) => item.liquidCapital)).toEqual([750, 1_000]);
    expect(snapshots.map((item) => item.liquidCapitalAnchorAfterIncome)).toEqual([750, 1_000]);
  });

  it("refreshes seller cash snapshots when retry resumes an already published ad receipt", async () => {
    const buyerId = new ObjectId();
    const sellerId = new ObjectId();
    const buyer = corporation(buyerId);
    const seller = corporation(sellerId);
    const obligation = createMediaProductAdvertisingObligation({
      buyerCorporationId: buyerId.toHexString(),
      projectId: "media-title-snapshot",
      turn: 5,
      amountAnchor: 10,
      buyerCurrencyCode: "USD",
      buyerLocalPerAnchor: 1,
      buyerDenomination: productAdvertisingDenominationWitness(buyer),
      sellers: [
        {
          corporationId: sellerId.toHexString(),
          deliveredValueAnchor: 10,
          currencyCode: "USD",
          localPerAnchor: 1,
          ...productAdvertisingDenominationWitness(seller),
        },
      ],
    });
    expect(obligation).not.toBeNull();
    const db = createInMemoryDb();
    db.seed("corporations", [
      { ...buyer, liquidCapital: 100, mediaProductAdvertisingObligationsV1: [obligation] },
      { ...seller, liquidCapital: 50 },
    ]);

    // Simulate completion of both cash legs and receipt projection followed by
    // a process crash before the turn refreshes its in-memory snapshots.
    await settleMediaProductAdvertisingObligations(db as never, [buyerId], 5);
    const snapshots = [snapshot(buyerId, 100), snapshot(sellerId, 50)];

    const result = await applyOperatingCashThenDevelopmentCash({
      db: db as never,
      operations: [],
      turn: 5,
      corporations: [buyer, seller],
      snapshots,
      exchangeRatesByCurrency: new Map([["USD", 1]]),
      bondsByCorpId: new Map(),
      sectorsByCorp: new Map(),
      mediaProductSlatesEnabled: true,
      applyOperatingCashWrites: async () => undefined,
    });

    expect(result).toEqual({ paidReceipts: 0, paidAmountAnchor: 0 });
    expect(snapshots.map((item) => item.liquidCapital)).toEqual([90, 60]);
    expect((await db.collection("corporations").findOne({ _id: buyerId }))?.liquidCapital).toBe(90);
    expect((await db.collection("corporations").findOne({ _id: sellerId }))?.liquidCapital).toBe(
      60
    );
  });

  it("settles an obligation pushed after the projected corporation snapshot", async () => {
    const buyerId = new ObjectId();
    const sellerId = new ObjectId();
    const buyer = corporation(buyerId);
    const seller = corporation(sellerId);
    const obligation = createMediaProductAdvertisingObligation({
      buyerCorporationId: buyerId.toHexString(),
      projectId: "same-turn-ad",
      turn: 5,
      amountAnchor: 10,
      buyerCurrencyCode: "USD",
      buyerLocalPerAnchor: 1,
      buyerDenomination: productAdvertisingDenominationWitness(buyer),
      sellers: [
        {
          corporationId: sellerId.toHexString(),
          deliveredValueAnchor: 10,
          currencyCode: "USD",
          localPerAnchor: 1,
          ...productAdvertisingDenominationWitness(seller),
        },
      ],
    });
    expect(obligation).not.toBeNull();
    const db = createInMemoryDb();
    db.seed("corporations", [{ ...buyer }, { ...seller }]);
    const result = await applyOperatingCashThenDevelopmentCash({
      db: db as never,
      operations: [],
      turn: 5,
      corporations: [buyer, seller],
      corpById: new Map([
        [buyerId.toHexString(), buyer],
        [sellerId.toHexString(), seller],
      ]),
      snapshots: [snapshot(buyerId, 1000), snapshot(sellerId, 1000)],
      exchangeRatesByCurrency: new Map([["USD", 1]]),
      bondsByCorpId: new Map(),
      sectorsByCorp: new Map(),
      mediaProductSlatesEnabled: true,
      advertisingFieldsProjected: true,
      mediaAdvertisingPushedBuyerIds: [buyerId.toHexString()],
      applyOperatingCashWrites: async () => {
        await db
          .collection("corporations")
          .updateOne(
            { _id: buyerId },
            { $push: { mediaProductAdvertisingObligationsV1: obligation! } }
          );
      },
    });
    expect(result).toEqual({ paidReceipts: 0, paidAmountAnchor: 0 });
    expect((await db.collection("corporations").findOne({ _id: buyerId }))?.liquidCapital).toBe(
      990
    );
    expect((await db.collection("corporations").findOne({ _id: sellerId }))?.liquidCapital).toBe(
      1010
    );
  });

  const mongoUri = process.env.AHD_PRODUCT_DEVELOPMENT_MONGO_TEST_URI;
  it.skipIf(!mongoUri)(
    "guards a concurrent cash loss and a retry after development receipt consumption in Mongo",
    async () => {
      const client = new MongoClient(mongoUri!);
      await client.connect();
      const db = client.db(`product_development_cash_${new ObjectId().toString()}`);
      const insufficientId = new ObjectId();
      const fundedId = new ObjectId();
      const insufficientCorp = corporation(insufficientId);
      const fundedCorp = corporation(fundedId);
      const collection = db.collection<Corporation>("corporations");
      const operations = [
        developmentDebit(insufficientId, 250, "project-insufficient"),
        developmentDebit(fundedId, 250, "project-funded"),
      ];
      try {
        await collection.insertMany([
          {
            ...insufficientCorp,
            liquidCapital: 1_000,
            operatingCashArrearsByCurrency: { USD: 0 },
          },
          { ...fundedCorp, liquidCapital: 1_000 },
        ]);

        const firstSnapshots = [snapshot(insufficientId, 1_000), snapshot(fundedId, 1_000)];
        const first = await applyOperatingCashThenDevelopmentCash({
          db,
          operations,
          turn: 5,
          corporations: [insufficientCorp, fundedCorp],
          snapshots: firstSnapshots,
          exchangeRatesByCurrency: new Map([["USD", 1]]),
          bondsByCorpId: new Map(),
          sectorsByCorp: new Map(),
          applyOperatingCashWrites: async () => {
            await collection.updateOne(
              { _id: insufficientId },
              {
                $set: {
                  liquidCapital: -50,
                  operatingCashArrearsByCurrency: { USD: 50 },
                },
              }
            );
          },
        });

        expect(first).toEqual({ paidReceipts: 1, paidAmountAnchor: 250 });
        expect(firstSnapshots.map((item) => item.liquidCapital)).toEqual([-50, 750]);
        expect(
          await collection.findOne({
            _id: insufficientId,
            manufacturingProductDevelopmentReceiptV2: { $exists: true },
          })
        ).toBeNull();
        // Simulate a crash after the durable receipt was consumed. The per-turn
        // stamp still rejects a duplicate debit when the same request is retried.
        await collection.updateOne(
          { _id: fundedId },
          { $unset: { manufacturingProductDevelopmentReceiptV2: "" } }
        );
        const retrySnapshots = [snapshot(insufficientId, -50), snapshot(fundedId, 750)];
        const retry = await applyOperatingCashThenDevelopmentCash({
          db,
          operations: [operations[1]],
          turn: 5,
          corporations: [fundedCorp],
          snapshots: [retrySnapshots[1]],
          exchangeRatesByCurrency: new Map([["USD", 1]]),
          bondsByCorpId: new Map(),
          sectorsByCorp: new Map(),
          applyOperatingCashWrites: async () => undefined,
        });
        expect(retry).toEqual({ paidReceipts: 0, paidAmountAnchor: 0 });
        expect(retrySnapshots[1].liquidCapital).toBe(750);
        expect((await collection.findOne({ _id: fundedId }))?.liquidCapital).toBe(750);
      } finally {
        await db.dropDatabase();
        await client.close();
      }
    },
    20_000
  );
});

function corporation(_id: ObjectId): Corporation {
  return {
    _id,
    name: "Cash test corporation",
    type: "manufacturing",
    countryId: "US",
    liquidCapital: 1_000,
    liquidCurrencyCode: "USD",
    isPrivate: true,
    totalShares: 1_000,
    shareholders: [],
  } as unknown as Corporation;
}

function snapshot(corpId: ObjectId, cash: number): CorpSnapshot {
  return {
    corpId,
    income: 0,
    sectorNPV: 10_000,
    liquidCapital: cash,
    liquidCapitalAnchorAfterIncome: cash,
    creditComposite: 50,
    creditRating: "BB",
  } as CorpSnapshot;
}

function developmentDebit(
  corporationId: ObjectId,
  amount: number,
  projectId: string
): AnyBulkWriteOperation<Corporation> {
  return {
    updateOne: {
      filter: {
        _id: corporationId,
        manufacturingProductDevelopmentPaidTurnV2: { $ne: 5 },
        manufacturingProductDevelopmentReceiptV2: { $exists: false },
        $expr: { $gte: [{ $ifNull: ["$liquidCapital", 0] }, amount] },
      },
      update: {
        $inc: { liquidCapital: -amount },
        $set: {
          manufacturingProductDevelopmentPaidTurnV2: 5,
          manufacturingProductDevelopmentReceiptV2: { projectId, turn: 5, amountAnchor: amount },
        },
      },
    },
  };
}

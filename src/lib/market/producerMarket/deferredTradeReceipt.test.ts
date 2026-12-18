import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { loadCompanySupplyChain } from "@/lib/corporations/supplyChain/query";
import {
  PRODUCER_RECEIPT_RETENTION_TURNS,
  extractReceiptChunkIds,
  pruneProducerReceipts,
} from "@/lib/retention/producerReceiptPrune";
import { decodeReceipt, encodeReceipt, stageReceiptChunks } from "./receiptStorage";
import { settleProducerTurn } from "./settlement";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

const corporationId = "aaaaaaaaaaaaaaaaaaaaaaaa";
const sectorId = "bbbbbbbbbbbbbbbbbbbbbbbb";
const walletId = JSON.stringify(["example", "households", "US", "US_CA", "USD"]);

function createFixture(turn = 1) {
  const memory = createInMemoryDb();
  memory.seed("gameState", [
    {
      _id: "current",
      worldEpochId: "example",
      currentTurn: turn,
      isActive: true,
      processingKind: "turn",
      isProcessing: true,
      processingTargetTurn: turn,
    },
  ]);
  memory.seed("corporations", [
    {
      _id: new ObjectId(corporationId),
      name: "Example Corp",
      sequentialId: 1,
      liquidCapital: 1000,
      producerPayables: { worldEpoch: "example", turn: turn - 1, claims: [] },
      liquidCurrencyCode: "USD",
      countryId: "US",
      userId: new ObjectId("cccccccccccccccccccccccc"),
    },
  ]);
  memory.seed("corporateSectors", [
    {
      _id: new ObjectId(sectorId),
      corporationId: new ObjectId(corporationId),
      sectorType: "manufacturing",
      countryId: "US",
      stateId: "US_CA",
      pricingPosture: 0.2,
      capitalStock: 100,
      capacityBookAnchor: 100,
      buildQueue: [],
      producerCapacity: { worldEpoch: "example", turn: turn - 1 },
      producerInventory: { worldEpoch: "example", turn: turn - 1, inputStock: [], outputStock: [] },
    },
  ]);
  memory.seed("states", [{ _id: "US_CA", name: "California" }]);
  memory.seed("producerEconomyAccounts", [
    {
      _id: walletId,
      worldEpoch: "example",
      cash: 100,
      currency: "USD",
      kind: "households",
      countryId: "US",
      stateId: "US_CA",
    },
    {
      _id: "operating",
      worldEpoch: "example",
      cash: 0,
      currency: "USD",
      kind: "operatingPayee",
      countryId: "US",
    },
  ]);
  return { memory, db: memory as unknown as Db };
}

describe("deferred trade receipt archival", () => {
  it("strips heavy tradeReceipt synchronously, writes tradeReceiptPayload post-settlement, and hydrates supply chain", async () => {
    const { memory, db } = createFixture(1);
    const deferred: { label: string; run: () => Promise<void> }[] = [];

    const result = await settleProducerTurn(db, {
      worldEpoch: "example",
      deferTradeReceiptArchival: true,
      defer: (label, run) => {
        deferred.push({ label, run });
      },
      production: {
        turn: 1,
        accounts: [
          { id: corporationId, cash: 1000 },
          { id: walletId, cash: 100 },
          { id: "operating", cash: 0 },
        ],
        externalOffers: [
          {
            id: "ext-offer-1",
            accountId: "operating",
            commodity: "iron",
            book: "world",
            units: 1,
            unitPrice: 1,
          },
        ],
        externalOrders: [],
        producers: [
          {
            id: sectorId,
            accountId: corporationId,
            activeFraction: 1,
            outputMultiplier: 1,
            inputs: [],
            outputs: [
              {
                commodity: "food",
                book: "world",
                unitsPerOutput: 1,
                policy: { kind: "manual", unitPrice: 3 },
                referenceUnitPrice: 3,
                storable: true,
              },
            ],
            labourCost: 10,
            otherOperatingCost: 5,
            labourRecipientAccountId: walletId,
            operatingRecipientAccountId: "operating",
            inputStock: [],
            outputStock: [],
          },
        ],
        households: [
          {
            accountId: walletId,
            spendFraction: 1,
            products: [{ commodity: "food", book: "world", maximumUnitPrice: 3, weight: 1 }],
          },
        ],
      },
      bindings: [
        {
          kind: "corporation",
          accountId: corporationId,
          corporationId,
          currency: "USD",
          localPerAnchor: 1,
          openingCashLocal: 1000,
        },
        {
          kind: "economyAccount",
          accountId: walletId,
          economyAccountId: walletId,
          currency: "USD",
          localPerAnchor: 1,
          openingCashLocal: 100,
        },
        {
          kind: "economyAccount",
          accountId: "operating",
          economyAccountId: "operating",
          currency: "USD",
          localPerAnchor: 1,
          openingCashLocal: 0,
        },
      ],
      targets: [
        {
          producerId: sectorId,
          sectorId,
          corporationId,
          capacity: {
            completedTurn: 0,
            ownedDailyUnits: 100,
            paidBookAnchor: 100,
            buildQueue: [],
          },
          operatingRecipeRatio: 1,
          recessionCapacityFactor: 1,
          plantType: { sectorType: "manufacturing" },
        },
      ],
    });

    expect(result.tradeReceipt.fills.length).toBeGreaterThan(0);
    expect(deferred).toHaveLength(1);
    expect(deferred[0].label).toBe("producerReceipt.archiveTradeReceipt");

    const turnRow = memory.collection("producerEconomyTurns").docs[0] as {
      _id: string;
      status: string;
      digest: string;
      payload: string;
      tradeReceiptPayload?: string;
      tradeReceiptDigest?: string;
    };
    expect(turnRow.status).toBe("settled");
    expect(turnRow.tradeReceiptPayload).toBeUndefined();

    const syncFrozen = (await decodeReceipt(db, turnRow)) as {
      request: { externalOffers?: unknown[]; externalOrders?: unknown[] };
      result: {
        tradeReceipt: {
          turn: number;
          offers: unknown[];
          orders: unknown[];
          fills: unknown[];
          tradeCount: number;
        };
      };
      bindings: unknown[];
      targets: unknown[];
    };
    expect(syncFrozen.request.externalOffers).toEqual([]);
    expect(syncFrozen.request.externalOrders).toEqual([]);
    expect(syncFrozen.result.tradeReceipt.offers).toEqual([]);
    expect(syncFrozen.result.tradeReceipt.orders).toEqual([]);
    expect(syncFrozen.result.tradeReceipt.fills).toEqual([]);
    expect(syncFrozen.result.tradeReceipt.tradeCount).toBe(result.tradeReceipt.tradeCount);
    expect(syncFrozen.bindings).toHaveLength(3);
    expect(syncFrozen.targets).toHaveLength(1);

    await deferred[0].run();

    const archivedRow = memory.collection("producerEconomyTurns").docs[0] as {
      tradeReceiptPayload?: string;
      tradeReceiptDigest?: string;
    };
    expect(archivedRow.tradeReceiptPayload).toBeTruthy();
    expect(archivedRow.tradeReceiptDigest).toBeTruthy();

    const archived = (await decodeReceipt(db, {
      payload: archivedRow.tradeReceiptPayload!,
      digest: archivedRow.tradeReceiptDigest!,
    })) as { turn: number; tradeReceipt: typeof result.tradeReceipt };
    expect(archived.turn).toBe(1);
    expect(archived.tradeReceipt).toEqual(result.tradeReceipt);

    const supplyChain = await loadCompanySupplyChain(db, corporationId);
    expect(supplyChain.turn).toBe(1);
    expect(supplyChain.flows.length).toBeGreaterThan(0);
    expect(supplyChain.parties.some((p) => p.kind === "households")).toBe(true);
  });

  it("retains and prunes deferred tradeReceiptPayload chunks alongside payload chunks", async () => {
    const currentTurn = PRODUCER_RECEIPT_RETENTION_TURNS + 100;
    const oldTurn = currentTurn - PRODUCER_RECEIPT_RETENTION_TURNS - 1;
    const edgeTurn = currentTurn - PRODUCER_RECEIPT_RETENTION_TURNS;

    const db = createInMemoryDb() as unknown as Db;
    await db
      .collection<{ _id: string }>("gameState")
      .insertOne({ _id: "current", currentTurn, isProcessing: false } as never);

    const sharedRows = Array.from({ length: 120 }, (_, i) => ({ id: i, shared: true }));
    const oldOnlyRows = Array.from({ length: 120 }, (_, i) => ({ id: i, oldOnly: true }));
    const oldSync = encodeReceipt({ shared: sharedRows });
    const oldTrade = encodeReceipt({ oldOnly: oldOnlyRows });
    const edgeSync = encodeReceipt({ shared: sharedRows });
    const edgeTrade = encodeReceipt({
      edgeTrade: Array.from({ length: 120 }, (_, i) => ({ id: i, edge: true })),
    });

    await stageReceiptChunks(db, [
      ...oldSync.chunks,
      ...oldTrade.chunks,
      ...edgeSync.chunks,
      ...edgeTrade.chunks,
    ]);

    await db.collection("producerEconomyTurns").insertMany([
      {
        _id: `["w",${oldTurn}]`,
        worldEpoch: "w",
        turn: oldTurn,
        status: "settled",
        digest: oldSync.digest,
        payload: oldSync.payload,
        tradeReceiptDigest: oldTrade.digest,
        tradeReceiptPayload: oldTrade.payload,
      },
      {
        _id: `["w",${edgeTurn}]`,
        worldEpoch: "w",
        turn: edgeTurn,
        status: "settled",
        digest: edgeSync.digest,
        payload: edgeSync.payload,
        tradeReceiptDigest: edgeTrade.digest,
        tradeReceiptPayload: edgeTrade.payload,
      },
    ] as never);

    const res = await pruneProducerReceipts(db);
    expect(res.prunedTurns).toBe(1);
    expect(res.deletedChunks).toBe(oldTrade.chunks.length);

    const oldDoc = await db
      .collection("producerEconomyTurns")
      .findOne({ _id: `["w",${oldTurn}]` as never });
    expect(oldDoc?.payload).toBeUndefined();
    expect(oldDoc?.tradeReceiptPayload).toBeUndefined();

    const remainingIds = (await db.collection("producerEconomyTurnChunks").find({}).toArray())
      .map((d) => String(d._id))
      .sort();
    const expectedIds = [
      ...new Set([
        ...extractReceiptChunkIds(edgeSync.payload),
        ...extractReceiptChunkIds(edgeTrade.payload),
      ]),
    ].sort();
    expect(remainingIds).toEqual(expectedIds);
  });
});

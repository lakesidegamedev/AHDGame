import { describe, expect, it } from "vitest";
import { Binary, BSON, ObjectId } from "mongodb";
import { gzipSync } from "node:zlib";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import {
  prepareSupplyCashPlan,
  pendingSupplyCashPlans,
  replaySupplyPlan,
  loadSupplyPlanParts,
} from "./supplyAgreementPlan";
import type {
  SupplyAgreementDelivery,
  SupplyAgreementSettlements,
} from "./settleSupplyAgreementsAllocation";

function fixture() {
  const fixture = createTransactionalMemoryDb();
  fixture.memory.seed("gameState", [{ _id: "current", currentTurn: 5 }]);
  fixture.memory.seed("corporations", [
    { _id: "buyer", liquidCapital: 1000 },
    { _id: "seller", liquidCapital: 0 },
  ]);
  fixture.memory.seed("projectionCount", [{ _id: "all", count: 0 }]);
  return fixture;
}
function plan(): SupplyAgreementSettlements & {
  cashClosings: { corporationId: string; balance: number }[];
} {
  return {
    deltaByCorp: new Map([
      ["buyer", -100],
      ["seller", 100],
    ]),
    txEntries: [],
    settledCount: 3001,
    totalPremiumAnchor: 100,
    settledPremiums: [],
    damages: [],
    deliveries: Array.from({ length: 3001 }, () => ({
      agreementId: new ObjectId().toString(),
      supplierCorpId: "seller",
      buyerCorpId: "buyer",
      commodity: "food",
      contractedUnits: 1,
      deliveredUnits: 1,
      turn: 5,
    })),
    cashClosings: [
      { corporationId: "buyer", balance: 900 },
      { corporationId: "seller", balance: 100 },
    ],
  };
}
describe("frozen supply cash and bounded receipt tails", () => {
  it("restores cash if plan storage fails, and never recomputes a committed plan", async () => {
    const { memory } = fixture();
    const fault = withInjectedCrash(memory, {
      collection: "bankMoneyMoves",
      op: "insertMany",
      onCall: 1,
      afterWrite: true,
    });
    let prepared = 0;
    let freshPartCount: number | undefined;
    const run = () =>
      prepareSupplyCashPlan(
        fault.db,
        5,
        new Date(0),
        async (db) => {
          prepared++;
          await db
            .collection<{ _id: string; liquidCapital: number }>("corporations")
            .updateOne({ _id: "buyer" }, { $inc: { liquidCapital: -100 } });
          await db
            .collection<{ _id: string; liquidCapital: number }>("corporations")
            .updateOne({ _id: "seller" }, { $inc: { liquidCapital: 100 } });
          return plan();
        },
        (parts) => {
          freshPartCount = parts.length;
        }
      );
    await expect(run()).rejects.toThrow();
    expect(fault.crashed).toBe(true);
    expect(memory.collection("corporations").docs.map((row) => row.liquidCapital)).toEqual([
      1000, 0,
    ]);
    expect(memory.collection("bankMoneyMoves").docs).toHaveLength(0);
    expect(freshPartCount).toBeUndefined();
    const manifest = await run();
    expect(freshPartCount).toBe(2);
    expect(manifest.chunkKeys).toHaveLength(2);
    expect(
      (await loadSupplyPlanParts(fault.db, manifest)).flatMap((part) => part.deliveries)
    ).toHaveLength(3001);
    expect(memory.collection("corporations").docs.map((row) => row.liquidCapital)).toEqual([
      900, 100,
    ]);
    freshPartCount = undefined;
    expect(await run()).toEqual(manifest);
    expect(freshPartCount).toBeUndefined();
    expect(prepared).toBe(2);
    expect(memory.collection("corporations").docs.map((row) => row.liquidCapital)).toEqual([
      900, 100,
    ]);
  });
  it("retries only unfinished projection chunks and retains discoverable older tails", async () => {
    const { db, memory } = fixture();
    let freshParts: Parameters<typeof replaySupplyPlan>[3];
    const manifest = await prepareSupplyCashPlan(
      db,
      5,
      new Date(0),
      async () => plan(),
      (parts) => {
        freshParts = parts;
      }
    );
    const fault = withInjectedCrash(memory, {
      collection: "bankMoneyMoves",
      op: "insertOne",
      onCall: 2,
      afterWrite: true,
      matches: (args) => (args[0] as { phase?: string }).phase === "supply-agreement-projection",
    });
    const apply: Parameters<typeof replaySupplyPlan>[2] = async (db, part) => {
      await db
        .collection<{ _id: string; count: number }>("projectionCount")
        .updateOne({ _id: "all" }, { $inc: { count: part.deliveries.length } });
    };
    await expect(replaySupplyPlan(fault.db, manifest, apply, freshParts)).rejects.toThrow();
    expect(fault.crashed).toBe(true);
    expect(memory.collection("projectionCount").docs[0].count).toBeGreaterThanOrEqual(3000);
    expect(memory.collection("projectionCount").docs[0].count).toBeLessThan(3001);
    expect(await pendingSupplyCashPlans(db)).toEqual([manifest]);
    await replaySupplyPlan(fault.db, manifest, apply);
    expect(memory.collection("projectionCount").docs[0].count).toBe(3001);
    expect(await pendingSupplyCashPlans(db)).toEqual([]);
    await replaySupplyPlan(fault.db, manifest, apply);
    expect(memory.collection("projectionCount").docs[0].count).toBe(3001);
  });
  it("omits repeat-zero projections but keeps the initial zero transition", async () => {
    const { db, memory } = fixture();
    const base: SupplyAgreementDelivery = {
      agreementId: new ObjectId().toString(),
      supplierCorpId: "seller",
      buyerCorpId: "buyer",
      commodity: "food",
      contractedUnits: 10,
      deliveredUnits: 0,
      turn: 5,
    };
    const repeated = { ...base, previousDeliveredUnits: 0, previousTurn: 4 };
    const initial = { ...base, agreementId: new ObjectId().toString() };
    const repriced = {
      ...repeated,
      agreementId: new ObjectId().toString(),
      marketUnitPrice: 3,
      previousMarketUnitPrice: 2,
      contractUnitPrice: 4,
      previousContractUnitPrice: 4,
    };
    const paid = { ...repriced, agreementId: new ObjectId().toString(), buyerCashDeltaLocal: -1 };
    const penalized = {
      ...repriced,
      agreementId: new ObjectId().toString(),
      penaltyAnchor: 1,
    };
    const manifest = await prepareSupplyCashPlan(db, 5, new Date(0), async () => ({
      deltaByCorp: new Map(),
      txEntries: [],
      settledCount: 0,
      totalPremiumAnchor: 0,
      settledPremiums: [],
      deliveries: [repeated, initial, repriced, paid, penalized],
      damages: [],
      cashClosings: [],
    }));
    expect(manifest.chunkKeys).toHaveLength(1);
    const chunk = memory
      .collection("bankMoneyMoves")
      .docs.find((row) => row.phase === "supply-agreement-plan-chunk");
    expect(chunk?.compressedResult).toBeDefined();
    expect((await loadSupplyPlanParts(db, manifest))[0]).toMatchObject({
      deliveries: [initial, paid, penalized],
    });
  });
  it("keeps fresh parts when optional damage fields are absent", async () => {
    const { db } = fixture();
    const settlement = plan();
    settlement.deliveries = [];
    settlement.damages = [
      {
        supplierCorpId: "seller",
        buyerCorpId: "buyer",
        commodity: "food",
        contractedUnits: 1,
        producedUnits: 0,
        shortfallUnits: 1,
        penaltyAnchor: 0,
        unpaidAnchor: 0,
      },
    ];
    let freshParts: ReturnType<typeof plan>["damages"] | undefined;
    const manifest = await prepareSupplyCashPlan(
      db,
      5,
      new Date(0),
      async () => settlement,
      (parts) => {
        freshParts = parts.flatMap((part) => part.damages);
      }
    );
    expect(freshParts).toStrictEqual(
      (await loadSupplyPlanParts(db, manifest)).flatMap((part) => part.damages)
    );
  });
  it.each([false, true])("loads legacy plan parts with gzip=%s", async (gzip) => {
    const { db, memory } = fixture();
    const result = { deliveries: [], damages: [], settledPremiums: [], txEntries: [] };
    memory.seed("bankMoneyMoves", [
      {
        _id: "legacy-part",
        kind: "turn-value-settlement",
        phase: "supply-agreement-plan-chunk",
        status: "applied",
        worldId: "legacy",
        turn: 5,
        ...(gzip
          ? { compressedResult: new Binary(gzipSync(BSON.serialize({ result }))) }
          : { result }),
      },
    ]);
    expect(
      await loadSupplyPlanParts(db, {
        worldId: "legacy",
        turn: 5,
        chunkKeys: ["legacy-part"],
        settledCount: 0,
        totalPremiumAnchor: 0,
        cashClosings: [],
      })
    ).toEqual([result]);
  });
});

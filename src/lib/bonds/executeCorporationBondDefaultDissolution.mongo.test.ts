import { repayDissolutionBankLoans } from "@/lib/corporations/dissolutionBankLoanPayoff";
import { withSessionDb } from "@/lib/db/sessionDb";
import { logWireEvent } from "@/lib/wireEvent";
import { mergeBackSectorType } from "@/lib/nationalization/restructure";
import { afterAll, beforeAll, beforeEach, describe, it, expect, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
  type IsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { withCorporationSettlementLock } from "@/lib/corporations/settlementLock";
import { executeCorporationBondDefaultDissolution } from "./executeCorporationBondDefaultDissolution";
import type { Corporation } from "@/lib/db/types/corporation";
vi.mock("@/lib/currency/featureFlag", () => ({ isForexEnabled: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/wireEvent", () => ({
  logWireEvent: vi.fn(),
  wireHeadlineCorpDissolved: () => "Closed",
}));
vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTxBulk: vi.fn().mockResolvedValue(undefined),
  emitTxStrict: vi.fn().mockResolvedValue(undefined),
  loadTxThresholds: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/financialTxLog/stampDeleted", () => ({
  stampSubjectDeleted: vi.fn().mockResolvedValue(undefined),
}));

// Real financial writes, transaction sessions and cash-retirement receipts; telemetry alone is isolated.
describe.runIf(REAL_MONGO_ENABLED)("liquidation on an isolated Mongo replica set", () => {
  let fixture: IsolatedMongod;
  let db: Db;
  let corp: Corporation;
  let usd: ObjectId;
  let cad: ObjectId;
  beforeAll(async () => {
    fixture = await startIsolatedMongod("ahd-dissolution-", {
      replicaSet: "dissolution",
      monitorCommands: true,
    });
    await fixture.client.db("admin").command({
      replSetInitiate: {
        _id: "dissolution",
        members: [{ _id: 0, host: new URL(fixture.uri).host }],
      },
    });
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if ((await fixture.client.db("admin").command({ hello: 1 })).isWritablePrimary) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    db = fixture.db;
  }, 45000);
  afterAll(async () => {
    if (fixture) await stopIsolatedMongod(fixture);
  }, 20000);
  beforeEach(async () => {
    vi.clearAllMocks();
    for (const collection of await db.collections()) await collection.deleteMany({});
    usd = new ObjectId();
    cad = new ObjectId();
    corp = {
      _id: new ObjectId(),
      name: "Estate",
      countryId: "CA",
      liquidCurrencyCode: "CAD",
      liquidCapital: 300,
      totalShares: 2,
      shareholders: [
        { characterId: usd, shares: 1 },
        { characterId: cad, shares: 1 },
      ],
      publicFloat: 0,
      ceoId: cad,
      ceoType: "character",
    } as Corporation;
    await db
      .collection("gameState")
      .insertOne({ _id: "current" as unknown as ObjectId, currentTurn: 12, currentYear: 2027 });
    await db
      .collection("gameConfig")
      .insertOne({ _id: "default" as unknown as ObjectId, marketSystemMode: "plants" });
    await db.collection("exchangeRates").insertMany([
      { currencyCode: "USD", rate: 2 },
      { currencyCode: "CAD", rate: 3 },
    ]);
    await db.collection("corporations").insertOne(corp);
    await db.collection("characters").insertMany([
      { _id: usd, name: "USD holder", countryId: "US", currencyBalances: { personal: { USD: 0 } } },
      { _id: cad, name: "CAD holder", countryId: "CA", currencyBalances: { personal: { CAD: 0 } } },
    ]);
  });
  const close = () =>
    withAtomicEconomicCommand(db, async (tx) => {
      const fresh = await tx.collection<Corporation>("corporations").findOne({ _id: corp._id });
      if (!fresh) return new Response(null, { status: 404 });
      const result = await withCorporationSettlementLock(
        tx,
        corp._id,
        "dissolutionInProgressAt",
        new Date(),
        (tx) =>
          executeCorporationBondDefaultDissolution(tx, fresh, {
            requireDefaultedBonds: false,
            turn: 13,
          })
      );
      return Response.json(result);
    });
  const balances = async () => {
    const a = await db.collection("characters").findOne({ _id: usd }),
      b = await db.collection("characters").findOne({ _id: cad });
    return [a?.currencyBalances.personal.USD, b?.currencyBalances.personal.CAD];
  };
  it("commits once under two real concurrent closes and preserves mixed-currency value", async () => {
    const results = await Promise.all([close(), close()]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 404]);
    expect(await balances()).toEqual([100, 150]);
    expect(await db.collection("corporations").countDocuments({ _id: corp._id })).toBe(0);
    expect(await db.collection("corporationExits").countDocuments({ _id: corp._id })).toBe(1);
  });
  it("rolls back a landed payout before shell deletion, then retries safely", async () => {
    await expect(
      withAtomicEconomicCommand(db, async (tx) => {
        await withCorporationSettlementLock(
          tx,
          corp._id,
          "dissolutionInProgressAt",
          new Date(),
          async (tx) => {
            await executeCorporationBondDefaultDissolution(tx, corp, {
              requireDefaultedBonds: false,
              turn: 13,
            });
            throw new Error("Interrupted after complete financial effects");
          }
        );
        return new Response();
      })
    ).rejects.toThrow("Interrupted");
    expect(await balances()).toEqual([0, 0]);
    expect(logWireEvent).not.toHaveBeenCalled();
    expect(await db.collection("corporations").countDocuments({ _id: corp._id })).toBe(1);
    expect((await close()).status).toBe(200);
    expect(await balances()).toEqual([100, 150]);
  });
  it("retains all estate cash on missing recipient and on an active turn", async () => {
    await db.collection("characters").deleteOne({ _id: usd });
    await expect(close()).rejects.toThrow(/missing|represent/);
    expect((await db.collection("corporations").findOne({ _id: corp._id }))?.liquidCapital).toBe(
      300
    );
    await db
      .collection("gameState")
      .updateOne({ _id: "current" as unknown as ObjectId }, { $set: { isProcessing: true } });
    expect((await close()).status).toBe(409);
  });
  it("cancels a self-held bond without selling it into the market pool", async () => {
    await db
      .collection("bondMarketPools")
      .insertOne({ _id: "CAD" as unknown as ObjectId, cashLocal: 10000 });
    await db.collection("bonds").insertOne({
      _id: new ObjectId(),
      corporationId: corp._id,
      currencyCode: "CAD",
      matured: false,
      totalIssued: 1000,
      publicFloat: 0,
      holders: [{ corporationId: corp._id, units: 1 }],
      marketPrice: 1,
    });
    expect((await close()).status).toBe(200);
    expect(await balances()).toEqual([100, 150]);
    expect(
      (await db.collection("bondMarketPools").findOne({ _id: "CAD" as unknown as ObjectId }))
        ?.cashLocal
    ).toBe(10000);
  });
  const prepareBankLoan = async () => {
    const bank = new ObjectId(),
      loan = new ObjectId();
    await db.collection("corporations").insertOne({
      _id: bank,
      name: "Lender",
      bankCharter: {
        status: "active",
        currency: "CAD",
        charteredTurn: 1,
        cashReserves: 10,
        totalLoans: 60,
      },
    });
    await db.collection("bankLoans").insertOne({
      _id: loan,
      bankCorporationId: bank,
      borrowerType: "corporation",
      borrowerId: corp._id,
      currency: "CAD",
      charteredTurn: 1,
      originatedTurn: 2,
      outstanding: 60,
      status: "current",
      lastProcessedTurn: 12,
    });
    return { bank, loan };
  };
  it("rolls back a confirmed loan payoff on interruption and rejects a stale confirmation", async () => {
    const { bank, loan } = await prepareBankLoan();
    const repayAndClose = (payoff: number, interrupt = false) =>
      withAtomicEconomicCommand(db, async (tx) => {
        const fresh = await tx.collection<Corporation>("corporations").findOne({ _id: corp._id });
        if (!fresh) return new Response(null, { status: 404 });
        await withCorporationSettlementLock(
          tx,
          corp._id,
          "dissolutionInProgressAt",
          new Date(),
          async (tx) => {
            await repayDissolutionBankLoans(tx, fresh, 13, payoff);
            await executeCorporationBondDefaultDissolution(tx, fresh, {
              requireDefaultedBonds: false,
              turn: 13,
            });
            if (interrupt) throw new Error("Interrupted after repayment and payouts");
          }
        );
        return new Response();
      });
    await expect(repayAndClose(59)).rejects.toThrow(/payoff changed/);
    await expect(repayAndClose(60, true)).rejects.toThrow(/Interrupted/);
    expect(await balances()).toEqual([0, 0]);
    expect((await db.collection("bankLoans").findOne({ _id: loan }))?.outstanding).toBe(60);
    expect(
      (await db.collection("corporations").findOne({ _id: bank }))?.bankCharter.cashReserves
    ).toBe(10);
    const results = await Promise.all([repayAndClose(60), repayAndClose(60)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(await balances()).toEqual([80, 120]);
    expect((await db.collection("bankLoans").findOne({ _id: loan }))?.status).toBe("repaid");
    expect(
      (await db.collection("corporations").findOne({ _id: bank }))?.bankCharter.cashReserves
    ).toBe(70);
  });
  it("repays bank loans before the shareholder-vote settlement snapshots estate cash", async () => {
    const { bank } = await prepareBankLoan();
    await executeCorporationBondDefaultDissolution(db, corp, {
      requireDefaultedBonds: false,
      exitReason: "shareholder_vote",
      turn: 13,
    });
    expect(await balances()).toEqual([80, 120]);
    expect(
      (await db.collection("corporations").findOne({ _id: bank }))?.bankCharter.cashReserves
    ).toBe(70);
    expect(await db.collection("corporations").findOne({ _id: corp._id })).toBeNull();
  });
  it("uses held bond proceeds to cover the bank payoff before shareholders", async () => {
    const { bank, loan } = await prepareBankLoan();
    await db
      .collection("corporations")
      .updateOne({ _id: corp._id }, { $set: { liquidCapital: 30 } });
    await db.collection("bondMarketPools").insertOne({
      _id: "CAD" as unknown as ObjectId,
      cashLocal: 10000,
    });
    await db.collection("bonds").insertOne({
      _id: new ObjectId(),
      corporationId: new ObjectId(),
      currencyCode: "CAD",
      matured: false,
      totalIssued: 1000,
      publicFloat: 0,
      holders: [{ corporationId: corp._id, units: 1 }],
      marketPrice: 1,
    });

    const result = await executeCorporationBondDefaultDissolution(db, corp, {
      requireDefaultedBonds: false,
      exitReason: "voluntary_closure",
      confirmedBankLoanPayoff: 60,
      turn: 13,
    });

    const market = await db
      .collection("bondMarketPools")
      .findOne({ _id: "CAD" as unknown as ObjectId });
    const proceeds = 10000 - market?.cashLocal;
    expect(proceeds).toBeGreaterThan(30);
    expect(result.shareholderPool).toBeCloseTo((30 + proceeds - 60) / 3);
    expect((await db.collection("bankLoans").findOne({ _id: loan }))?.status).toBe("repaid");
    expect(
      (await db.collection("corporations").findOne({ _id: bank }))?.bankCharter.cashReserves
    ).toBe(70);
  });
  const prepareReorganization = async () => {
    const successor = new ObjectId(),
      site = new ObjectId();
    await db.collection("corporations").updateOne(
      { _id: corp._id },
      {
        $set: {
          countryOwnerId: "CA",
          isPrimaryNationalCorporation: false,
          assignedSectorTypes: ["agriculture"],
          shareholders: [],
          totalShares: 0,
        },
      }
    );
    await db.collection("corporations").insertOne({
      _id: successor,
      name: "Primary",
      countryId: "CA",
      countryOwnerId: "CA",
      isPrimaryNationalCorporation: true,
      liquidCurrencyCode: "USD",
      liquidCapital: 50,
    });
    await db.collection("corporateSectors").insertOne({
      _id: site,
      corporationId: corp._id,
      countryId: "CA",
      stateId: "ON",
      sectorType: "agriculture",
      capitalStock: 0,
      buildQueue: [],
    });
    return { successor, site };
  };
  it("atomically merges a state company across currencies and refuses a repeat", async () => {
    const { successor, site } = await prepareReorganization();
    await mergeBackSectorType(db, { countryId: "CA", sectorType: "agriculture" });
    expect((await db.collection("corporations").findOne({ _id: successor }))?.liquidCapital).toBe(
      250
    );
    expect((await db.collection("corporateSectors").findOne({ _id: site }))?.corporationId).toEqual(
      successor
    );
    await expect(
      mergeBackSectorType(db, { countryId: "CA", sectorType: "agriculture" })
    ).rejects.toThrow(/No split-off/);
  });
  it.each(["property", "cash"])(
    "rolls the whole state-company merge back after %s transfer",
    async (stage) => {
      const { successor, site } = await prepareReorganization();
      let crashed = false;
      const faulty = new Proxy(db, {
        get(target, key) {
          if (key === "collection")
            return (name: string) => {
              const collection = target.collection(name);
              return new Proxy(collection, {
                get(coll, method) {
                  const fn = Reflect.get(coll, method, coll);
                  if (method === "updateOne")
                    return async (...args: unknown[]) => {
                      const result = await Reflect.apply(fn, coll, args);
                      const update = args[1] as {
                        $set?: { corporationId?: ObjectId };
                        $inc?: { liquidCapital?: number };
                      };
                      if (
                        !crashed &&
                        ((stage === "property" &&
                          name === "corporateSectors" &&
                          update.$set?.corporationId?.equals(successor)) ||
                          (stage === "cash" &&
                            name === "corporations" &&
                            (update.$inc?.liquidCapital ?? 0) < 0))
                      ) {
                        crashed = true;
                        throw new Error("Interrupted state-company merge");
                      }
                      return result;
                    };
                  return typeof fn === "function" ? fn.bind(coll) : fn;
                },
              });
            };
          const value = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await expect(
        mergeBackSectorType(faulty, { countryId: "CA", sectorType: "agriculture" })
      ).rejects.toThrow("Interrupted");
      expect((await db.collection("corporations").findOne({ _id: corp._id }))?.liquidCapital).toBe(
        300
      );
      expect((await db.collection("corporations").findOne({ _id: successor }))?.liquidCapital).toBe(
        50
      );
      expect(
        (await db.collection("corporateSectors").findOne({ _id: site }))?.corporationId
      ).toEqual(corp._id);
      await mergeBackSectorType(db, { countryId: "CA", sectorType: "agriculture" });
      expect((await db.collection("corporations").findOne({ _id: successor }))?.liquidCapital).toBe(
        250
      );
    }
  );

  it("conserves a tiny estate across 200 independently paid bondholders", async () => {
    await db
      .collection("corporations")
      .updateOne({ _id: corp._id }, { $set: { liquidCapital: 3 } });
    const holders = Array.from({ length: 200 }, () => new ObjectId());
    await db.collection("characters").insertMany(
      holders.map((_id) => ({
        _id,
        name: "Creditor",
        countryId: "US",
        currencyBalances: { personal: { USD: 0 } },
      }))
    );
    await db.collection("bonds").insertOne({
      _id: new ObjectId(),
      corporationId: corp._id,
      currencyCode: "USD",
      matured: false,
      totalIssued: 200000,
      publicFloat: 0,
      holders: holders.map((characterId) => ({ characterId, units: 1 })),
    });
    expect((await close()).status).toBe(200);
    const paid = await db
      .collection("characters")
      .find({ _id: { $in: holders } })
      .toArray();
    expect(paid.reduce((sum, row) => sum + row.currencyBalances.personal.USD, 0)).toBeCloseTo(
      2,
      12
    );
    expect(await balances()).toEqual([0, 0]);
  });
  it("uses the government's currency for its public-float recovery", async () => {
    await db
      .collection("corporations")
      .updateOne(
        { _id: corp._id },
        { $set: { liquidCurrencyCode: "USD", shareholders: [], publicFloat: 2 } }
      );
    await db
      .collection("centralBanks")
      .insertOne({ _id: "CA" as unknown as ObjectId, countryId: "CA", reserveBalance: 0 });
    expect((await close()).status).toBe(200);
    expect(
      (await db.collection("centralBanks").findOne({ _id: "CA" as unknown as ObjectId }))
        ?.reserveBalance
    ).toBe(450);
    expect(await balances()).toEqual([0, 0]);
  });
  it("refuses a missing live FX quote without using an authored estimate", async () => {
    await db.collection("exchangeRates").deleteOne({ currencyCode: "USD" });
    await expect(close()).rejects.toThrow(/Exchange rate unavailable/);
    expect((await db.collection("corporations").findOne({ _id: corp._id }))?.liquidCapital).toBe(
      300
    );
    expect(await balances()).toEqual([0, 0]);
  });
  it("rejects a nonrepresentable recipient credit and retains the complete estate", async () => {
    const enormous = 2 ** 59;
    await db
      .collection("characters")
      .updateOne({ _id: usd }, { $set: { "currencyBalances.personal.USD": enormous } });
    await expect(close()).rejects.toThrow(/represent/);
    expect(await balances()).toEqual([enormous, 0]);
    expect((await db.collection("corporations").findOne({ _id: corp._id }))?.liquidCapital).toBe(
      300
    );
  });
  it("loses admission safely when a concurrent turn acquires the clock first", async () => {
    let release!: () => void, acquired!: () => void;
    const ready = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const turn = withSessionDb(db, async (tx) => {
      await tx
        .collection("gameState")
        .updateOne({ _id: "current" as unknown as ObjectId }, { $set: { isProcessing: true } });
      acquired();
      await gate;
    });
    await ready;
    const attempt = close();
    release();
    await turn;
    expect((await attempt).status).toBe(409);
    expect(await balances()).toEqual([0, 0]);
    expect((await db.collection("corporations").findOne({ _id: corp._id }))?.liquidCapital).toBe(
      300
    );
  });
  it("liquidates every held creditor lot and returns all units to float", async () => {
    const bondId = new ObjectId();
    await db
      .collection("bondMarketPools")
      .insertOne({ _id: "USD" as unknown as ObjectId, cashLocal: 10000 });
    await db.collection("bonds").insertOne({
      _id: bondId,
      corporationId: new ObjectId(),
      currencyCode: "USD",
      matured: false,
      totalIssued: 3000,
      publicFloat: 0,
      holders: [
        { corporationId: corp._id, units: 1 },
        { corporationId: corp._id, units: 2 },
      ],
      marketPrice: 1,
    });
    expect((await close()).status).toBe(200);
    expect(await balances()).toEqual([1600, 2400]);
    const bond = await db.collection("bonds").findOne({ _id: bondId });
    expect(bond?.holders).toEqual([]);
    expect(bond?.publicFloat).toBe(3);
    expect(
      (await db.collection("bondMarketPools").findOne({ _id: "USD" as unknown as ObjectId }))
        ?.cashLocal
    ).toBe(7000);
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BSON, ObjectId, type Db, type Document } from "mongodb";
import {
  startIsolatedMongod,
  stopIsolatedMongod,
  REAL_MONGO_ENABLED,
  type IsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { loadNpcBulkInputs, settleNpcBulkBookWave } from "../npcBulkLoanService";

describe.skipIf(!REAL_MONGO_ENABLED)("household loan batches on an isolated replica set", () => {
  let mongo: IsolatedMongod | null = null;
  let db: Db;
  let commands = 0,
    bytes = 0;
  beforeAll(async () => {
    mongo = await startIsolatedMongod("ahd-bank-books-", {
      replicaSet: "bankBooks",
      monitorCommands: true,
    });
    const admin = mongo.client.db("admin");
    await admin.command({
      replSetInitiate: {
        _id: "bankBooks",
        members: [{ _id: 0, host: new URL(mongo.uri).host }],
      },
    });
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline && !(await admin.command({ hello: 1 })).isWritablePrimary)
      await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await admin.command({ hello: 1 })).isWritablePrimary).toBe(true);
    db = mongo.db;
    mongo.client.on("commandStarted", () => commands++);
    mongo.client.on("commandSucceeded", ({ reply }) => {
      bytes += BSON.calculateObjectSize(reply as Document);
    });
  }, 60000);
  afterAll(async () => stopIsolatedMongod(mongo));

  it("keeps the original order around a stale vault and replays each bank once", async () => {
    const ids = Array.from({ length: 12 }, () => new ObjectId());
    const loanIds = ids.map(() => new ObjectId());
    const openingPool = 800_000;
    const reserves = 2_500_000;
    const outstanding = 60_000_001;
    const run = async (canBatch: boolean) => {
      await db.dropDatabase();
      const cb = { externalBroadMoney: openingPool };
      const pools = db.collection<{ _id: string; externalBroadMoney: number }>("centralBanks");
      await pools.insertOne({ _id: "US", ...cb });
      await db.collection("corporations").insertMany(
        ids.map((_id, i) => ({
          _id,
          bankCharter: {
            status: "active",
            currency: "USD",
            charteredTurn: 1,
            cashReserves: reserves + (i === 5 ? 1 : 0),
            totalLoans: outstanding,
          },
        }))
      );
      await db.collection("bankLoans").insertMany(
        ids.map((bankCorporationId, i) => ({
          _id: loanIds[i],
          bankCorporationId,
          charteredTurn: 1,
          borrowerType: "npcBulk",
          principal: outstanding,
          outstanding,
          ratePercent: 4,
          status: "current",
        }))
      );
      const requests = ids.map((bankId) => ({
        bankId,
        charteredTurn: 1,
        currency: "USD" as const,
        lendingRatePercent: 4,
        interestEntries: [],
        state: {
          cashReserves: reserves,
          totalLoans: outstanding,
          cbDocId: "US",
          cb,
          bankName: "Example",
          primeRatePercent: 4,
          loanFundingCapacity: 0,
          requiredReserves: 0,
        },
      }));
      const withInputs = async () => {
        const inputs = await loadNpcBulkInputs(db, 2, requests);
        return requests.map((request) => ({
          ...request,
          preloaded: inputs.get(String(request.bankId)),
        }));
      };
      const loaded = await withInputs();
      commands = 0;
      bytes = 0;
      const results = await settleNpcBulkBookWave(db, 2, loaded, canBatch);
      const measured = { commands, bytes };
      const snapshot = async () => ({
        balances: await db
          .collection("corporations")
          .find({}, { projection: { "bankCharter.cashReserves": 1, "bankCharter.totalLoans": 1 } })
          .sort({ _id: 1 })
          .toArray(),
        loans: await db
          .collection("bankLoans")
          .find(
            {},
            { projection: { outstanding: 1, principal: 1, lastProcessedTurn: 1, status: 1 } }
          )
          .sort({ _id: 1 })
          .toArray(),
        pool: (await pools.findOne({ _id: "US" }))?.externalBroadMoney,
        receipts: await db
          .collection("bankMoneyMoves")
          .find(
            { kind: "npc_book_settlement" },
            { projection: { _id: 1, status: 1, "event.meta": 1 } }
          )
          .sort({ _id: 1 })
          .toArray(),
        cached: cb.externalBroadMoney,
      });
      const before = await snapshot();
      expect(before.receipts).toHaveLength(ids.length);
      await settleNpcBulkBookWave(db, 2, await withInputs(), canBatch);
      expect(await snapshot()).toEqual(before);
      const batched = await db
        .collection("bankMoneyMoves")
        .countDocuments({ kind: "npc_book_settlement", batchKey: { $exists: true } });
      return { results, before, measured, batched };
    };
    const serial = await run(false);
    const wave = await run(true);
    process.stdout.write(
      JSON.stringify({ serial: serial.measured, wave: wave.measured, batched: wave.batched }) + "\n"
    );
    expect(wave.results).toEqual(serial.results);
    expect(wave.before).toEqual(serial.before);
    expect(wave.batched).toBe(ids.length - 1);
    expect(wave.measured.commands).toBeLessThan(serial.measured.commands);
  }, 60000);
});

import { ObjectId } from "mongodb";
import { expect, it } from "vitest";
import type { IndexFund } from "@/lib/db/types/indexFund";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { KeyedQueue } from "@/lib/turn/settlementLanes";
import {
  prepareQueuedRedemptionPass,
  processQueuedRedemptions,
  prepareUpfrontRedemptionLiquidity,
  lazyRedemptionBondLiquidity,
} from "./processQueuedRedemptions";
import { createQueuedPayoutWave } from "./queuedPayoutWave";

it.skipIf(!REAL_MONGO_ENABLED)(
  "pays independent one-entry funds in one guarded transaction and retries a stale wave individually",
  async () => {
    const replicaSet = "redemptionWave";
    const mongo = await startIsolatedMongod("ahd-redemption-wave-", {
      replicaSet,
      monitorCommands: true,
    });
    try {
      const { client, db } = mongo;
      const admin = client.db("admin");
      await admin.command({
        replSetInitiate: { _id: replicaSet, members: [{ _id: 0, host: new URL(mongo.uri).host }] },
      });
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline && !(await admin.command({ hello: 1 })).isWritablePrimary)
        await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await admin.command({ hello: 1 })).isWritablePrimary).toBe(true);
      const now = new Date();
      const funds = [1, 2, 3].map(
        (i) =>
          ({
            _id: new ObjectId(),
            slug: "fund-" + i,
            name: "Fund " + i,
            tickerSymbol: "F" + i,
            scope: "country",
            kind: "broad",
            countryId: "US",
            anchorCurrencyCode: "USD",
            status: "active",
            quotedNav: 100,
            unitSupply: 1_000_000,
            reserveUnits: 0,
            cashAnchor: 10_000,
            targetConstituents: [],
            holdings: [],
            createdAt: now,
            updatedAt: now,
          }) as IndexFund
      );
      const npps = funds.map((_, i) => ({
        _id: new ObjectId(),
        name: "NPP " + i,
        countryId: "US",
        nppInvestmentCashAnchor: 0,
      }));
      await db.collection("indexFunds").insertMany(funds);
      await db.collection("npps").insertMany(npps);
      const queue = db.collection("indexFundRedemptionQueue");
      const commands: string[] = [];
      client.on("commandStarted", ({ commandName }) => commands.push(commandName));
      for (const stale of [false, true]) {
        const rows = funds.map((fund, i) => ({
          _id: new ObjectId(),
          fundId: fund._id,
          holderKind: "npp",
          nppId: npps[i]._id,
          units: 10,
          requestedNavAnchor: 100,
          requestedAmountAnchor: 1000,
          paidAmountAnchor: 0,
          status: "queued",
          unitsBurnedAtRequest: true,
          createdAt: now,
          updatedAt: now,
        }));
        await queue.insertMany(rows);
        const context = await prepareQueuedRedemptionPass(db, funds, false);
        context.equityPools = new Map();
        context.bondLiquidity = lazyRedemptionBondLiquidity(
          db,
          funds.map((f) => f._id)
        );
        await prepareUpfrontRedemptionLiquidity(
          db,
          funds,
          new Map(funds.map((f) => [String(f._id), 1])),
          false,
          12,
          context
        );
        const first = context.orderedByFundId?.get(String(funds[0]._id))?.[0];
        expect(first?._id).toEqual(rows[0]._id);
        expect(first?.fundId.equals(funds[0]._id)).toBe(true);
        expect(first?.nppId?.equals(npps[0]._id)).toBe(true);
        expect(first?.createdAt.getTime()).toBe(now.getTime());
        expect(first?.updatedAt).toEqual(now);
        expect(first).not.toHaveProperty("requestedNavAnchor");
        expect(first).not.toHaveProperty("requestedAmountAnchor");
        const locks = new KeyedQueue();
        context.holderLocks = locks;
        context.payoutWave = createQueuedPayoutWave(
          db,
          locks,
          false,
          funds.map((f) => String(f._id))
        );
        if (stale) await queue.updateOne({ _id: rows[1]._id }, { $set: { status: "cancelled" } });
        commands.length = 0;
        const paid = await Promise.all(
          funds.map((fund) =>
            processQueuedRedemptions(
              db,
              fund,
              false,
              stale ? 13 : 12,
              true,
              { claimsLeft: 1 },
              context
            )
          )
        );
        expect(paid).toEqual(stale ? [1, 0, 1] : [1, 1, 1]);
        if (!stale) {
          expect(commands.filter((name) => name === "commitTransaction")).toHaveLength(1);
          expect(commands).not.toContain("findAndModify");
        } else expect(commands).toContain("abortTransaction");
      }
      expect(await queue.countDocuments({ status: "paid", units: 0, paidAmountAnchor: 1000 })).toBe(
        5
      );
      expect(await db.collection("indexFundTransactions").countDocuments()).toBe(5);
      for (const [i, npp] of npps.entries()) {
        const balance = i === 1 ? 1000 : 2000;
        expect(await db.collection("npps").findOne({ _id: npp._id })).toMatchObject({
          nppInvestmentCashAnchor: balance,
        });
        expect(await db.collection("indexFunds").findOne({ _id: funds[i]._id })).toMatchObject({
          cashAnchor: 10000 - balance,
        });
      }
    } finally {
      await stopIsolatedMongod(mongo);
    }
  },
  60_000
);

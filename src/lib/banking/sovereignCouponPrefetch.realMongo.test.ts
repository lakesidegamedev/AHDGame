import { loadSovereignCouponPass } from "./sovereignCouponPass";
import { migration as queueIndexes } from "@/lib/migrations/entries/2026-12-16-turn-queue-indexes";
import { BSON, type Document } from "mongodb";
import { expect, it } from "vitest";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import {
  claimIndexReady,
  couponBatchKey,
  readOpenCouponBounds,
  loadSovereignCouponSettlementPrefetch,
} from "./sovereignCouponPrefetch";

it.skipIf(!REAL_MONGO_ENABLED)(
  "bounds completed receipts by each budget's oldest open coupon while recovering interrupted writes",
  async () => {
    const mongo = await startIsolatedMongod("ahd-coupon-history-", { monitorCommands: true });
    try {
      const { db, client } = mongo;
      const budgets = ["old:debt", "recent", "clear"].map((_id) => ({
        _id,
        treasuryCashLocal: 100,
      }));
      const claims = db.collection<Document & { _id: string }>("sovereignCouponClaims");
      const moves = db.collection<Document & { _id: string }>("bankMoneyMoves");
      await claims.insertMany([
        { _id: "old", budgetId: "old:debt", claim: { dueTurn: 1, amountLocal: 50 } },
        { _id: "new", budgetId: "recent", claim: { dueTurn: 499, amountLocal: 70 } },
        {
          _id: "closed",
          budgetId: "clear",
          claim: { dueTurn: 1, amountLocal: 70 },
          settledTurn: 2,
        },
      ]);
      const done = { status: "applied", projectionsCompletedAt: new Date() };
      const kind = "sovereign_coupon_funded_batch_payout";
      await moves.insertMany([
        ...["recent", "clear"].flatMap((budget) =>
          Array.from({ length: 500 }, (_, index) => {
            const turn = index + 1;
            const id =
              budget === "recent" && turn === 499
                ? "new"
                : budget === "clear"
                  ? "closed"
                  : "paid-" + turn;
            return {
              _id: couponBatchKey(budget, turn),
              turn,
              kind,
              ...done,
              event: { meta: { claimIds: id } },
            };
          })
        ),
        { _id: couponBatchKey("old:debt", 1), ...done, event: { meta: { claimIds: "old" } } },
        {
          _id: couponBatchKey("clear", 0),
          turn: 0,
          kind,
          status: "partial",
          projectionsCompletedAt: new Date(),
        },
        {
          _id: couponBatchKey("recent", 0),
          turn: 0,
          kind,
          status: "applied",
          projections: [{ applied: false }],
        },
      ]);
      for (let pass = 0; pass < 2; pass++) {
        const applied = await queueIndexes.execute(db, { dryRun: false });
        expect(applied.documentsUpdated).toBe(3);
      }
      const requests = new Set<number>();
      let rows = 0,
        bytes = 0;
      client.on("commandStarted", ({ requestId, command }) => {
        if (
          command.aggregate === "sovereignCouponClaims" ||
          command.find === "bankMoneyMoves" ||
          command.collection === "bankMoneyMoves" ||
          command.find === "sovereignCouponClaims"
        )
          requests.add(requestId);
      });
      client.on("commandSucceeded", ({ requestId, reply }) => {
        if (!requests.has(requestId)) return;
        const { cursor } = reply as { cursor: { firstBatch?: unknown[]; nextBatch?: unknown[] } };
        rows += (cursor.firstBatch ?? cursor.nextBatch ?? []).length;
        bytes += BSON.calculateObjectSize(reply as Document);
      });
      const data = await loadSovereignCouponSettlementPrefetch(db, {
        budgets,
        turn: 500,
        receiptClaimIds: ["new", "closed"],
      });
      await claimIndexReady;
      const turns = (id: string) =>
        data.batchesByBudget
          .get(id)
          ?.map((row) => row._id)
          .sort();
      expect(turns("old:debt")).toEqual([couponBatchKey("old:debt", 1)]);
      expect(turns("recent")).toEqual([couponBatchKey("recent", 0), couponBatchKey("recent", 499)]);
      expect(turns("clear")).toEqual([couponBatchKey("clear", 0)]);
      expect(data.receiptClaimIdsByBudget.get("recent")).toEqual(new Set(["new"]));
      expect(data.receiptClaimIdsByBudget.has("clear")).toBe(false);
      process.stdout.write(JSON.stringify({ commands: requests.size, rows, bytes }) + "\n");
      expect(rows).toBeLessThan(10);

      await claims.insertMany([
        { _id: "first", budgetId: "mixed", claim: { dueTurn: 4, amountLocal: 30 } },
        { _id: "cheap", budgetId: "mixed", claim: { dueTurn: 9, amountLocal: 20 } },
        {
          _id: "null",
          budgetId: "mixed",
          settledTurn: null,
          claim: { dueTurn: 1, amountLocal: 1 },
        },
      ]);
      const expected = [{ _id: "mixed", firstDueTurn: 4, smallestAmountLocal: 20 }];
      expect(await readOpenCouponBounds(db, ["mixed"])).toEqual(expected);
      // A malformed row sorts before both minima. Mongo's $min must still
      // ignore missing and null fields in the original queue.
      await claims.insertOne({ _id: "missing", budgetId: "mixed", claim: { amountLocal: null } });
      expect(await readOpenCouponBounds(db, ["mixed"])).toEqual(expected);
    } finally {
      await stopIsolatedMongod(mongo);
    }
  },
  60000
);

it.skipIf(!REAL_MONGO_ENABLED)(
  "retains coupon amounts, nested holders and book order across cursor batches",
  async () => {
    const mongo = await startIsolatedMongod("ahd-coupon-pass-");
    try {
      const { db } = mongo;
      const budget = { _id: "US", countryId: "US", treasuryCashLocal: 50 } as const;
      const rows = Array.from({ length: 133 }, (_, order) => ({
        _id: "claim-" + order,
        budgetId: budget._id,
        order,
        claim: {
          id: "claim-" + order,
          bondId: "bond-" + order,
          dueTurn: 10,
          currencyCode: "USD",
          countryId: "US",
          amountLocal: 1.75,
          anchorRate: 1,
          holders: [
            { kind: "publicFloat", amountLocal: 1.25, amountAnchor: 1.25 },
            { kind: "publicFloat", amountLocal: 0.5, amountAnchor: 0.5 },
          ],
        },
      }));
      await db
        .collection<Document & { _id: string }>("sovereignCouponClaims")
        .insertMany([...rows].reverse());
      const prefetch = await loadSovereignCouponSettlementPrefetch(db, {
        budgets: [budget],
        turn: 11,
        receiptClaimIds: [],
      });
      const pass = await loadSovereignCouponPass(db, {
        turn: 11,
        forexEnabled: false,
        corporateQuotes: new Map(),
        prefetch,
        cashBounds: new Map([[budget._id, 50]]),
        budgets: [{ budget, bonds: [], anchorRate: 1 }],
      });
      expect(pass.get("US")?.claims).toEqual(rows.map((row) => row.claim));
      expect(pass.get("US")?.readyClaimIds.size).toBe(rows.length);
    } finally {
      await stopIsolatedMongod(mongo);
    }
  },
  60000
);

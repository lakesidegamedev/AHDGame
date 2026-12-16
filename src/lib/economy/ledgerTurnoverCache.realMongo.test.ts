import { Long, type Document } from "mongodb";
import { expect, it } from "vitest";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import {
  LEDGER_TURNOVER_BY_TURN_COLLECTION,
  loadLedgerTurnoverAndCount,
  prefetchLedgerHistory,
} from "./ledgerTurnoverCache";

it.skipIf(!REAL_MONGO_ENABLED)(
  "preserves cached turnover order, legacy counts, and late live entries across projections",
  async () => {
    const mongo = await startIsolatedMongod("ahd-ledger-turnover-", { monitorCommands: true });
    try {
      const { db, client } = mongo;
      const cache = db.collection<Document & { _id: number }>(LEDGER_TURNOVER_BY_TURN_COLLECTION);
      const computedAt = new Date();
      const accounts = [
        { account: "b", turnover: 0.1 },
        { account: "a", turnover: 8 },
      ];
      await cache.insertMany([
        { _id: 5, computedAt, accounts },
        { _id: 6, computedAt, accounts: [], entryCount: 0 },
        // The uncommon BSON long sends this projected row through the driver fallback.
        {
          _id: 7,
          computedAt,
          accounts: [{ account: "b", turnover: 0.2 }],
          entryCount: Long.fromNumber(1),
        },
      ]);
      const entries = db.collection("ledgerEntries");
      const live = { turn: 8, legs: [{ account: "b", role: "primary", anchorAmount: -0.3 }] };
      await entries.insertMany([{ turn: 5, legs: [] }, live]);
      const projections: Document[] = [];
      client.on("commandStarted", ({ command }) => {
        if (command.find === LEDGER_TURNOVER_BY_TURN_COLLECTION)
          projections.push(command.projection);
      });
      const history = prefetchLedgerHistory(db, 5, 9);
      expect(await history?.read).toBeDefined();
      expect(await cache.countDocuments({ _id: 5, entryCount: { $exists: false } })).toBe(1);
      const first = await loadLedgerTurnoverAndCount(db, 5, 9, history);
      expect(first.ledgerEntryCount).toBe(3);
      expect(first.ledgerTurnover).toEqual([
        { account: "b", turnover: 0.1 + 0.2 + 0.3 },
        { account: "a", turnover: 8 },
      ]);
      const next = prefetchLedgerHistory(db, 5, 9);
      expect(await next?.read).toBeDefined();
      await entries.insertOne({ turn: 9, legs: live.legs });
      const second = await loadLedgerTurnoverAndCount(db, 5, 9, next);
      expect(second.ledgerEntryCount).toBe(4);
      expect(second.ledgerTurnover[0]).toEqual({ account: "b", turnover: 0.1 + 0.2 + 0.6 });
      expect(projections.filter((p) => !p.names)).toEqual([{ entryCount: 1 }, { entryCount: 1 }]);
      expect(projections.filter((p) => p.names)).toEqual([
        expect.objectContaining({ names: "$accounts.account", amounts: "$accounts.turnover" }),
        expect.objectContaining({ names: "$accounts.account", amounts: "$accounts.turnover" }),
      ]);
      expect(await cache.findOne({ _id: 5 })).toEqual({
        _id: 5,
        accounts,
        computedAt,
        entryCount: 1,
      });
      // Each projection omits a different element. Equal column lengths
      // alone would silently credit the wrong account.
      await cache.updateOne(
        { _id: 6 },
        { $set: { accounts: [{ account: "b" }, { turnover: 20 }] } }
      );
      await expect(loadLedgerTurnoverAndCount(db, 5, 9)).rejects.toThrow(
        "Incomplete ledger turnover accounts at turn 6"
      );
    } finally {
      await stopIsolatedMongod(mongo);
    }
  }
);

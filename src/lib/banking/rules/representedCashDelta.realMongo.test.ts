import { expect, it } from "vitest";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { cashDeltaIsRepresented, representedCashDelta } from "./representedCashDelta";

it.skipIf(!REAL_MONGO_ENABLED)(
  "checks the live balance for rounding, lost amounts and overflow",
  async () => {
    const mongo = await startIsolatedMongod("ahd-live-cash-");
    try {
      const accounts = mongo.db.collection("producerEconomyAccounts");
      const balances = [
        undefined,
        null,
        0,
        0.1,
        -0.3,
        10,
        2 ** 47,
        2 ** 53,
        -(2 ** 53),
        Number.MAX_VALUE,
      ];
      const rows = balances.map((cash, index) => ({
        index,
        wallet: cash === undefined ? {} : { cash },
      }));
      await accounts.insertMany(rows);
      for (const delta of [0.01, -0.01, 0.25, 0.3, -1, 1, 2, Number.MAX_VALUE]) {
        const expected = rows.filter(({ wallet }) =>
          cashDeltaIsRepresented(wallet.cash ?? 0, delta)
        );
        const allowed = await accounts
          .find(representedCashDelta("wallet.cash", delta))
          .sort({ index: 1 })
          .toArray();
        expect(allowed.map((row) => row.index)).toEqual(expected.map((row) => row.index));
      }
      const guard = { index: 5, ...representedCashDelta("wallet.cash", 1) };
      expect(await accounts.countDocuments(guard)).toBe(1);
      await accounts.updateOne({ index: 5 }, { $set: { "wallet.cash": 2 ** 53 } });
      expect((await accounts.updateOne(guard, { $inc: { "wallet.cash": 1 } })).matchedCount).toBe(
        0
      );
    } finally {
      await stopIsolatedMongod(mongo);
    }
  }
);

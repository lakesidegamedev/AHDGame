import { Long, ObjectId } from "mongodb";
import { expect, it } from "vitest";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import {
  loadBalanceSnapshot,
  loadPreForexBalanceCheckpoint,
  writeBalanceSnapshot,
  writePreForexBalanceCheckpoint,
} from "./balanceSnapshot";

it.skipIf(!REAL_MONGO_ENABLED)(
  "keeps every investment wallet across batches and reads fresh cash after forex",
  async () => {
    const mongo = await startIsolatedMongod("ahd-balance-snapshot-");
    try {
      const { db } = mongo;
      const investors = Array.from({ length: 4110 }, (_, i) => ({
        _id: new ObjectId(),
        countryId: "US",
        nppInvestmentCashAnchor: i === 4096 ? Long.fromNumber(81) : i + 0.25,
      }));
      await db.collection("npps").insertMany(investors);
      const company = new ObjectId();
      await db.collection("corporations").insertOne({
        _id: company,
        liquidCapital: Long.fromNumber(125),
        pendingOperatingCash: 13,
        operatingReserveBalance: 2,
        liquidCurrencyCode: "GBP",
      });
      const rates = db.collection("exchangeRates");
      await rates.insertOne({ currencyCode: "GBP", rate: 2 });
      expect(await writePreForexBalanceCheckpoint(db, 9)).toBe(investors.length + 1);
      const before = await loadPreForexBalanceCheckpoint(db, 9);
      const expected = Object.fromEntries(
        investors.map(({ _id, nppInvestmentCashAnchor }) => [
          `npp:${_id}:USD`,
          Number(nppInvestmentCashAnchor),
        ])
      );
      const account = `corporation:${company}:GBP`;
      expect(before?.balances).toEqual({ [account]: 70, ...expected });
      await rates.updateOne({ currencyCode: "GBP" }, { $set: { rate: 4 } });
      await db
        .collection("npps")
        .updateOne({ _id: investors[4096]._id }, { $set: { nppInvestmentCashAnchor: 0 } });
      delete expected[`npp:${investors[4096]._id}:USD`];
      expect(await writeBalanceSnapshot(db, 9)).toBe(investors.length);
      expect((await loadBalanceSnapshot(db, 9))?.balances).toEqual({ [account]: 35, ...expected });
    } finally {
      await stopIsolatedMongod(mongo);
    }
  },
  30000
);

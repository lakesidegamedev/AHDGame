import { Long, ObjectId } from "mongodb";
import { expect, it } from "vitest";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { reconcileTurn } from "./reconcile";

it.skipIf(!REAL_MONGO_ENABLED)(
  "preserves primary movements and audit evidence across BSON paths",
  async () => {
    const mongo = await startIsolatedMongod("ahd-reconcile-");
    try {
      const { db } = mongo;
      const account = "corporation:example:USD";
      const balances = { [account]: 17 };
      await db.collection("balanceSnapshots").insertMany([
        { turn: 7, balances },
        { turn: 8, balances },
      ]);
      const entry = (emitSite: string, amount: number | Long) => ({
        _id: new ObjectId(),
        turn: 8,
        txType: "wire_transfer_out",
        emitSite,
        legs: [
          { account, currencyCode: "USD", amount, anchorAmount: amount, role: "primary" },
          {
            account: "character:recipient:USD",
            currencyCode: "USD",
            amount: -1,
            anchorAmount: -1,
            role: "contra",
          },
        ],
      });
      const first = entry("first", 1);
      const second = entry("second", Long.fromNumber(2));
      await db
        .collection("ledgerEntries")
        .insertMany([first, second, entry("first", 1), { ...entry("old", 42), turn: 7 }]);
      const report = await reconcileTurn(db, 8);
      expect(report?.entriesChecked).toBe(3);
      expect(report?.trialBalance.findings).toEqual([
        expect.objectContaining({
          entryId: second._id.toHexString(),
          anchorResidual: 1,
          nativeResidual: 1,
        }),
      ]);
      expect(report?.stockVsFlow.findings).toEqual([
        expect.objectContaining({
          account,
          ledgerDelta: 4,
          candidateEmitSites: ["wire_transfer_out@first", "wire_transfer_out@second"],
        }),
      ]);
    } finally {
      await stopIsolatedMongod(mongo);
    }
  },
  30000
);

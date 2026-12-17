import { ObjectId } from "mongodb";
import { expect, it } from "vitest";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { publishBankLoanInterestHistory } from "./publishLoanInterest";

it.skipIf(!REAL_MONGO_ENABLED)(
  "reads each projection once and checks every loan before publishing interest",
  async () => {
    const mongo = await startIsolatedMongod("ahd-interest-history-", { monitorCommands: true });
    try {
      const { db, client } = mongo;
      const companies = Array.from({ length: 150 }, () => ({
        _id: new ObjectId(),
        bankLoanInterestPaidByTurn: { "10": 42 },
        bankLoanInterestCurrencyByTurn: { "10": "USD" },
      }));
      await db.collection("corporations").insertMany(companies);
      const history = db.collection("corporationHistory");
      await history.insertMany(
        companies.map((c) => ({ corporationId: c._id, turn: 10, currencyCode: "USD" }))
      );
      const loans = companies.map((c) => ({
        borrowerId: c._id,
        borrowerType: "corporation",
        status: "current",
        originatedTurn: 1,
        lastProcessedTurn: 10,
      }));
      // A late second loan can disqualify an otherwise serviced borrower.
      await db
        .collection("bankLoans")
        .insertMany([...loans, { ...loans[0], status: "arrears", lastProcessedTurn: 9 }]);
      const commands: string[] = [];
      client.on("commandStarted", ({ commandName }) => commands.push(commandName));
      expect(await publishBankLoanInterestHistory(db, 10)).toBe(149);
      expect(commands).toEqual(["find", "find", "find", "update"]);
      expect(await history.countDocuments({ settledBankLoanInterestPaid: 42 })).toBe(149);
      expect(await history.findOne({ corporationId: companies[0]._id })).not.toHaveProperty(
        "settledBankLoanInterestPaid"
      );
    } finally {
      await stopIsolatedMongod(mongo);
    }
  }
);

import { ObjectId, type CommandStartedEvent } from "mongodb";
import { expect, it } from "vitest";
import { migration } from "@/lib/migrations/entries/2026-12-17-loan-quote-indexes";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { committedNamedLoanPaymentPerTurn } from "./lending";
import { sbaMarkets } from "./sbaOffer";

it.skipIf(!REAL_MONGO_ENABLED)(
  "looks up corporate debts and eligible loans without scanning the construction book",
  async () => {
    const mongo = await startIsolatedMongod("ahd-quote-index-", { monitorCommands: true });
    try {
      const { db, client } = mongo;
      const loans = db.collection("bankLoans");
      const borrowerId = new ObjectId();
      const sample = {
        borrowerType: "corporation",
        borrowerId,
        currency: "USD",
        principal: 100,
        outstanding: 100,
        termTurns: 240,
        originatedTurn: 88,
        status: "current",
        ratePercent: 9,
      };
      await loans.insertMany([
        ...Array.from({ length: 1200 }, () => ({
          ...sample,
          borrowerId: new ObjectId(),
          constructionCollateral: { sectorId: new ObjectId() },
        })),
        { ...sample, ratePercent: 1, originatedTurn: 99 },
        { ...sample, ratePercent: 5, originatedTurn: 76 },
        { ...sample, ratePercent: 6, status: "repaid" },
        { ...sample, ratePercent: 25, constructionCollateral: null },
        { ...sample, ratePercent: 25, sbaCountry: null },
        { ...sample, ratePercent: 25, sbaCountry: "US" },
        { ...sample, ratePercent: 25, originatedTurn: 100 },
        { ...sample, ratePercent: 25, originatedTurn: 75 },
        { ...sample, ratePercent: 25, borrowerType: "character" },
      ]);
      const filters: CommandStartedEvent["command"][] = [];
      client.on("commandStarted", (event) => {
        if (event.command.find === "bankLoans") filters.push(event.command.filter);
      });
      const read = async () => ({
        rate: (await sbaMarkets(db, 100, ["USD"])).get("USD"),
        debt: await committedNamedLoanPaymentPerTurn(
          db,
          { type: "corporation", id: borrowerId },
          100,
          "USD"
        ),
      });
      await migration.execute(db, { dryRun: true });
      expect(await loans.indexes()).toHaveLength(1);
      const before = await read();
      expect(before.rate).toBe(4);
      expect(before.debt).toBeGreaterThan(0);
      await migration.execute(db, { dryRun: false });
      await migration.execute(db, { dryRun: false });
      expect(await loans.indexes()).toHaveLength(3);
      filters.length = 0;
      expect(await read()).toEqual(before);
      expect(filters).toHaveLength(2);
      for (const filter of filters) {
        const { executionStats } = await loans.find(filter).explain("executionStats");
        expect(executionStats.totalDocsExamined).toBeLessThan(12);
        expect(executionStats.totalKeysExamined).toBeGreaterThan(0);
      }
    } finally {
      await stopIsolatedMongod(mongo);
    }
  }
);

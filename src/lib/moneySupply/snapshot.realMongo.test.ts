import { expect, it } from "vitest";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import {
  NEW_HOUSEHOLD_INCOME_KIND,
  HOUSEHOLD_SPENDING_POWER_KIND,
} from "@/lib/market/producerMarket/liveFundingRules";
import { newHouseholdIncomeMinted } from "./newHouseholdIncomeMinted";
import { snapshotMoneySupply } from "./snapshot";

it.skipIf(!REAL_MONGO_ENABLED)(
  "keeps wallet and mint totals across the default cursor boundary",
  async () => {
    const mongo = await startIsolatedMongod("ahd-money-supply-", { monitorCommands: true });
    try {
      const { db, client } = mongo;
      await db
        .collection<{ _id: string; moneySupplyEnabled: boolean }>("gameConfig")
        .insertOne({ _id: "default", moneySupplyEnabled: true });
      await db
        .collection<{ _id: string; countryId: string; externalBroadMoney: number }>("centralBanks")
        .insertOne({ _id: "US", countryId: "US", externalBroadMoney: 1 });
      await db.collection("producerEconomyAccounts").insertMany(
        Array.from({ length: 150 }, () => ({
          worldEpoch: "",
          currency: "USD",
          kind: "corporation",
          cash: 3,
        }))
      );
      await db.collection("corporations").insertMany(
        Array.from({ length: 150 }, () => ({
          countryId: "US",
          liquidCapital: 5,
          pendingOperatingCash: 1,
        }))
      );
      const move = (kind: string, turn: number, amount: number, status = "applied") => ({
        kind,
        turn,
        status,
        legs: [{ kind: "mint", amount, valuation: { currencyCode: "USD", localPerAnchor: 1 } }],
      });
      await db.collection("bankMoneyMoves").insertMany([
        move(NEW_HOUSEHOLD_INCOME_KIND, 22, 17),
        {
          ...move(NEW_HOUSEHOLD_INCOME_KIND, 23, 11),
          legs: [
            { kind: "credit", amount: 90, valuation: { currencyCode: "USD" } },
            { kind: "mint", amount: 7, valuation: { currencyCode: "USD", localPerAnchor: 2 } },
            { kind: "debit", amount: 90, valuation: { currencyCode: "USD" } },
            { kind: "mint", amount: 4, valuation: { currencyCode: "USD" } },
          ],
        },
        { kind: NEW_HOUSEHOLD_INCOME_KIND, turn: 23, status: "applied", legs: [] },
        move(NEW_HOUSEHOLD_INCOME_KIND, 23, 13, "pending"),
        move(HOUSEHOLD_SPENDING_POWER_KIND, 22, 5),
        move(HOUSEHOLD_SPENDING_POWER_KIND, 23, 7),
      ]);
      expect((await newHouseholdIncomeMinted(db, 23)).get("USD")).toStrictEqual({
        turn: 11,
        lifetime: 28,
        turnAnchor: 7.5,
      });
      const more: string[] = [];
      client.on("commandStarted", ({ commandName, command }) => {
        if (commandName === "getMore") more.push(command.collection);
      });
      expect(await snapshotMoneySupply(db, 23)).toBe(1);
      expect(more).toEqual([]);
      expect(await db.collection("moneySupplySnapshots").findOne({ turn: 23 })).toMatchObject({
        currencyCode: "USD",
        corporateLiquid: 1350,
        newHouseholdIncomeTurn: 11,
        newHouseholdIncomeLifetime: 28,
        householdSpendingPowerTurn: 7,
        householdSpendingPowerLifetime: 12,
      });
    } finally {
      await stopIsolatedMongod(mongo);
    }
  }
);

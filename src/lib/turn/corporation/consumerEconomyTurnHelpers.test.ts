import type { Db } from "mongodb";
import { describe, expect, it } from "vitest";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { loadConsumerEconomyPoolsAndBanks } from "./consumerEconomyTurnHelpers";

type BankRow = { _id: string; countryId?: string; externalBroadMoney?: number };

function dbWithBanks(banks: BankRow[]): Db {
  return {
    collection: (name: string) => ({
      find: () => ({ toArray: async () => (name === "centralBanks" ? banks : []) }),
    }),
  } as unknown as Db;
}

const countryCurrency = new Map<string, CurrencyCode>([["UK", "GBP"]]);
const rateOf = (code: string | null | undefined) => {
  if (code !== "GBP") throw new Error(`Funded producer turn requires an observed rate for ${code}`);
  return 0.5;
};
const load = (banks: BankRow[]) =>
  loadConsumerEconomyPoolsAndBanks(dbWithBanks(banks), countryCurrency, rateOf, {
    loadPools: false,
    loadBanks: true,
  });

describe("loadConsumerEconomyPoolsAndBanks", () => {
  it("ignores an empty central bank whose country has no currency in this world", async () => {
    const { centralBankExternalBroadMoneyByCountry: money } = await load([
      { _id: "UK", countryId: "UK", externalBroadMoney: 100 },
      { _id: "MX", countryId: "MX" },
    ]);
    expect([...money]).toEqual([["UK", 200]]);
  });

  it("still stops when a central bank holds money that cannot be valued", async () => {
    await expect(load([{ _id: "MX", countryId: "MX", externalBroadMoney: 100 }])).rejects.toThrow(
      "requires an observed rate for undefined"
    );
  });
});

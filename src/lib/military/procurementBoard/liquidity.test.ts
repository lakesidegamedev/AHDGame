import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { loadBoardLiquidity } from "./liquidity";

type Rows = Record<string, unknown>;

/** Enough of a Db for the four reads the loader makes, keyed by collection name. */
function fakeDb(data: { supply: Rows[]; cap: Rows | null; wealth: Rows[]; rates: Rows[] }): Db {
  const table: Record<string, Rows[]> = {
    moneySupplySnapshots: data.supply,
    marketCapHistory: data.cap ? [data.cap] : [],
    wealthListSnapshots: data.wealth,
    exchangeRates: data.rates,
  };
  return {
    collection: (name: string) => ({
      findOne: async () => (name === "moneySupplySnapshots" ? { turn: 42 } : (data.cap ?? null)),
      find: () => ({ toArray: async () => table[name] ?? [] }),
    }),
  } as unknown as Db;
}

describe("loadBoardLiquidity", () => {
  it("sums a currency's corporate cash across banks and converts ₳ wealth at the local rate", async () => {
    const db = fakeDb({
      supply: [
        { currencyCode: "USD", corporateLiquid: 500 },
        { currencyCode: "USD", corporateLiquid: 250 },
        { currencyCode: "GBP", corporateLiquid: 900 },
      ],
      cap: { globalMarketCap: 10_000, exchangeCaps: { nyse: { marketCap: 4_000 } } },
      wealth: [{ _id: "nyse", entries: [{ cashValue: 100 }, { cashValue: 50 }] }],
      rates: [{ currencyCode: "GBP", rate: 2 }],
    });

    const map = await loadBoardLiquidity(db, { countryIds: ["US"] });
    expect(map.get("US")).toEqual({
      corporateCash: 750,
      playerCash: 150,
      marketCap: 4_000,
    });
  });

  it("converts player and listed value into the country's own currency", async () => {
    const db = fakeDb({
      supply: [],
      cap: { globalMarketCap: 8_000, exchangeCaps: { ftse: { marketCap: 1_000 } } },
      wealth: [{ _id: "ftse", entries: [{ cashValue: 300 }] }],
      rates: [{ currencyCode: "GBP", rate: 3 }],
    });

    const map = await loadBoardLiquidity(db, { countryIds: ["UK"] });
    expect(map.get("UK")).toEqual({
      corporateCash: 0,
      playerCash: 900,
      marketCap: 3_000,
    });
  });

  // A venue with no cap row of its own still shares the world's listed value rather than
  // pricing the country as if it had no market at all.
  it("falls back to the global cap for a venue with no row", async () => {
    const db = fakeDb({
      supply: [],
      cap: { globalMarketCap: 5_000, exchangeCaps: {} },
      wealth: [],
      rates: [],
    });

    const map = await loadBoardLiquidity(db, { countryIds: ["US"] });
    expect(map.get("US")?.marketCap).toBe(5_000);
  });

  it("reads nothing for an empty country list", async () => {
    const db = fakeDb({ supply: [], cap: null, wealth: [], rates: [] });
    expect((await loadBoardLiquidity(db, { countryIds: [] })).size).toBe(0);
  });
});

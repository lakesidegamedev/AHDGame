import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { buildCountryMarketHistory } from "./countryMarketHistory";
import { getExchangeApiKey } from "@/lib/stockExchange/rules/exchangeRegistry";

describe("country market history", () => {
  it("uses the country's exchange and completed-turn window, without inventing missing points", async () => {
    const db = createInMemoryDb();
    const jp = getExchangeApiKey("JP")!;
    db.seed("gameState", [{ _id: "current", currentTurn: 125 }]);
    db.seed("marketCapHistory", [
      { _id: "a", turn: 1, exchangeCaps: { [jp]: { marketCap: 1 } }, nyseMarketCap: 90 },
      { _id: "b", turn: 6, exchangeCaps: { [jp]: { marketCap: 0 } }, nyseMarketCap: 90 },
      { _id: "c", turn: 7, exchangeCaps: { nyse: { marketCap: 100 } }, nyseMarketCap: 100 },
      { _id: "d", turn: 8, exchangeCaps: { [jp]: { marketCap: 30 } }, nyseMarketCap: 120 },
      { _id: "e", turn: 126, exchangeCaps: { [jp]: { marketCap: 999 } }, nyseMarketCap: 999 },
    ]);
    const result = await buildCountryMarketHistory(db as unknown as Db, "JP", 120);
    expect(result.exchange).toBe(jp);
    expect(result.points).toEqual([
      { turn: 6, year: null, marketCap: 0 },
      { turn: 8, year: null, marketCap: 30 },
    ]);
    expect((await buildCountryMarketHistory(db as unknown as Db, "JP", 120, 7)).points).toEqual([
      { turn: 1, year: null, marketCap: 1 },
      { turn: 6, year: null, marketCap: 0 },
    ]);
  });
  it("uses only matching US legacy data and returns empty for a state register", async () => {
    const db = createInMemoryDb();
    db.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
    db.seed("marketCapHistory", [
      { _id: "a", turn: 8, nyseMarketCap: 45, ftseMarketCap: 60 },
      { _id: "b", turn: 9, ftseMarketCap: 70 },
    ]);
    expect((await buildCountryMarketHistory(db as unknown as Db, "US")).points).toEqual([
      { turn: 8, year: null, marketCap: 45 },
    ]);
    expect((await buildCountryMarketHistory(db as unknown as Db, "CN")).points).toEqual([]);
  });
});

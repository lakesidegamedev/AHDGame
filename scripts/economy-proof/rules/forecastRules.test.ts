import { describe, expect, it } from "vitest";
import { checkForecast } from "./forecastRules";

const outcome = (turn: number, price: number) => ({
  turn,
  clearingPrices: { steel: price },
  books: [],
});

describe("checkForecast", () => {
  it("measures the miss against the turn that really happened", () => {
    const run = [{ turn: 11, metrics: { "level.price": 110 }, residuals: {} }];
    const rows = checkForecast([run], [outcome(11, 100), outcome(12, 100)]);
    expect(rows).toHaveLength(1);
    expect(rows[0].miss).toBeCloseTo(0.1);
  });

  it("has nothing to say before those turns happen", () => {
    expect(checkForecast([[{ turn: 11, metrics: {}, residuals: {} }]], [])).toEqual([]);
  });
});

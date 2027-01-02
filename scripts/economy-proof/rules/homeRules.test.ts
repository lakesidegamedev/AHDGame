import { describe, expect, it } from "vitest";
import { homeLines, type HomeTurn } from "./homeRules";

const turn = (caFood: number, price = 10): HomeTurn => ({
  prices: { food: price, energy: 1 },
  homes: {
    CA: { food: { asked: 100, got: caFood }, energy: { asked: 50, got: 50 } },
    US: { food: { asked: 1000, got: 1000 } },
  },
});

describe("families by country", () => {
  it("names the country and good that move, and leaves out those that do not", () => {
    const text = homeLines([turn(5), turn(5)], [turn(5), turn(25)]).join("\n");
    expect(text).toContain("| CA | +0.0% | +200.0% | 10% to 29% |");
    expect(text).toContain("| CA food | 5 | 25 | 5% to 25% |");
    expect(text).not.toContain("US");
  });

  it("does not let a big country crowd out a small one", () => {
    const big = (got: number): HomeTurn => {
      const one = turn(got === 900 ? 5 : 25);
      return { ...one, homes: { ...one.homes, US: { food: { asked: got, got } } } };
    };
    const text = homeLines([big(900)], [big(999)]).join("\n");
    expect(text).toContain("| CA food |");
    expect(text).not.toContain("| US food |");
  });

  it("does not read a dearer good as more of it", () => {
    expect(homeLines([turn(5)], [turn(5, 20)]).join("\n")).toContain("No country's families");
  });

  it("says nothing without turns", () => expect(homeLines([], [])).toEqual([]));
});

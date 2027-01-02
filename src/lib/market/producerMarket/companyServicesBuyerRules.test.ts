import { describe, expect, it } from "vitest";
import {
  COMPANY_SERVICES_BASKET,
  OVERHEAD_SERVICES_SHARE,
  PROJECT_SPEND_TURNS,
  companyServicesBuyerFunding,
  siteOverheadPerTurn,
} from "./companyServicesBuyerRules";

const fund = (
  overhead: [string, number][],
  payments: { countryId: string; turn: number; amountAnchor: number }[] = [],
  turn = 100
) => companyServicesBuyerFunding({ overheadByCountry: new Map(overhead), payments, turn });

describe("company services buyer", () => {
  it("has a basket that sums to one", () => {
    const total = Object.values(COMPANY_SERVICES_BASKET).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1, 12);
  });

  it("spends the set share of overhead in the country that paid it", () => {
    const [us, ...rest] = fund([
      ["US", 1000],
      ["UK", 0],
    ]);
    expect(rest).toEqual([]);
    expect(us.countryId).toBe("US");
    expect(us.fundingLocal).toBeCloseTo(1000 * OVERHEAD_SERVICES_SHARE, 9);
    expect(us.lines.reduce((s, l) => s + l.amountLocal, 0)).toBeCloseTo(us.fundingLocal, 9);
  });

  it("spends a research or retooling payment in full, once, after the turn it was paid", () => {
    const payment = [{ countryId: "CA", turn: 100, amountAnchor: 240 }];
    expect(fund([], payment, 100)).toEqual([]);
    let spent = 0;
    for (let t = 100; t <= 100 + PROJECT_SPEND_TURNS + 5; t++)
      spent += fund([], payment, t)[0]?.fundingLocal ?? 0;
    expect(spent).toBeCloseTo(240, 9);
  });

  it("ignores bad and negative amounts", () => {
    expect(fund([["US", Number.NaN]], [{ countryId: "US", turn: 99, amountAnchor: -5 }])).toEqual(
      []
    );
  });

  it("turns a site's daily local overhead into base money per turn, for last turn only", () => {
    const books = { source: "funded", turn: 99, managementOverhead: 4800 };
    expect(siteOverheadPerTurn(books, 99, 2)).toBe(100);
    expect(siteOverheadPerTurn(books, 98, 2)).toBe(0);
    expect(siteOverheadPerTurn(books, 99, undefined)).toBe(0);
    expect(siteOverheadPerTurn({ ...books, source: "legacy" }, 99, 2)).toBe(0);
  });
});

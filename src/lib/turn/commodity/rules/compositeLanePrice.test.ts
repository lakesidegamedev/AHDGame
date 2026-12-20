import { describe, expect, it } from "vitest";
import type { CountryLedger } from "../ledgerTypes";
import { resolveTradedGlobalLanePrice } from "./compositeLanePrice";

function ledger(rows: Record<string, { supply: number; demand: number }>): CountryLedger {
  return new Map(
    Object.entries(rows).map(([countryId, bal]) => [
      countryId,
      new Map([["freight" as const, bal]]),
    ])
  );
}

describe("resolveTradedGlobalLanePrice", () => {
  it("prefers the direct world lane price when present", () => {
    const price = resolveTradedGlobalLanePrice({
      commodity: "food",
      laneClearingPrices: {
        "food|world": 145,
        "food|country:US": 210,
      },
      byCountry: new Map([["US", new Map([["food", { supply: 100, demand: 100 }]])]]),
    });
    expect(price).toBe(145);
  });

  it("computes a supply-weighted composite across country lanes for country-book services", () => {
    const price = resolveTradedGlobalLanePrice({
      commodity: "freight",
      laneClearingPrices: {
        "freight|country:US": 4000,
        "freight|country:DE": 2000,
      },
      byCountry: ledger({
        US: { supply: 300, demand: 250 },
        DE: { supply: 100, demand: 120 },
      }),
    });
    expect(price).toBeCloseTo((4000 * 300 + 2000 * 100) / 400, 6);
  });

  it("falls back to demand-activity or equal weight when supply is zero", () => {
    const byDemand = resolveTradedGlobalLanePrice({
      commodity: "freight",
      laneClearingPrices: {
        "freight|country:US": 4000,
        "freight|country:DE": 2000,
      },
      byCountry: ledger({
        US: { supply: 0, demand: 300 },
        DE: { supply: 0, demand: 100 },
      }),
    });
    expect(byDemand).toBeCloseTo(3500, 6);

    const equal = resolveTradedGlobalLanePrice({
      commodity: "freight",
      laneClearingPrices: {
        "freight|country:US": 4000,
        "freight|country:DE": 2000,
      },
      byCountry: ledger({
        US: { supply: 0, demand: 0 },
        DE: { supply: 0, demand: 0 },
      }),
    });
    expect(equal).toBeCloseTo(3000, 6);
  });

  it("returns undefined when no valid traded lane price exists", () => {
    expect(
      resolveTradedGlobalLanePrice({
        commodity: "freight",
        laneClearingPrices: { "freight|country:US": 0 },
        byCountry: ledger({ US: { supply: 10, demand: 10 } }),
      })
    ).toBeUndefined();
  });
});

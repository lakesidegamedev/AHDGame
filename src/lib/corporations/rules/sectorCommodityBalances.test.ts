import { describe, expect, it } from "vitest";
import {
  buildSectorCommodityBalances,
  sectorTariffBlendPercentages,
} from "./sectorCommodityBalances";

const states = new Map([
  ["CA", "US"],
  ["NY", "US"],
  ["ON", "CA"],
]);

const healthcare = {
  commodity: "healthcare_services" as const,
  globalSupply: 40,
  globalDemand: 90,
  stateSupply: { CA: 10, NY: 12, ON: 18 },
  stateDemand: { CA: 15, NY: 20, ON: 25 },
};

describe("buildSectorCommodityBalances", () => {
  it("uses national demand including federal purchases without adding them to the host state's demand", () => {
    const balances = buildSectorCommodityBalances(
      [{ ...healthcare, nationalSupply: { US: 22 }, nationalDemand: { US: 65 } }],
      "CA",
      "US",
      states
    );

    expect(balances.globalBalances.get(healthcare.commodity)).toEqual({ supply: 40, demand: 90 });
    expect(balances.nationalBalancesByCountry.get("US")?.get(healthcare.commodity)).toEqual({
      supply: 22,
      demand: 65,
    });
    expect(balances.stateBalances.get(healthcare.commodity)).toEqual({ supply: 10, demand: 15 });
  });

  it("sums only domestic states for old records and defaults a missing host state to zero", () => {
    const balances = buildSectorCommodityBalances([healthcare], "TX", "US", states);
    expect(balances.nationalBalancesByCountry.get("US")?.get(healthcare.commodity)).toEqual({
      supply: 22,
      demand: 35,
    });
    expect(balances.nationalBalancesByCountry.has("CA")).toBe(false);
    expect(balances.stateBalances.get(healthcare.commodity)).toEqual({ supply: 0, demand: 0 });
  });

  it("preserves a stored zero and does not backfill the other national field from state data", () => {
    const balances = buildSectorCommodityBalances(
      [{ ...healthcare, nationalDemand: { US: 0 } }],
      "CA",
      "US",
      states
    );
    expect(balances.nationalBalancesByCountry.get("US")?.get(healthcare.commodity)).toEqual({
      supply: 0,
      demand: 0,
    });
  });

  it("returns empty maps when no commodities have been priced", () => {
    expect(buildSectorCommodityBalances([], "CA", "US", states)).toEqual({
      globalBalances: new Map(),
      nationalBalancesByCountry: new Map(),
      stateBalances: new Map(),
    });
  });
});

describe("sectorTariffBlendPercentages", () => {
  it("shows weights as independently rounded percentages", () => {
    expect(
      sectorTariffBlendPercentages({
        globalWeight: 0.50234,
        nationalWeight: 0.25156,
        localWeight: 0.2461,
      })
    ).toEqual({ global: 50.23, national: 25.16, local: 24.61 });
  });
});

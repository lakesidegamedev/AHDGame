import { describe, expect, it } from "vitest";
import { calculateMoneyAggregates, annualizedMoneyGrowthPct } from "./rules/calculate";
import {
  addCentralBankMoney,
  addComponent,
  addHouseholdMoneyFromDemography,
  effectiveExternalBroadMoney,
  emptyComponents,
  governmentLiquidFromTreasury,
} from "@/lib/moneySupply/rules/assemble";

describe("governmentLiquidFromTreasury", () => {
  it("counts only positive surplus cash — never mirrors debt principal", () => {
    // Seeded indebted treasury: treasuryBalance === -debt.principal by design.
    expect(governmentLiquidFromTreasury(-4_200_000_000_000)).toBe(0);
    expect(governmentLiquidFromTreasury(0)).toBe(0);
    expect(governmentLiquidFromTreasury(750_000)).toBe(750_000);
  });
});

describe("effectiveExternalBroadMoney", () => {
  it("counts stored external deposits at face value", () => {
    expect(effectiveExternalBroadMoney(240)).toBe(240);
    expect(effectiveExternalBroadMoney(-1)).toBe(0);
    expect(effectiveExternalBroadMoney(Number.NaN)).toBe(0);
  });
});

describe("household demography derivation", () => {
  it("builds household money from state population × median income, including countries outside NATIONAL_SCOPE", () => {
    const byCurrency = new Map();
    addHouseholdMoneyFromDemography(
      byCurrency,
      [
        { _id: "Île-de-France", countryId: "FR", population: 8_000_000 },
        { _id: "federal", countryId: "US", population: 158_000_000 }, // national synthetic — skipped
        { _id: "CA", countryId: "US", population: 12_000_000 },
      ],
      [
        { _id: "Île-de-France", economic: { medianIncome: { value: 30_000 } } },
        { _id: "federal", economic: { medianIncome: { value: 3_900 } } },
        { _id: "CA", economic: { medianIncome: { value: 4_500 } } },
      ]
    );

    const fr = byCurrency.get("FRF");
    const us = byCurrency.get("USD");
    expect(fr?.estimatedHouseholdLiquid).toBeCloseTo((8_000_000 / 3.2) * 30_000 * 0.15);
    expect(fr?.estimatedHouseholdSavings).toBeCloseTo((8_000_000 / 3.2) * 30_000 * 0.6);
    // Only CA contributes — the federal synthetic row is excluded.
    expect(us?.estimatedHouseholdLiquid).toBeCloseTo((12_000_000 / 3.2) * 4_500 * 0.15);
  });
});

describe("M2 responds to domestic components", () => {
  it("raises M2 when corporate liquid capital rises", () => {
    const byCurrency = new Map();
    addCentralBankMoney(byCurrency, [
      { countryId: "US", externalBroadMoney: 240_000_000_000, netMoneyCreatedLifetime: 0 },
    ]);
    addComponent(byCurrency, "USD", "corporateLiquid", 10_000_000_000);
    const before = calculateMoneyAggregates(byCurrency.get("USD")!);

    addComponent(byCurrency, "USD", "corporateLiquid", 5_000_000_000);
    const after = calculateMoneyAggregates(byCurrency.get("USD")!);

    expect(after.m2).toBe(before.m2 + 5_000_000_000);
    expect(after.corporateLiquid).toBe(15_000_000_000);
    // Growth over a 12-turn lag is non-zero — the frozen-constant regression.
    expect(annualizedMoneyGrowthPct(before.m2, after.m2, 12)).toBeGreaterThan(0);
  });

  it("keeps demographic estimates out of the stored money total", () => {
    const byCurrency = new Map();
    const seeded = 239_940_000_000;
    addCentralBankMoney(byCurrency, [
      { countryId: "US", externalBroadMoney: seeded, netMoneyCreatedLifetime: 0 },
    ]);
    addHouseholdMoneyFromDemography(
      byCurrency,
      [{ _id: "CA", countryId: "US", population: 158_000_000 }],
      [{ _id: "CA", economic: { medianIncome: { value: 3_900 } } }]
    );
    const agg = calculateMoneyAggregates(byCurrency.get("USD") ?? emptyComponents());
    expect(agg.estimatedHouseholdLiquid).toBeGreaterThan(0);
    expect(agg.householdLiquid).toBe(0);
    expect(agg.estimatedHouseholdSavings).toBeGreaterThan(0);
    expect(agg.householdSavings).toBe(0);
    expect(agg.externalBroadMoney).toBeCloseTo(seeded);
    expect(agg.m2).toBe(seeded);
  });

  it("records retained central-bank FX cash by denomination without changing M2", () => {
    const byCurrency = new Map();
    addCentralBankMoney(byCurrency, [
      {
        countryId: "US",
        externalBroadMoney: 100,
        reserveBalance: 40,
        forexRevenue: 25,
        spreadFeeReserveBalances: { GBP: 50 },
      },
    ]);

    const usd = calculateMoneyAggregates(byCurrency.get("USD") ?? emptyComponents());
    const gbp = calculateMoneyAggregates(byCurrency.get("GBP") ?? emptyComponents());

    expect(usd.centralBankForexRevenue).toBe(25);
    expect(usd.bankReserves).toBe(40);
    expect(usd.m2).toBe(100);
    expect(gbp.centralBankSpreadReserves).toBe(50);
    expect(gbp.m2).toBe(0);
  });
});

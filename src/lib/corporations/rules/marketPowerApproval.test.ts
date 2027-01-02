import { describe, expect, it } from "vitest";
import {
  MARKET_POWER_APPROVAL_CAP,
  addMarketPower,
  marketPowerApprovalModifier,
  marketPowerPressure,
} from "./marketPowerApproval";
import type { MonopolyChargeTotals } from "./monopolyChargeReceipts";

const site = { countryId: "US", commodity: "steel", priceMarkup: 0.3 };

describe("anger at dominant companies", () => {
  it("weighs each site by its sales, so a small monopoly barely registers", () => {
    const small: MonopolyChargeTotals = new Map();
    addMarketPower(small, { ...site, sales: 1, marketSharePercent: 100 });
    addMarketPower(small, { ...site, sales: 99, marketSharePercent: 5 });
    const large: MonopolyChargeTotals = new Map();
    addMarketPower(large, { ...site, sales: 99, marketSharePercent: 100 });
    addMarketPower(large, { ...site, sales: 1, marketSharePercent: 5 });
    expect(marketPowerPressure(small).get("US")).toBeLessThan(2);
    expect(marketPowerPressure(large).get("US")).toBeGreaterThan(80);
  });

  it("costs nothing in a competitive market and never more than the cap", () => {
    expect(marketPowerApprovalModifier(undefined)).toBeNull();
    expect(marketPowerApprovalModifier(Number.NaN)).toBeNull();
    expect(marketPowerApprovalModifier(10)).toBeNull();
    expect(marketPowerApprovalModifier(30)?.effect).toBe(-1);
    expect(marketPowerApprovalModifier(100)?.effect).toBe(-MARKET_POWER_APPROVAL_CAP);
  });

  it("skips sites without sales", () => {
    const totals: MonopolyChargeTotals = new Map();
    addMarketPower(totals, { ...site, sales: 0, marketSharePercent: 100 });
    addMarketPower(totals, { ...site, sales: Number.NaN, marketSharePercent: 100 });
    expect(marketPowerPressure(totals).size).toBe(0);
  });
});

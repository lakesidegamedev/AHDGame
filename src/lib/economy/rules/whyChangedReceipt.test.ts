import { describe, expect, it } from "vitest";
import {
  buildNationalEconomyWhyChangedReceipt,
  buildSectorWhyChangedReceipt,
  classifyCreditRisk,
} from "./whyChangedReceipt";

describe("whyChangedReceipt", () => {
  it("surfaces top 3 plain-English drivers and credit risk badge for a sector", () => {
    const receipt = buildSectorWhyChangedReceipt({
      soldFraction: 0.55,
      operatingProfit: -250_000,
      pricingPosture: null,
      autoPricingStance: "undercut",
      leverageRatio: 3.4,
      runFullToStockpile: true,
    });
    expect(receipt.drivers).toHaveLength(3);
    expect(receipt.drivers[0]!.label).toBe("Operating at a loss");
    expect(receipt.badge?.label).toContain("Takeover Risk");
    expect(classifyCreditRisk(1.0)).toBe("healthy");
    expect(classifyCreditRisk(2.0)).toBe("stretched");
    expect(classifyCreditRisk(3.5)).toBe("takeover_risk");
  });

  it("builds a top-3 plain-English receipt for national macro metrics", () => {
    const receipt = buildNationalEconomyWhyChangedReceipt({
      gdpGrowthPct: 2.8,
      sectorGrowthPct: 3.2,
      potentialGrowthPct: 2.1,
      inflationPct: 6.5,
      primeRatePct: 7.0,
      avgTariffPct: 18,
      tradeGrowthPct: -1.4,
    });
    expect(receipt.drivers).toHaveLength(3);
    expect(receipt.badge?.label).toBe("Growing");
    expect(receipt.drivers.some((d) => d.label.includes("inflation"))).toBe(true);
  });

  it("warns when a sector sells out inside an oversupplied local market", () => {
    const glut = buildSectorWhyChangedReceipt({
      soldFraction: 1,
      marketSupply: 7_093_063_524,
      marketDemand: 5_435_235_496,
      marketScopeLabel: "state",
    });
    expect(glut.drivers[0]!.label).toBe("Sold out in oversupplied market");
    expect(glut.drivers[0]!.tone).toBe("negative");
    expect(glut.drivers[0]!.detail).toContain("31% oversupplied");
    expect(glut.drivers[0]!.detail).toContain("7.09B vs 5.44B");

    const balanced = buildSectorWhyChangedReceipt({
      soldFraction: 1,
      marketSupply: 5_400_000_000,
      marketDemand: 5_435_235_496,
      marketScopeLabel: "state",
    });
    expect(balanced.drivers[0]!.label).toBe("Sold out");
    expect(balanced.drivers[0]!.tone).toBe("positive");
  });
});

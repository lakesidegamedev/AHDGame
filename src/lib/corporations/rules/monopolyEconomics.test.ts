import { describe, expect, it } from "vitest";
import { assessMonopolyEconomics } from "./monopolyEconomics";

describe("assessMonopolyEconomics", () => {
  it("rewards natural monopolies with scale cost savings instead of penalties", () => {
    const res = assessMonopolyEconomics({
      commodity: "energy",
      marketShare: 0.9,
      priceMarkup: 0.02,
      rdIntensity: 0.3,
    });
    expect(res.tier).toBe("natural_monopoly");
    expect(res.operatingCostMultiplier).toBeLessThan(0.9);
    expect(res.antitrustPressure).toBe(0);
  });

  it("applies X-inefficiency bloat and antitrust heat to uncontested non-natural monopolies, offset by R&D", () => {
    const lazy = assessMonopolyEconomics({
      commodity: "steel",
      marketShare: 0.85,
      priceMarkup: 0.25,
      rdIntensity: 0,
      contested: false,
    });
    const innovator = assessMonopolyEconomics({
      commodity: "steel",
      marketShare: 0.85,
      priceMarkup: 0.25,
      rdIntensity: 0.9,
      contested: false,
    });
    expect(lazy.tier).toBe("uncontested_monopoly");
    expect(lazy.operatingCostMultiplier).toBeGreaterThan(1.05);
    expect(innovator.operatingCostMultiplier).toBeLessThan(lazy.operatingCostMultiplier);
    expect(innovator.rdBreakthroughMultiplier).toBeGreaterThan(1.3);
    expect(lazy.antitrustPressure).toBeGreaterThan(40);
  });
});

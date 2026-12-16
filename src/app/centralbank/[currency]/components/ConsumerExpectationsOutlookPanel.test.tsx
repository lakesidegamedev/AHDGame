import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { simulateBaselineInflationOutlook } from "@/lib/budget/rules/inflationOutlook";
import { ConsumerExpectationsOutlookPanel } from "./ConsumerExpectationsOutlookPanel";

describe("ConsumerExpectationsOutlookPanel", () => {
  it("renders expected CPI, durable demand shift, real rate, and 12-turn projection without dashes", () => {
    const outlook = simulateBaselineInflationOutlook({
      v2Inputs: {
        targetInflation: 2.0,
        neutralPrimeRate: 2.8,
        unemployment: 5.5,
        gdpGrowth: 1.0,
        primeRate: 3.5,
        effectivePrimeRate: 3.5,
        surplusToGdp: -0.01,
        tariffRate: 3.0,
        wageGrowth: 1.5,
        commodityPressure: -0.08,
        shortagePressure: 0,
        forexPressure: 0,
        savingsPressure: -0.05,
        previousInflation: -1.8,
        policyStancePressure: 0,
        moneySupplyGrowthPct: 0.5,
        moneyGrowthCoeff: 0.16,
        centralBankScrutiny: 30,
      },
      expectedInflation: -1.5,
      offTargetInflationStreak: -10,
      forwardGuidance: "neutral",
      horizonTurns: 12,
    });

    const html = renderToStaticMarkup(
      <ConsumerExpectationsOutlookPanel outlook={outlook} enabled={true} />
    );

    expect(html).toContain("Consumer expectations &amp; macro outlook");
    expect(html).toContain("-1.50%");
    expect(html).toContain("-15% deferred");
    expect(html).toContain("+5.00");
    expect(html).toContain("12-turn CPI projection");
    expect(html).toContain("Next turn");
    expect(html).toContain("up to 12 turns");
    expect(html).toContain("-45%");
    expect(html).toContain("+30%");
    expect(html).not.toContain("PREVIEW");
    expect(html).not.toMatch(/[—–]/);
  });

  it("shows PREVIEW badge when feature flag is off", () => {
    const outlook = simulateBaselineInflationOutlook({
      v2Inputs: {
        targetInflation: 2.0,
        neutralPrimeRate: 2.8,
        unemployment: 5.0,
        gdpGrowth: 2.0,
        primeRate: 2.8,
        effectivePrimeRate: 2.8,
        surplusToGdp: -0.02,
        tariffRate: 3.0,
        wageGrowth: 2.5,
        commodityPressure: 0,
        shortagePressure: 0,
        forexPressure: 0,
        savingsPressure: 0,
        previousInflation: 2.0,
        policyStancePressure: 0,
        moneySupplyGrowthPct: 2.0,
        moneyGrowthCoeff: 0.14,
        centralBankScrutiny: 0,
      },
      expectedInflation: 2.0,
      offTargetInflationStreak: 0,
      forwardGuidance: "neutral",
      horizonTurns: 6,
    });

    const html = renderToStaticMarkup(
      <ConsumerExpectationsOutlookPanel outlook={outlook} enabled={false} />
    );

    expect(html).toContain("PREVIEW");
    expect(html).toContain("Normal (0%)");
    expect(html).toContain("On track near target");
  });
});

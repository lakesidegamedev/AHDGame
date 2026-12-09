import { describe, expect, it } from "vitest";
import { calculateInflationWithBreakdown, type InflationInputs } from "@/lib/budget/inflation";
import { commodityShortagePressureForCountry } from "@/lib/turn/rules/commodityInflationPressure";
import { classifyInflationRegime } from "./inflationRegimeV2";

function runTurns(
  turns: number,
  initialInflation: number,
  buildInputs: (turn: number, prevInflation: number) => InflationInputs
): number[] {
  const path: number[] = [];
  let prev = initialInflation;
  for (let t = 0; t < turns; t++) {
    const res = calculateInflationWithBreakdown(buildInputs(t, prev));
    prev = res.rate;
    path.push(res.rate);
  }
  return path;
}

function sumBreakdown(b: ReturnType<typeof calculateInflationWithBreakdown>["breakdown"]): number {
  return (
    b.base +
    b.unemployment +
    b.gdp +
    b.monetary +
    b.fiscal +
    b.tariff +
    b.wage +
    b.commodity +
    (b.shortage ?? 0) +
    b.forex +
    b.savings +
    b.housing +
    b.policy +
    (b.moneySupply ?? 0) +
    (b.expectations ?? 0) +
    b.inertia
  );
}

describe("Inflation & Hyperinflation V2 regime", () => {
  it("stays byte-identical to V1 when regimeV2Enabled is false or omitted", () => {
    const baseInputs: InflationInputs = {
      targetInflation: 2.0,
      neutralPrimeRate: 2.8,
      unemployment: 4.5,
      gdpGrowth: 2.4,
      primeRate: 4.25,
      surplusToGdp: -0.05,
      tariffRate: 5.0,
      wageGrowth: 3.5,
      commodityPressure: 0.4,
      shortagePressure: 1.8,
      forexPressure: 0.4,
      savingsPressure: 0.1,
      previousInflation: 6.0,
      moneySupplyGrowthPct: 25.0,
      moneyGrowthCoeff: 0.16,
    };

    const offImplicit = calculateInflationWithBreakdown(baseInputs);
    const offExplicit = calculateInflationWithBreakdown({
      ...baseInputs,
      regimeV2Enabled: false,
    });
    expect(offExplicit).toEqual(offImplicit);
    expect(offImplicit.breakdown.shortage).toBeUndefined();
    expect(offImplicit.breakdown.expectations).toBeUndefined();
  });

  it("keeps a healthy balanced economy calmly anchored near target", () => {
    const path = runTurns(24, 2.5, (_t, prev) => ({
      regimeV2Enabled: true,
      targetInflation: 2.0,
      neutralPrimeRate: 2.8,
      unemployment: 4.8,
      gdpGrowth: 2.2,
      primeRate: 3.5,
      surplusToGdp: -0.03,
      tariffRate: 3.0,
      wageGrowth: 2.8,
      commodityPressure: 0.02,
      shortagePressure: 0,
      forexPressure: 0,
      savingsPressure: 0,
      previousInflation: prev,
      moneySupplyGrowthPct: 3.0,
      moneyGrowthCoeff: 0.14,
    }));

    const finalRate = path[path.length - 1];
    expect(finalRate).toBeGreaterThanOrEqual(1.5);
    expect(finalRate).toBeLessThanOrEqual(3.8);
    expect(classifyInflationRegime(finalRate, 2.0)).toBe("anchored");
  });

  it("turns chronic shortages + passive 4% Fed into dangerous high inflation, which active Fed tightening cools", () => {
    // Simulate severe economy-wide shortages (19/27 commodities short, ~2.0x D/S)
    const shortageSnaps = [
      ...Array.from({ length: 19 }, (_, i) => ({
        commodity:
          i < 5 ? ["food", "energy", "housing", "healthcare", "consumer_goods"][i] : `c${i}`,
        nationalSupply: { US: 100 },
        nationalDemand: { US: 210 },
        lookbackTurns: 24,
      })),
      ...Array.from({ length: 8 }, (_, i) => ({
        commodity: `ok${i}`,
        nationalSupply: { US: 100 },
        nationalDemand: { US: 100 },
        lookbackTurns: 24,
      })),
    ];
    const shortagePressure = commodityShortagePressureForCountry(shortageSnaps, "US");
    expect(shortagePressure).toBeGreaterThan(0.8);

    // Passive Fed holds 4% prime for 24 turns despite severe shortages and 6% deficit.
    const lazyFedPath = runTurns(24, 3.8, (_t, prev) => ({
      regimeV2Enabled: true,
      targetInflation: 2.0,
      neutralPrimeRate: 2.8,
      unemployment: 4.0,
      gdpGrowth: 2.5,
      primeRate: 4.0,
      surplusToGdp: -0.06,
      tariffRate: 4.0,
      wageGrowth: Math.max(3.0, prev * 0.75),
      commodityPressure: 0.15,
      shortagePressure,
      forexPressure: 0.05,
      savingsPressure: 0.05,
      previousInflation: prev,
      moneySupplyGrowthPct: 9.0,
      moneyGrowthCoeff: 0.16,
      centralBankScrutiny: 35,
    }));
    const peakLazy = lazyFedPath[lazyFedPath.length - 1];
    expect(peakLazy).toBeGreaterThan(9.0);
    expect(classifyInflationRegime(peakLazy, 2.0)).toMatch(/high|runaway/);

    // Active Fed responds: hikes prime to 12%, tightens reserves + IORB + hawkish guidance (-1.2 pp),
    // and drains M2 via ON RRP (-3% M2 growth).
    const activeFedPath = runTurns(24, peakLazy, (_t, prev) => ({
      regimeV2Enabled: true,
      targetInflation: 2.0,
      neutralPrimeRate: 2.8,
      unemployment: 5.2,
      gdpGrowth: 1.5,
      primeRate: 12.0,
      surplusToGdp: -0.03,
      tariffRate: 3.0,
      wageGrowth: Math.max(2.5, prev * 0.45),
      commodityPressure: 0.05,
      shortagePressure: shortagePressure * 0.5,
      forexPressure: -0.05,
      savingsPressure: -0.1,
      policyStancePressure: -1.2,
      previousInflation: prev,
      moneySupplyGrowthPct: -3.0,
      moneyGrowthCoeff: 0.16,
      centralBankScrutiny: 10,
    }));
    const cooled = activeFedPath[activeFedPath.length - 1];
    expect(cooled).toBeLessThan(peakLazy - 6.0);
    expect(cooled).toBeLessThan(5.0);
  });

  it("can reach genuine hyperinflation (50%+) under sustained fiscal monetization, M2 surge, FX crash, and negligent rates", () => {
    const hyperPath = runTurns(30, 8.0, (_t, prev) => ({
      regimeV2Enabled: true,
      targetInflation: 2.0,
      neutralPrimeRate: 2.8,
      unemployment: 3.5,
      gdpGrowth: 1.0,
      primeRate: 2.0, // Deeply behind the curve
      surplusToGdp: -0.25, // 25% GDP deficit monetized
      tariffRate: 15.0,
      wageGrowth: Math.min(60, Math.max(6.0, prev * 0.7)),
      commodityPressure: 0.65,
      shortagePressure: 1.6,
      forexPressure: 0.85, // Currency collapsing
      savingsPressure: 0.4,
      previousInflation: prev,
      moneySupplyGrowthPct: 65.0, // Printing money
      moneyGrowthCoeff: 0.18,
      centralBankScrutiny: 85,
    }));

    const finalRate = hyperPath[hyperPath.length - 1];
    expect(finalRate).toBeGreaterThanOrEqual(50.0);
    expect(classifyInflationRegime(finalRate, 2.0)).toBe("hyperinflation");
  });

  it("allows a Volcker stabilization package to break 80% hyperinflation back down", () => {
    const curePath = runTurns(28, 80.0, (_t, prev) => ({
      regimeV2Enabled: true,
      targetInflation: 2.0,
      neutralPrimeRate: 2.8,
      unemployment: 7.5,
      gdpGrowth: -1.0,
      primeRate: 25.0, // Max Fed rate
      surplusToGdp: 0.02, // Fiscal consolidation
      tariffRate: 3.0,
      wageGrowth: Math.max(2.0, prev * 0.25),
      commodityPressure: 0.0,
      shortagePressure: 0.1,
      forexPressure: -0.1,
      savingsPressure: -0.3,
      policyStancePressure: -2.0, // High reserves + IORB + hawkish guidance
      previousInflation: prev,
      moneySupplyGrowthPct: -12.0, // Aggressive ON RRP + QT drain
      moneyGrowthCoeff: 0.18,
      centralBankScrutiny: 25,
    }));

    expect(curePath[curePath.length - 1]).toBeLessThan(15.0);
  });

  it("reconciles every V2 breakdown channel strictly to the settled CPI rate", () => {
    const result = calculateInflationWithBreakdown({
      regimeV2Enabled: true,
      targetInflation: 2.5,
      neutralPrimeRate: 3.0,
      unemployment: 4.0,
      gdpGrowth: 3.0,
      primeRate: 4.0,
      surplusToGdp: -0.12,
      tariffRate: 8.0,
      wageGrowth: 6.0,
      commodityPressure: 0.3,
      shortagePressure: 1.1,
      forexPressure: 0.25,
      savingsPressure: 0.2,
      policyStancePressure: -0.5,
      previousInflation: 14.0,
      moneySupplyGrowthPct: 28.0,
      moneyGrowthCoeff: 0.16,
      centralBankScrutiny: 40,
    });

    expect(result.breakdown.shortage).toBeGreaterThan(0);
    expect(result.breakdown.expectations).toBeGreaterThan(0);
    expect(sumBreakdown(result.breakdown)).toBeCloseTo(result.rate, 6);
  });
});

import { describe, expect, it } from "vitest";
import { calculateInflationWithBreakdown, type InflationInputs } from "@/lib/budget/inflation";
import { commodityShortagePressureForCountry } from "@/lib/turn/rules/commodityInflationPressure";
import { classifyInflationRegime, computeMonetaryUnionInflationAnchor } from "./inflationRegimeV2";
import { stepInflationExpectations } from "./inflationExpectations";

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
    const hyperPath = runTurns(40, 8.0, (_t, prev) => ({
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
    const curePath = runTurns(36, 80.0, (_t, prev) => ({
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

  it("enforces tiered per-turn delta caps (0.35 below 12%, 0.70 for 12-20%, smooth ramp at 20%+ without a 30% cliff)", () => {
    const common: Omit<InflationInputs, "previousInflation"> = {
      regimeV2Enabled: true,
      consumerExpectationsEnabled: true,
      targetInflation: 2.0,
      neutralPrimeRate: 2.8,
      unemployment: 3.0,
      gdpGrowth: 11.0,
      primeRate: 1.0,
      surplusToGdp: -0.1,
      tariffRate: 12.0,
      wageGrowth: 12.0,
      commodityPressure: 0.5,
      shortagePressure: 1.2,
      forexPressure: 0.1,
      savingsPressure: 0.5,
      moneySupplyGrowthPct: 18.0,
      moneyGrowthCoeff: 0.16,
      centralBankScrutiny: 50,
    };

    // Normal regime (< 12%): bounded to +0.35 pp/turn.
    const normalStep = calculateInflationWithBreakdown({
      ...common,
      previousInflation: 6.0,
      expectedInflation: 6.0,
    });
    expect(normalStep.rate).toBeCloseTo(6.35, 2);

    // Elevated/high band (12-20%): bounded to +0.70 pp/turn.
    const highStep = calculateInflationWithBreakdown({
      ...common,
      previousInflation: 14.0,
      expectedInflation: 14.0,
    });
    expect(highStep.rate).toBeCloseTo(14.7, 2);

    // 30% without hyperinflation fuel stays capped at +0.90 pp/turn (no 4.4 pp cliff).
    const runawayNoFuel = calculateInflationWithBreakdown({
      ...common,
      previousInflation: 30.0,
      expectedInflation: 30.0,
      primeRate: 28.0,
      surplusToGdp: -0.02,
      forexPressure: 0.0,
      moneySupplyGrowthPct: 12.0,
    });
    expect(runawayNoFuel.rate - 30.0).toBeLessThanOrEqual(0.9 + 1e-9);

    // Disinflating from 30% is capped at -1.50 pp/turn (no -4.78 pp single-turn crash).
    const disinfl30 = calculateInflationWithBreakdown({
      ...common,
      previousInflation: 30.0,
      expectedInflation: 30.0,
      primeRate: 45.0,
      unemployment: 8.0,
      gdpGrowth: -2.0,
      surplusToGdp: 0.05,
      commodityPressure: -0.2,
      shortagePressure: 0,
      forexPressure: -0.2,
      savingsPressure: -0.5,
      policyStancePressure: -2.5,
      moneySupplyGrowthPct: -15.0,
    });
    expect(disinfl30.rate).toBeCloseTo(28.5, 2);

    // Partial half-step (:30) scales asymmetric caps by stepFraction.
    const disinfl30Half = calculateInflationWithBreakdown({
      ...common,
      previousInflation: 30.0,
      expectedInflation: 30.0,
      primeRate: 45.0,
      unemployment: 8.0,
      gdpGrowth: -2.0,
      surplusToGdp: 0.05,
      commodityPressure: -0.2,
      shortagePressure: 0,
      forexPressure: -0.2,
      savingsPressure: -0.5,
      policyStancePressure: -2.5,
      moneySupplyGrowthPct: -15.0,
      stepFraction: 0.5,
    });
    expect(disinfl30Half.rate).toBeCloseTo(29.25, 2);
  });

  it("caps deeply restrictive nominal rates from printing positive monetary stimulus", () => {
    // 14.5% nominal vs 3% neutral cannot act as loose-money stimulus even at 26% expected CPI.
    const restrictive = calculateInflationWithBreakdown({
      regimeV2Enabled: true,
      consumerExpectationsEnabled: true,
      targetInflation: 2.0,
      neutralPrimeRate: 3.0,
      unemployment: 5.0,
      gdpGrowth: 2.0,
      primeRate: 14.5,
      surplusToGdp: 0,
      tariffRate: 3.0,
      wageGrowth: 2.5,
      commodityPressure: 0,
      shortagePressure: 0,
      forexPressure: 0,
      savingsPressure: 0,
      previousInflation: 26.0,
      expectedInflation: 26.0,
    });
    expect(restrictive.breakdown.monetary).toBeLessThanOrEqual(0);
    expect(sumBreakdown(restrictive.breakdown)).toBeCloseTo(restrictive.rate, 6);

    // An accommodating rate (< neutral + 3pp) still generates positive loose-money stimulus.
    const loose = calculateInflationWithBreakdown({
      regimeV2Enabled: true,
      consumerExpectationsEnabled: true,
      targetInflation: 2.0,
      neutralPrimeRate: 3.0,
      unemployment: 5.0,
      gdpGrowth: 2.0,
      primeRate: 4.0,
      surplusToGdp: 0,
      tariffRate: 3.0,
      wageGrowth: 2.5,
      commodityPressure: 0,
      shortagePressure: 0,
      forexPressure: 0,
      savingsPressure: 0,
      previousInflation: 20.0,
      expectedInflation: 20.0,
    });
    expect(loose.breakdown.monetary).toBeGreaterThan(3.0);
  });

  it("weights monetary union anchors by real GDP and converges bifurcated Eurozone members", () => {
    // Nominal GDP of hyperinflated member is 10x larger only due to 20x price index; real GDP is smaller.
    const anchor = computeMonetaryUnionInflationAnchor([
      {
        gdpLocal: 6_000_000,
        householdPriceIndex: 1.0,
        inflationRate: -6.0,
        expectedInflation: -4.5,
      },
      {
        gdpLocal: 12_000_000,
        householdPriceIndex: 20.0,
        inflationRate: 27.0,
        expectedInflation: 26.0,
      },
    ]);
    expect(anchor).toBeDefined();
    // Real weights: 6M vs 0.6M (90.9% vs 9.1%) -> weighted realized near -3.0%, not +16%.
    expect(anchor!.unionRealizedInflation).toBeCloseTo(-3.0, 1);
    expect(anchor!.unionExpectedInflation).toBeCloseTo(-1.73, 1);

    // Simulate 48 turns of a bifurcated union (DE -6% vs GR +27%) under a shared ECB.
    let de = { infl: -6.0, exp: -4.5, streak: -100, hpi: 1.0, realGdp: 6.0 };
    let gr = { infl: 27.0, exp: 26.0, streak: 100, hpi: 19.0, realGdp: 0.7 };
    let es = { infl: 24.0, exp: 23.5, streak: 100, hpi: 16.0, realGdp: 4.3 };
    for (let t = 0; t < 48; t++) {
      const union = computeMonetaryUnionInflationAnchor([
        {
          gdpLocal: de.realGdp * de.hpi,
          householdPriceIndex: de.hpi,
          inflationRate: de.infl,
          expectedInflation: de.exp,
        },
        {
          gdpLocal: gr.realGdp * gr.hpi,
          householdPriceIndex: gr.hpi,
          inflationRate: gr.infl,
          expectedInflation: gr.exp,
        },
        {
          gdpLocal: es.realGdp * es.hpi,
          householdPriceIndex: es.hpi,
          inflationRate: es.infl,
          expectedInflation: es.exp,
        },
      ])!;
      // ECB starts hawkish at 14.5% while union CPI is high, easing toward 4% as union cools.
      const ecbRate =
        union.unionRealizedInflation > 4 ? 14.5 : union.unionRealizedInflation > 2 ? 6.0 : 3.0;
      const stepMember = (m: typeof de) => {
        const res = calculateInflationWithBreakdown({
          regimeV2Enabled: true,
          consumerExpectationsEnabled: true,
          targetInflation: 2.0,
          neutralPrimeRate: 3.0,
          unemployment: 5.0,
          gdpGrowth: 2.5,
          primeRate: ecbRate,
          surplusToGdp: -0.02,
          tariffRate: 3.0,
          wageGrowth: 3.0,
          commodityPressure: 0,
          shortagePressure: 0,
          forexPressure: 0,
          savingsPressure: 0,
          policyStancePressure: ecbRate > 10 ? -1.0 : 0,
          previousInflation: m.infl,
          expectedInflation: m.exp,
          offTargetInflationStreak: m.streak,
          unionExpectedInflation: union.unionExpectedInflation,
          unionRealizedInflation: union.unionRealizedInflation,
        });
        expect(sumBreakdown(res.breakdown)).toBeCloseTo(res.rate, 6);
        const nextExp = stepInflationExpectations({
          prevExpectedInflation: m.exp,
          prevOffTargetStreak: m.streak,
          realizedInflation: res.rate,
          targetInflation: 2.0,
          chairInfamy: 0,
          forwardGuidance: ecbRate > 10 ? "hawkish" : "neutral",
          unionExpectedInflation: union.unionExpectedInflation,
        });
        return {
          ...m,
          infl: res.rate,
          exp: nextExp.expectedInflation,
          streak: nextExp.offTargetInflationStreak,
        };
      };
      de = stepMember(de);
      gr = stepMember(gr);
      es = stepMember(es);
    }

    // Both extremes converge strongly toward target instead of remaining trapped at -6% and +27%.
    expect(gr.infl).toBeLessThan(12.0);
    expect(es.infl).toBeLessThan(10.0);
    expect(de.infl).toBeGreaterThan(-4.5);
    expect(gr.infl - de.infl).toBeLessThan(18.0);
  });
});

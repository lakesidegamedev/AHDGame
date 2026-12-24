import { describe, expect, it } from "vitest";
import { calculateInflationWithBreakdown, type InflationInputs } from "@/lib/budget/inflation";
import { computeScrutinyDelta } from "@/lib/centralBank/scrutinyRules";
import { computePriceStabilityApprovalModifier } from "@/lib/country/rules/priceStabilityApproval";
import {
  classifyExpectationStatus,
  commodityExpectationElasticity,
  computeHouseholdExpectationShift,
  reconstructExpectedInflationHistory,
  stepInflationExpectations,
} from "./inflationExpectations";
import { simulateBaselineInflationOutlook } from "./inflationOutlook";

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

interface SimState {
  infl: number;
  expInfl: number;
  streak: number;
  scrutiny: number;
}

function runCoupledScenario(
  turns: number,
  init: SimState,
  stepFn: (
    t: number,
    state: SimState
  ) => {
    inputs: Omit<
      InflationInputs,
      | "previousInflation"
      | "expectedInflation"
      | "offTargetInflationStreak"
      | "centralBankScrutiny"
      | "consumerExpectationsEnabled"
      | "regimeV2Enabled"
    >;
    guidance: "hawkish" | "neutral" | "dovish";
    stanceIsCorrect: boolean;
  }
) {
  let state = { ...init };
  let lastShift = computeHouseholdExpectationShift({
    expectedInflation: init.expInfl,
    targetInflation: 2.0,
    primeRate: 3.0,
    neutralPrimeRate: 2.8,
  });

  for (let t = 1; t <= turns; t++) {
    const { inputs, guidance, stanceIsCorrect } = stepFn(t, state);
    const out = calculateInflationWithBreakdown({
      ...inputs,
      regimeV2Enabled: true,
      consumerExpectationsEnabled: true,
      previousInflation: state.infl,
      expectedInflation: state.expInfl,
      offTargetInflationStreak: state.streak,
      centralBankScrutiny: state.scrutiny,
    });
    expect(sumBreakdown(out.breakdown)).toBeCloseTo(out.rate, 6);

    const target = inputs.targetInflation ?? 2.0;
    const nextExp = stepInflationExpectations({
      prevExpectedInflation: state.expInfl,
      prevOffTargetStreak: state.streak,
      realizedInflation: out.rate,
      targetInflation: target,
      chairInfamy: state.scrutiny,
      forwardGuidance: guidance,
    });
    const sDelta = computeScrutinyDelta(out.rate, inputs.gdpGrowth, state.scrutiny, target, {
      offTargetInflationStreak: nextExp.offTargetInflationStreak,
      stanceIsCorrect,
      consumerExpectationsEnabled: true,
    });
    const nextScrutiny = Math.max(
      0,
      Math.min(100, state.scrutiny * 0.95 + Math.min(5, sDelta) - (stanceIsCorrect ? 1.5 : 0))
    );
    state = {
      infl: out.rate,
      expInfl: nextExp.expectedInflation,
      streak: nextExp.offTargetInflationStreak,
      scrutiny: Math.round(nextScrutiny * 10) / 10,
    };
    lastShift = computeHouseholdExpectationShift({
      expectedInflation: state.expInfl,
      targetInflation: target,
      primeRate: inputs.primeRate,
      neutralPrimeRate: inputs.neutralPrimeRate ?? 2.8,
    });
  }

  return { final: state, lastShift };
}

describe("consumer inflation expectations & two-sided V2 rules", () => {
  it("keeps essentials 100% shielded while deferring durables in deflation and front-loading in inflation", () => {
    expect(commodityExpectationElasticity("food")).toBe(0);
    expect(commodityExpectationElasticity("energy")).toBe(0);
    expect(commodityExpectationElasticity("healthcare_services")).toBe(0);
    expect(commodityExpectationElasticity("vehicles")).toBe(1.0);
    expect(commodityExpectationElasticity("electronics")).toBe(1.0);
    expect(commodityExpectationElasticity("software")).toBe(0.5);

    const defl = computeHouseholdExpectationShift({
      expectedInflation: -3.0,
      targetInflation: 2.0,
      primeRate: 3.5,
      neutralPrimeRate: 2.8,
    });
    expect(defl.durableMultiplier).toBeCloseTo(0.7, 3);
    expect(defl.essentialMultiplier).toBe(1.0);
    expect(defl.realRate).toBeCloseTo(6.5, 2);
    expect(defl.bargainElasticityScale).toBeCloseTo(0.25, 3);
    expect(defl.m4PausePlateauUnlock).toBe(true);
    expect(defl.m4PceMultiplier).toBeLessThan(1.0);

    const infl = computeHouseholdExpectationShift({
      expectedInflation: 12.5,
      targetInflation: 2.0,
      primeRate: 4.0,
      neutralPrimeRate: 2.8,
    });
    expect(infl.durableMultiplier).toBeCloseTo(1.3, 3);
    expect(infl.essentialMultiplier).toBe(1.0);
    expect(infl.maxBankWithdrawalShare).toBeGreaterThan(0.08);

    // Active easing below neutral softens durable hoarding, releases M4 pause, and lifts low-rate bank withdrawals.
    const activeEasingDefl = computeHouseholdExpectationShift({
      expectedInflation: -1.0,
      targetInflation: 2.0,
      primeRate: 0.25,
      neutralPrimeRate: 2.75,
    });
    const passiveDefl = computeHouseholdExpectationShift({
      expectedInflation: -1.0,
      targetInflation: 2.0,
      primeRate: 3.0,
      neutralPrimeRate: 2.75,
    });
    expect(activeEasingDefl.durableMultiplier).toBeGreaterThan(passiveDefl.durableMultiplier);
    expect(activeEasingDefl.m4PausePlateauUnlock).toBe(false);
    expect(passiveDefl.m4PausePlateauUnlock).toBe(true);

    const lowRealRate = computeHouseholdExpectationShift({
      expectedInflation: 1.5,
      targetInflation: 2.0,
      primeRate: 0.25,
      neutralPrimeRate: 2.75,
    });
    expect(lowRealRate.realRateGap).toBeLessThan(0);
    expect(lowRealRate.maxBankWithdrawalShare).toBeGreaterThan(0.08);
  });

  it("moves expectations faster when off-target and honors forward guidance weighted by credibility", () => {
    const credibleHawk = stepInflationExpectations({
      prevExpectedInflation: 5.0,
      prevOffTargetStreak: 4,
      realizedInflation: 5.0,
      targetInflation: 2.0,
      chairInfamy: 0,
      forwardGuidance: "hawkish",
    });
    const discreditedHawk = stepInflationExpectations({
      prevExpectedInflation: 5.0,
      prevOffTargetStreak: 4,
      realizedInflation: 5.0,
      targetInflation: 2.0,
      chairInfamy: 85,
      forwardGuidance: "hawkish",
    });
    expect(credibleHawk.expectedInflation).toBeLessThan(discreditedHawk.expectedInflation);
    expect(classifyExpectationStatus(-2.0, 2.0, -8)).toBe("unanchored_deflation");
    expect(classifyExpectationStatus(7.0, 2.0, 8)).toBe("unanchored_inflation");
    expect(classifyExpectationStatus(2.1, 2.0, 0)).toBe("anchored");
  });

  it("traps a passive Fed in deflation while decisive ZLB + QE + fiscal stimulus escapes cleanly", () => {
    const passive = runCoupledScenario(
      36,
      { infl: -1.8, expInfl: -1.5, streak: -6, scrutiny: 15 },
      (_t, s) => ({
        inputs: {
          targetInflation: 2.0,
          neutralPrimeRate: 2.8,
          unemployment: 5.8,
          gdpGrowth: 0.5,
          primeRate: 3.5,
          surplusToGdp: -0.01,
          tariffRate: 3.0,
          wageGrowth: Math.max(-0.2, 1.5 + 0.1 * s.infl),
          commodityPressure: -0.08,
          shortagePressure: 0,
          forexPressure: 0,
          savingsPressure: -0.1,
          policyStancePressure: 0,
          moneySupplyGrowthPct: 0.5,
          moneyGrowthCoeff: 0.16,
        },
        guidance: "neutral",
        stanceIsCorrect: false,
      })
    );
    expect(passive.final.infl).toBeLessThan(-2.5);
    expect(passive.final.expInfl).toBeLessThan(-2.0);
    expect(passive.lastShift.durableMultiplier).toBeLessThanOrEqual(0.75);
    expect(passive.lastShift.essentialMultiplier).toBe(1.0);
    expect(passive.final.scrutiny).toBeGreaterThanOrEqual(50);
    const passiveAppr = computePriceStabilityApprovalModifier({
      inflationRate: passive.final.infl,
      targetInflation: 2.0,
      offTargetInflationStreak: passive.final.streak,
    });
    expect(passiveAppr?.effect ?? 0).toBeLessThanOrEqual(-6);

    const active = runCoupledScenario(
      36,
      { infl: -4.2, expInfl: -3.5, streak: -18, scrutiny: 55 },
      (t, s) => {
        const stillDeflating = s.infl < 1.2 || s.expInfl < 0.8;
        const primeRate = stillDeflating
          ? 0.25
          : Math.max(2.8, Math.round((2.8 + 1.2 * (s.infl - 2.0)) * 4) / 4);
        return {
          inputs: {
            targetInflation: 2.0,
            neutralPrimeRate: 2.8,
            unemployment: Math.max(4.8, 6.2 - t * 0.04),
            gdpGrowth: Math.min(2.4, 0.5 + t * 0.06),
            primeRate,
            surplusToGdp: stillDeflating ? -0.07 : -0.02,
            tariffRate: 3.0,
            wageGrowth: Math.max(0.5, 2.0 + 0.35 * Math.max(0, s.infl - 1.0)),
            commodityPressure: t < 10 ? -0.04 : 0.01,
            shortagePressure: 0,
            forexPressure: stillDeflating ? 0.03 : 0,
            savingsPressure: stillDeflating ? 0.1 : 0,
            policyStancePressure: stillDeflating ? 0.85 : 0,
            moneySupplyGrowthPct: stillDeflating ? 12.0 : 2.8,
            moneyGrowthCoeff: 0.16,
          },
          guidance: stillDeflating ? "dovish" : "neutral",
          stanceIsCorrect: true,
        };
      }
    );
    expect(active.final.infl).toBeGreaterThanOrEqual(1.2);
    expect(active.final.infl).toBeLessThanOrEqual(3.2);
    expect(active.final.expInfl).toBeGreaterThanOrEqual(0.8);
    expect(active.lastShift.durableMultiplier).toBe(1.0);
  });

  it("keeps passive inflation climbing while a Volcker shock smoothly restores stability without a cliff", () => {
    const above = calculateInflationWithBreakdown({
      regimeV2Enabled: true,
      consumerExpectationsEnabled: true,
      targetInflation: 2.0,
      neutralPrimeRate: 2.8,
      unemployment: 5.0,
      gdpGrowth: 2.0,
      primeRate: 12.0,
      surplusToGdp: -0.03,
      tariffRate: 3.0,
      wageGrowth: 4.0,
      commodityPressure: 0,
      forexPressure: 0,
      savingsPressure: 0,
      previousInflation: 6.1,
      expectedInflation: 6.1,
    });
    const below = calculateInflationWithBreakdown({
      regimeV2Enabled: true,
      consumerExpectationsEnabled: true,
      targetInflation: 2.0,
      neutralPrimeRate: 2.8,
      unemployment: 5.0,
      gdpGrowth: 2.0,
      primeRate: 12.0,
      surplusToGdp: -0.03,
      tariffRate: 3.0,
      wageGrowth: 4.0,
      commodityPressure: 0,
      forexPressure: 0,
      savingsPressure: 0,
      previousInflation: 5.9,
      expectedInflation: 5.9,
    });
    expect(Math.abs(above.breakdown.monetary - below.breakdown.monetary)).toBeLessThan(1.0);

    const passiveInfl = runCoupledScenario(
      36,
      { infl: 8.5, expInfl: 7.5, streak: 8, scrutiny: 20 },
      (_t, s) => ({
        inputs: {
          targetInflation: 2.0,
          neutralPrimeRate: 2.8,
          unemployment: 4.2,
          gdpGrowth: 2.6,
          primeRate: 4.0,
          surplusToGdp: -0.06,
          tariffRate: 4.0,
          wageGrowth: Math.min(35, 2.5 + 0.55 * Math.max(0, s.expInfl)),
          commodityPressure: 0.12,
          shortagePressure: 0.25,
          forexPressure: 0.08,
          savingsPressure: 0.15,
          policyStancePressure: 0,
          moneySupplyGrowthPct: 10.0,
          moneyGrowthCoeff: 0.16,
        },
        guidance: "neutral",
        stanceIsCorrect: false,
      })
    );
    expect(passiveInfl.final.infl).toBeGreaterThanOrEqual(12.0);
    expect(passiveInfl.lastShift.durableMultiplier).toBeGreaterThanOrEqual(1.15);

    const volcker = runCoupledScenario(
      48,
      { infl: 14.0, expInfl: 13.0, streak: 14, scrutiny: 45 },
      (_t, s) => {
        const tightening = s.expInfl > 3.0 && s.infl > 2.0;
        const primeRate = tightening ? Math.min(20, Math.max(4.5, s.expInfl + 4.5)) : 3.2;
        return {
          inputs: {
            targetInflation: 2.0,
            neutralPrimeRate: 2.8,
            unemployment: s.expInfl > 4.0 && s.infl > 2.0 ? 6.5 : 5.0,
            gdpGrowth: s.expInfl > 4.0 && s.infl > 2.0 ? 0.2 : 2.0,
            primeRate,
            surplusToGdp: -0.03,
            tariffRate: 3.0,
            wageGrowth: 2.2 + 0.35 * Math.max(0, s.expInfl - 2.0),
            commodityPressure: 0.02,
            shortagePressure: 0.05,
            forexPressure: -0.05,
            savingsPressure: -0.15,
            policyStancePressure: tightening ? -1.1 : 0,
            moneySupplyGrowthPct: tightening ? -2.0 : 3.0,
            moneyGrowthCoeff: 0.16,
          },
          guidance: tightening ? "hawkish" : "neutral",
          stanceIsCorrect: true,
        };
      }
    );
    expect(volcker.final.infl).toBeGreaterThanOrEqual(1.0);
    expect(volcker.final.infl).toBeLessThanOrEqual(3.5);
    expect(volcker.final.expInfl).toBeLessThanOrEqual(3.5);
  });

  it("deepens live US deflation under passive 4.25% policy despite +10% GDP, and recovers under active easing", () => {
    const usPassive = runCoupledScenario(
      36,
      { infl: -1.25, expInfl: -1.0, streak: -10, scrutiny: 8 },
      () => ({
        inputs: {
          targetInflation: 2.0,
          neutralPrimeRate: 2.8,
          unemployment: 4.5,
          gdpGrowth: 10.22,
          primeRate: 4.25,
          surplusToGdp: -0.03,
          tariffRate: 3.0,
          wageGrowth: 4.5,
          commodityPressure: -0.22,
          shortagePressure: 0.018,
          forexPressure: -0.03,
          savingsPressure: 0,
          policyStancePressure: 0,
          moneySupplyGrowthPct: 2.0,
          moneyGrowthCoeff: 0.14,
        },
        guidance: "neutral",
        stanceIsCorrect: false,
      })
    );
    expect(usPassive.final.infl).toBeLessThan(-2.0);
    expect(usPassive.final.scrutiny).toBeGreaterThan(40);

    const usActive = runCoupledScenario(
      24,
      { infl: -1.25, expInfl: -1.0, streak: -10, scrutiny: 8 },
      (t, s) => {
        const stillLow = s.infl < 1.5 || s.expInfl < 1.0;
        const primeRate = stillLow
          ? 0.5
          : Math.max(2.8, Math.round((2.8 + 1.2 * (s.infl - 2.0)) * 4) / 4);
        return {
          inputs: {
            targetInflation: 2.0,
            neutralPrimeRate: 2.8,
            unemployment: 4.5,
            gdpGrowth: 10.22,
            primeRate,
            surplusToGdp: stillLow ? -0.04 : -0.02,
            tariffRate: 3.0,
            wageGrowth: 5.0,
            commodityPressure: stillLow ? -0.15 : -0.08,
            shortagePressure: 0.018,
            forexPressure: 0,
            savingsPressure: stillLow ? 0.05 : 0,
            policyStancePressure: stillLow ? 0.65 : 0,
            moneySupplyGrowthPct: stillLow ? 10.0 : 4.0,
            moneyGrowthCoeff: 0.14,
          },
          guidance: stillLow ? "dovish" : "neutral",
          stanceIsCorrect: true,
        };
      }
    );
    expect(usActive.final.infl).toBeGreaterThanOrEqual(1.5);
    expect(usActive.final.infl).toBeLessThanOrEqual(3.5);
    expect(usActive.final.scrutiny).toBeLessThan(15);
  });

  it("projects 12-turn default baseline macro outlook cleanly for the Fed UI", () => {
    const trapOutlook = simulateBaselineInflationOutlook({
      v2Inputs: {
        targetInflation: 2.0,
        neutralPrimeRate: 2.8,
        unemployment: 5.8,
        gdpGrowth: 0.5,
        primeRate: 3.5,
        effectivePrimeRate: 3.5,
        surplusToGdp: -0.01,
        tariffRate: 3.0,
        wageGrowth: 1.0,
        commodityPressure: -0.08,
        shortagePressure: 0,
        forexPressure: 0,
        savingsPressure: -0.1,
        previousInflation: -2.0,
        policyStancePressure: 0,
        moneySupplyGrowthPct: 0.5,
        moneyGrowthCoeff: 0.16,
        centralBankScrutiny: 35,
      },
      expectedInflation: -1.8,
      offTargetInflationStreak: -10,
      forwardGuidance: "neutral",
    });
    expect(trapOutlook.horizonTurns).toBe(12);
    expect(trapOutlook.trajectory).toHaveLength(12);
    expect(trapOutlook.projectedInflation).toBeLessThan(trapOutlook.currentInflation);
    expect(trapOutlook.risk).toBe("deflation_trap");
    expect(trapOutlook.durableDemandShiftPct).toBe(-18);
  });

  it("smooths Capex boom cycles over 36-48 turns without whipsaw while keeping reckless printing hyperinflationary", () => {
    // Active Fed tightening during an 18-turn Capex boom keeps CPI manageable (< 10%) with bounded per-turn moves.
    let cpi = 2.0;
    let exp = 2.0;
    let streak = 0;
    let peak = cpi;
    let maxStep = 0;
    for (let t = 1; t <= 48; t++) {
      const rate = t < 6 ? 3.0 : t < 24 ? 7.0 : 4.0;
      const out = calculateInflationWithBreakdown({
        regimeV2Enabled: true,
        consumerExpectationsEnabled: true,
        targetInflation: 2.0,
        neutralPrimeRate: 3.0,
        unemployment: 4.5,
        gdpGrowth: t <= 18 ? 9.5 : 3.0,
        primeRate: rate,
        surplusToGdp: -0.02,
        tariffRate: 5.0,
        wageGrowth: t <= 18 ? 6.5 : 3.0,
        commodityPressure: t <= 18 ? 0.25 : -0.05,
        shortagePressure: t <= 18 ? 0.75 : 0.05,
        forexPressure: 0,
        savingsPressure: 0.5,
        policyStancePressure: 0,
        moneySupplyGrowthPct: 10.0,
        moneyGrowthCoeff: 0.14,
        centralBankScrutiny: 30,
        previousInflation: cpi,
        expectedInflation: exp,
        offTargetInflationStreak: streak,
      });
      maxStep = Math.max(maxStep, Math.abs(out.rate - cpi));
      cpi = out.rate;
      peak = Math.max(peak, cpi);
      const next = stepInflationExpectations({
        prevExpectedInflation: exp,
        prevOffTargetStreak: streak,
        realizedInflation: cpi,
        targetInflation: 2.0,
        chairInfamy: 30,
        forwardGuidance: "neutral",
      });
      exp = next.expectedInflation;
      streak = next.offTargetInflationStreak;
    }
    expect(peak).toBeGreaterThan(6.0);
    expect(peak).toBeLessThan(8.5);
    expect(maxStep).toBeLessThanOrEqual(0.36);
    expect(cpi).toBeLessThan(peak - 1.5);

    // Genuine reckless fiscal monetization + money printing + FX crash still reaches hyperinflation (50%+).
    const hyper = runCoupledScenario(
      48,
      { infl: 4.0, expInfl: 3.5, streak: 0, scrutiny: 75 },
      () => ({
        inputs: {
          targetInflation: 2.0,
          neutralPrimeRate: 3.0,
          unemployment: 4.5,
          gdpGrowth: 10.0,
          primeRate: 0.5,
          surplusToGdp: -0.25,
          tariffRate: 5.0,
          wageGrowth: 6.5,
          commodityPressure: 0.15,
          shortagePressure: 0.4,
          forexPressure: 0.5,
          savingsPressure: 0.5,
          policyStancePressure: 0,
          moneySupplyGrowthPct: 90.0,
          moneyGrowthCoeff: 0.14,
        },
        guidance: "dovish",
        stanceIsCorrect: false,
      })
    );
    expect(hyper.final.infl).toBeGreaterThanOrEqual(50.0);
  });

  it("reconstructs continuous expected CPI history from inflationHistory and honors persisted points", () => {
    const reconstructed = reconstructExpectedInflationHistory({
      inflationHistory: [
        { turn: 1, rate: 2.5 },
        { turn: 2, rate: 4.5 },
        { turn: 3, rate: 6.0 },
      ],
      persistedExpectedHistory: [{ turn: 3, rate: 5.1 }],
      targetInflation: 2.0,
      chairInfamy: 10,
      forwardGuidance: "neutral",
    });
    expect(reconstructed).toHaveLength(3);
    expect(reconstructed[0].turn).toBe(1);
    expect(reconstructed[1].rate).toBeGreaterThan(reconstructed[0].rate);
    expect(reconstructed[2]).toEqual({ turn: 3, rate: 5.1 });
  });
});

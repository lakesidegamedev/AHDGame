import { describe, expect, it } from "vitest";
import { computeNppChairToolkitPlan, resolveEffectiveInflationSignal } from "./chairToolkit";
import { computeNppChairActivityTarget } from "./chairRateTarget";
import { computeNppChairRateStep } from "@/lib/nppAutonomy/nppChairAutoRate";
import { computeEffectivePrimeRate } from "@/lib/budget/inflation";
import { calculateInflationV2WithBreakdown } from "@/lib/budget/rules/inflationRegimeV2";
import { stepInflationExpectations } from "@/lib/budget/rules/inflationExpectations";
import { computeToolkitPolicyPressurePp } from "@/lib/centralBank/rules/policyTarget";
import { computeOvernightRepoStep } from "@/lib/centralBank/rules/overnightFacility";
import { transmissionMultiplier } from "@/lib/centralBank/credibility";
import {
  PRIME_RATE_CEILING,
  rateChangeCooldownFor,
  snapToPrimeRateGrid,
} from "@/lib/db/types/centralBank";

describe("computeNppChairToolkitPlan", () => {
  it("activates hawkish guidance, high reserves, IORB, and ON RRP when tightening with zero bonds (Canada live scenario)", () => {
    const plan = computeNppChairToolkitPlan({
      inflationRate: 24.22,
      expectedInflation: 20.28,
      targetInflation: 2.0,
      primeRate: 18.75,
      gdpGrowth: 2.0,
      excessMoneyGrowth: 8.0,
      externalBroadMoney: 4_000_000_000_000,
      overnightRepoBalance: 0,
      sovereignBondHoldings: 0,
      baselineReserveRequirement: 0.1,
      alignment: "hawk",
    });

    expect(plan.forwardGuidance).toBe("hawkish");
    expect(plan.bankReserveRequirement).toBe(0.25);
    expect(plan.iorbRate).toBe(18.75);
    expect(plan.sterilizationActive).toBe(true);
    expect(plan.overnightRepoRate).toBe(18.75);
    expect(plan.overnightRepoTargetDrain).toBe(1_200_000_000_000);
  });

  it("supports IORB and ON RRP rates above the old 25% ceiling when prime exceeds 25%", () => {
    const plan = computeNppChairToolkitPlan({
      inflationRate: 45.45,
      expectedInflation: 38.0,
      targetInflation: 2.0,
      primeRate: 42.0,
      gdpGrowth: 4.0,
      excessMoneyGrowth: 10.0,
      externalBroadMoney: 10_000_000_000,
      overnightRepoBalance: 0,
      sovereignBondHoldings: 0,
      baselineReserveRequirement: 0.1,
      alignment: "hawk",
    });

    expect(plan.iorbRate).toBe(42.0);
    expect(plan.overnightRepoRate).toBe(42.0);
    expect(plan.sterilizationActive).toBe(true);
  });

  it("eases reserves, zeroes IORB, signals dovish, and unwinds ON RRP in deep deflation (Russia live scenario)", () => {
    const plan = computeNppChairToolkitPlan({
      inflationRate: -6.0,
      expectedInflation: -4.61,
      targetInflation: 2.0,
      primeRate: 14.25,
      gdpGrowth: -0.77,
      excessMoneyGrowth: -4.0,
      externalBroadMoney: 5_000_000_000,
      overnightRepoBalance: 500_000_000,
      currentOvernightRepoRate: 14.0,
      currentOvernightRepoTargetDrain: 500_000_000,
      sovereignBondHoldings: 0,
      baselineReserveRequirement: 0.1,
      alignment: "dove",
    });

    expect(plan.forwardGuidance).toBe("dovish");
    expect(plan.bankReserveRequirement).toBe(0.05);
    expect(plan.iorbRate).toBe(0);
    expect(plan.overnightRepoRate).toBeNull();
    expect(plan.overnightRepoTargetDrain).toBe(0);
    expect(plan.sterilizationActive).toBe(false);
  });

  it("normalizes guidance, reserves, and ON RRP once inflation anchors near target", () => {
    const plan = computeNppChairToolkitPlan({
      inflationRate: 2.1,
      expectedInflation: 2.2,
      targetInflation: 2.0,
      primeRate: 3.0,
      gdpGrowth: 2.0,
      excessMoneyGrowth: 1.0,
      externalBroadMoney: 1_000_000_000,
      overnightRepoBalance: 200_000_000,
      currentOvernightRepoRate: 2.75,
      currentOvernightRepoTargetDrain: 200_000_000,
      sovereignBondHoldings: 0,
      baselineReserveRequirement: 0.1,
    });

    expect(plan.forwardGuidance).toBe("neutral");
    expect(plan.bankReserveRequirement).toBe(0.1);
    expect(plan.iorbRate).toBe(2.5);
    expect(plan.overnightRepoRate).toBeNull();
    expect(plan.overnightRepoTargetDrain).toBe(0);
  });
});

/**
 * Closed-loop multi-turn simulation coupling Inflation V2, adaptive consumer
 * expectations, shock-responsive rate transmission, tiered emergency hike caps,
 * emergency cooldowns, and the autonomous NPP chair toolkit.
 */
function simulateAutonomousStabilization(config: {
  startPrime: number;
  startInflation: number;
  startExpected: number;
  startStreak: number;
  neutralRate: number;
  targetInflation: number;
  gdpGrowth: number;
  unemployment: number;
  surplusToGdp: number;
  wageGrowth: number;
  chairInfamy?: number;
  alignment?: "hawk" | "dove";
  turns: number;
}) {
  let prime = config.startPrime;
  let inflation = config.startInflation;
  let expected = config.startExpected;
  let streak = config.startStreak;
  let lastChangeTurn = -100;
  const rateHistory: number[] = Array(12).fill(prime);
  let externalBroadMoney = 10_000_000_000_000;
  let onRrpBalance = 0;
  let onRrpRate: number | null = null;
  let onRrpTarget = 0;
  let peakPrime = prime;
  let peakInflation = inflation;
  let positiveRealTurn: number | null = null;

  for (let turn = 1; turn <= config.turns; turn++) {
    const effectiveInfl = resolveEffectiveInflationSignal(
      inflation,
      config.targetInflation,
      expected
    );
    const gap = effectiveInfl - config.targetInflation;
    const actualGap = inflation - config.targetInflation;
    const cooldown = rateChangeCooldownFor(gap, actualGap);

    if (turn - lastChangeTurn >= cooldown) {
      const taylorTarget = computeNppChairActivityTarget({
        neutralRate: config.neutralRate,
        inflationRate: effectiveInfl,
        targetInflation: config.targetInflation,
        activity: { outputGap: null, unemploymentRate: config.unemployment },
        alignment: config.alignment ?? "hawk",
      });
      const step = computeNppChairRateStep({
        currentRate: prime,
        targetRate: taylorTarget,
        alignment: config.alignment ?? "hawk",
        inflationGap: gap,
        actualInflationGap: actualGap,
        neutralRate: config.neutralRate,
      });
      const nextPrime = snapToPrimeRateGrid(
        Math.max(0, Math.min(PRIME_RATE_CEILING, prime + step))
      );
      if (nextPrime !== prime) {
        prime = nextPrime;
        lastChangeTurn = turn;
      }
    }
    peakPrime = Math.max(peakPrime, prime);
    rateHistory.push(prime);

    const plan = computeNppChairToolkitPlan({
      inflationRate: inflation,
      expectedInflation: expected,
      targetInflation: config.targetInflation,
      primeRate: prime,
      gdpGrowth: config.gdpGrowth,
      excessMoneyGrowth: 0,
      externalBroadMoney,
      overnightRepoBalance: onRrpBalance,
      currentOvernightRepoRate: onRrpRate,
      currentOvernightRepoTargetDrain: onRrpTarget,
      sovereignBondHoldings: 0,
      baselineReserveRequirement: 0.1,
      alignment: config.alignment ?? "hawk",
    });
    onRrpRate = plan.overnightRepoRate;
    onRrpTarget = plan.overnightRepoTargetDrain;

    const repoStep = computeOvernightRepoStep({
      overnightRepoRate: onRrpRate,
      overnightRepoTargetDrain: onRrpTarget,
      primeRate: prime,
      inflationRate: inflation,
      currentBalance: onRrpBalance,
      externalBroadMoney,
    });
    onRrpBalance = repoStep.nextBalance;
    const prevExt = externalBroadMoney;
    externalBroadMoney = Math.max(1, externalBroadMoney + repoStep.externalBroadMoneyDelta);
    // Annualize M2 contraction from ON RRP sterilization (capped cleanly).
    const turnM2ChangePct = ((externalBroadMoney - prevExt) / prevExt) * 48 * 100;
    const effectiveM2Growth = Math.max(-25, Math.min(25, config.gdpGrowth + turnM2ChangePct));

    const effectivePrime = computeEffectivePrimeRate(prime, rateHistory);
    if (positiveRealTurn === null && effectivePrime > expected) {
      positiveRealTurn = turn;
    }

    const scrutiny = config.chairInfamy ?? 15;
    const policyPressure = computeToolkitPolicyPressurePp({
      basePolicyStancePressure: 0,
      bankReserveRequirement: plan.bankReserveRequirement,
      baselineReserveRequirement: 0.1,
      iorbRate: plan.iorbRate,
      primeRate: prime,
      forwardGuidance: plan.forwardGuidance,
      credibilityMultiplier: transmissionMultiplier(scrutiny),
    });

    const v2 = calculateInflationV2WithBreakdown({
      targetInflation: config.targetInflation,
      neutralPrimeRate: config.neutralRate,
      unemployment: config.unemployment,
      gdpGrowth: config.gdpGrowth,
      primeRate: prime,
      effectivePrimeRate: effectivePrime,
      surplusToGdp: config.surplusToGdp,
      tariffRate: 0,
      wageGrowth: config.wageGrowth,
      commodityPressure: 0,
      shortagePressure: 0,
      forexPressure: 0,
      savingsPressure: 0,
      previousInflation: inflation,
      policyStancePressure: policyPressure,
      moneySupplyGrowthPct: effectiveM2Growth,
      centralBankScrutiny: scrutiny,
      consumerExpectationsEnabled: true,
      expectedInflation: expected,
      offTargetInflationStreak: streak,
    });
    inflation = v2.rate;
    peakInflation = Math.max(peakInflation, inflation);

    const nextExp = stepInflationExpectations({
      prevExpectedInflation: expected,
      prevOffTargetStreak: streak,
      realizedInflation: inflation,
      targetInflation: config.targetInflation,
      chairInfamy: scrutiny,
      forwardGuidance: plan.forwardGuidance,
    });
    expected = nextExp.expectedInflation;
    streak = nextExp.offTargetInflationStreak;
  }

  return {
    endPrime: prime,
    endInflation: inflation,
    endExpected: expected,
    peakPrime,
    peakInflation,
    positiveRealTurn,
    onRrpBalance,
  };
}

describe("autonomous crisis stabilization simulations (live Turn 555 archetypes)", () => {
  it("stabilizes Canada (24.22% CPI, 20.28% expected, zero sovereign bonds) via fast hikes + ON RRP", () => {
    const res = simulateAutonomousStabilization({
      startPrime: 12.75,
      startInflation: 24.22,
      startExpected: 20.28,
      startStreak: 23,
      neutralRate: 3.0,
      targetInflation: 2.0,
      gdpGrowth: 2.0,
      unemployment: 5.5,
      surplusToGdp: 0.01,
      wageGrowth: 4.5,
      turns: 40,
    });

    expect(res.positiveRealTurn).not.toBeNull();
    expect(res.positiveRealTurn!).toBeLessThanOrEqual(8);
    expect(res.endInflation).toBeLessThan(8.0);
    expect(res.endExpected).toBeLessThan(10.0);
  });

  it("breaks Brazil's above-25% expected inflation spiral using >25% emergency policy rates", () => {
    const res = simulateAutonomousStabilization({
      startPrime: 8.0,
      startInflation: 31.55,
      startExpected: 25.47,
      startStreak: 23,
      neutralRate: 8.0,
      targetInflation: 3.0,
      gdpGrowth: 4.0,
      unemployment: 6.0,
      surplusToGdp: -0.04,
      wageGrowth: 5.0,
      turns: 45,
    });

    expect(res.peakPrime).toBeGreaterThan(25);
    expect(res.positiveRealTurn).not.toBeNull();
    expect(res.positiveRealTurn!).toBeLessThanOrEqual(10);
    expect(res.endInflation).toBeLessThan(12.0);
  });

  it("breaks Turkey's 45% runaway inflation without hitting a 25% ceiling wall", () => {
    const res = simulateAutonomousStabilization({
      startPrime: 20.0,
      startInflation: 45.45,
      startExpected: 38.0,
      startStreak: 23,
      neutralRate: 10.0,
      targetInflation: 5.0,
      gdpGrowth: 3.5,
      unemployment: 7.0,
      surplusToGdp: -0.03,
      wageGrowth: 6.0,
      turns: 50,
    });

    expect(res.peakPrime).toBeGreaterThan(40);
    expect(res.positiveRealTurn).not.toBeNull();
    expect(res.endInflation).toBeLessThan(15.0);
  });

  it("pulls Russia out of -6% deflation from a frozen 16% prime rate via accelerated cuts + easing toolkit", () => {
    const res = simulateAutonomousStabilization({
      startPrime: 16.0,
      startInflation: -6.0,
      startExpected: -4.61,
      startStreak: -23,
      neutralRate: 7.0,
      targetInflation: 4.0,
      gdpGrowth: -0.77,
      unemployment: 6.0,
      surplusToGdp: -0.04,
      wageGrowth: 4.0,
      alignment: "dove",
      turns: 45,
    });

    expect(res.endPrime).toBeLessThan(8.0);
    expect(res.endInflation).toBeGreaterThan(0.0);
    expect(res.endExpected).toBeGreaterThan(-1.0);
  });

  it("rapidly unwinds a restrictive 29% rate during -5.88% deflation with positive lagging expectations (Canada Turn 574 archetype)", () => {
    const res = simulateAutonomousStabilization({
      startPrime: 29.0,
      startInflation: -5.88,
      startExpected: 4.14,
      startStreak: -4,
      neutralRate: 2.75,
      targetInflation: 2.0,
      gdpGrowth: 3.8,
      unemployment: 5.0,
      surplusToGdp: 0.0,
      wageGrowth: 4.0,
      turns: 20,
    });

    expect(res.endPrime).toBeLessThan(8.0);
    expect(res.endInflation).toBeGreaterThan(0.0);
  });
});

import { describe, expect, it } from "vitest";
import { computeScrutinyDelta } from "@/lib/centralBank/scrutinyRules";
import { computeNppChairRateTarget } from "@/lib/nppAutonomy/rules/chairRateTarget";
import { seatPreferredVote } from "@/lib/centralBank/fomc";
import {
  DEFLATION_TAX_BASE_FLOOR_PCT,
  nominalTaxBaseGrowthPct,
} from "@/lib/budget/rules/nominalGrowth";
import { calculateInflationPenalty } from "@/lib/elections/rules/economicReferendum";
import { deflationCreditSpreadPct, getBondCouponRate } from "@/lib/constants/bonds";
import { planTieredHouseholdDemand } from "@/lib/market/producerMarket/tieredHouseholdDemandRules";
import {
  householdPurchaseOrders,
  HOUSEHOLD_CONSUMER_BASKET,
} from "@/lib/market/producerMarket/householdRules";
import {
  normalizeDemandScaleRampConfig,
  stepDemandScaleRamp,
  type DemandScaleRampTelemetry,
} from "@/lib/market/producerMarket/rules/demandScaleRamp";
import { computeSeverityStep } from "@/lib/crises/v2/severity";
import { deflationTrapDefinition } from "@/lib/crises/v2/definitions/emergent/deflationTrap";
import { inflationCrisisDefinition } from "@/lib/crises/v2/definitions/emergent/inflationCrisis";

describe("macro price-instability penalties & bug regressions", () => {
  it("prevents strong GDP growth from erasing Chair scrutiny during deflation and escalates passive streaks", () => {
    const flagOff = computeScrutinyDelta(-1.25, 10.22, 10, 2.0);
    const usDeflationDelta = computeScrutinyDelta(-1.25, 10.22, 10, 2.0, {
      consumerExpectationsEnabled: true,
    });
    expect(flagOff).toBeLessThan(0);
    expect(usDeflationDelta).toBeGreaterThan(2.0);

    const passivePersistent = computeScrutinyDelta(-1.25, 10.22, 10, 2.0, {
      offTargetInflationStreak: -10,
      stanceIsCorrect: false,
      consumerExpectationsEnabled: true,
    });
    expect(passivePersistent).toBeGreaterThan(usDeflationDelta);
  });

  it("stops FOMC seats from voting HIKE during US deflation when activity and expectations are provided", () => {
    const target = computeNppChairRateTarget({
      neutralRate: 2.8,
      inflationRate: -1.25,
      expectedInflation: -1.5,
      targetInflation: 2.0,
      gdpGrowth: 10.22,
      activity: { outputGap: 0, unemploymentRate: 5.0 },
    });
    expect(target).toBeLessThan(1.0);

    const vote = seatPreferredVote("hawk", {
      neutralRate: 2.8,
      inflationRate: -1.25,
      expectedInflation: -1.5,
      targetInflation: 2.0,
      gdpGrowth: 10.22,
      currentRate: 3.0,
      activity: { outputGap: 0, unemploymentRate: 5.0 },
    });
    expect(vote).toBe("cut");
  });

  it("shrinks nominal tax bases up to -4% in deflation and prices deflation corporate bond spreads", () => {
    expect(nominalTaxBaseGrowthPct(2.0, -2.0)).toBe(2.0);
    expect(
      nominalTaxBaseGrowthPct(2.0, -2.0, { deflationFloorPct: DEFLATION_TAX_BASE_FLOOR_PCT })
    ).toBe(0);
    expect(
      nominalTaxBaseGrowthPct(2.0, -6.0, { deflationFloorPct: DEFLATION_TAX_BASE_FLOOR_PCT })
    ).toBe(-2.0);

    expect(deflationCreditSpreadPct(0)).toBe(0);
    expect(deflationCreditSpreadPct(-3.0)).toBe(1.0);
    expect(deflationCreditSpreadPct(-8.0)).toBe(2.5);
    expect(getBondCouponRate(3.0, "AA", undefined, -3.0)).toBeCloseTo(
      getBondCouponRate(3.0, "AA") + 1.0,
      2
    );
  });

  it("steepens election referendum penalties for deflation and high inflation when enabled", () => {
    const legacy = calculateInflationPenalty(-1.25, 2.0);
    const strong = calculateInflationPenalty(-1.25, 2.0, { strongerPriceInstability: true });
    expect(Math.abs(strong.contributionPts)).toBeGreaterThan(Math.abs(legacy.contributionPts));
    expect(strong.contributionPts).toBeCloseTo(-1.5, 2);

    const deepDefl = calculateInflationPenalty(-6.0, 2.0, { strongerPriceInstability: true });
    expect(deepDefl.contributionPts).toBe(-6);
  });

  it("withholds durable spending in deflation without leaking withheld dollars into food, and damps bargain steps", () => {
    const baseInput = {
      accountId: "hh:US-CA",
      stateId: "US-CA",
      countryId: "US",
      walletCashAnchor: 100_000,
      wageIncomeAnchor: 80_000,
      welfareIncomeAnchor: 5_000,
      capitalIncomeAnchor: 15_000,
      bankDepositBalanceAnchor: 50_000,
      primeRatePct: 3.5,
      neutralRatePct: 2.8,
      targetInflationPct: 2.0,
      useDemandCurve: true,
      basket: HOUSEHOLD_CONSUMER_BASKET,
      marketUnitPrice: () => 100,
      bookForCommodity: () => "world",
    };

    const anchored = planTieredHouseholdDemand({
      ...baseInput,
      consumerExpectationsEnabled: true,
      expectedInflationPct: 2.0,
    });
    const deflating = planTieredHouseholdDemand({
      ...baseInput,
      consumerExpectationsEnabled: true,
      expectedInflationPct: -3.5,
    });

    const spendByGood = (plan: typeof anchored) => {
      const orders = householdPurchaseOrders({ ...plan.householdSpec, cash: 100_000 });
      const byGood = new Map<string, number>();
      for (const o of orders) {
        if ((o.demandStep ?? 0) === 0) {
          byGood.set(o.commodity, (byGood.get(o.commodity) ?? 0) + (o.maximumSpend ?? 0));
        }
      }
      return byGood;
    };

    const anchoredSpend = spendByGood(anchored);
    const deflSpend = spendByGood(deflating);
    // Essentials stay shielded (~100%) while durables drop sharply and overall spendFraction falls.
    expect(deflating.effectiveSpendFraction).toBeLessThan(anchored.effectiveSpendFraction - 0.08);
    expect(deflSpend.get("vehicles")!).toBeLessThan(anchoredSpend.get("vehicles")! * 0.72);
    expect(deflSpend.get("food")!).toBeGreaterThan(anchoredSpend.get("food")! * 0.92);
    expect(deflating.householdSpec.demandCurve?.durableElasticityScale).toBeLessThan(0.5);
  });

  it("pauses M4 plateau unlocks and trims household PCE share in deflation while sparing public procurement", () => {
    const cfg = normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 });
    const calm: DemandScaleRampTelemetry = {
      activeCapacityGdpShare: 0.01,
      avgPriceRatio: 1.0,
      medianPriceRatio: 1.0,
      p90PriceRatio: 1.0,
      maxPriceRatio: 1.0,
      shortageGoodShare: 0,
      marketFillRate: 1.0,
      profitableSectorShare: 1.0,
      householdWalletTurns: 1.2,
      laborTightness: 0.5,
      laborCoverage: 1,
      extractionCeilingFactor: 1.0,
    };
    const prev = { demandScale: 0.01, plateauIndex: 0, greenStreakAtPlateau: 5, turn: 9 };
    const normal = stepDemandScaleRamp(prev, calm, cfg, 10);
    const defl = stepDemandScaleRamp(prev, { ...calm, expectedInflationPct: -3.0 }, cfg, 10);

    expect(normal.nextState.greenStreakAtPlateau).toBe(6);
    expect(defl.nextState.greenStreakAtPlateau).toBe(0);
    // Public procurement demandScale stays intact so fiscal stimulus still works!
    expect(defl.demandScale).toBeCloseTo(normal.demandScale, 6);
    expect(defl.householdSpendingPowerShare).toBeLessThan(
      normal.householdSpendingPowerShare * 0.85
    );
  });

  it("escalates emergent deflationTrap and inflationCrisis severity when the Fed stays passive", () => {
    const deflStep = computeSeverityStep(
      { stage: "onset", severity: 30, idleTurns: 0, leverLastUsed: {} },
      deflationTrapDefinition,
      {
        turn: 100,
        driverInputs: {
          deflationDepth: 3.0,
          deflationRealRateGap: 5.0,
          unemploymentGap: 2.0,
          safetyNetGap: 0,
        },
        leverUses: [],
      }
    );
    expect(deflStep.driverTotal).toBeGreaterThan(3.0);
    expect(deflStep.after).toBeGreaterThan(33.0);

    const inflStep = computeSeverityStep(
      { stage: "onset", severity: 30, idleTurns: 0, leverLastUsed: {} },
      inflationCrisisDefinition,
      {
        turn: 100,
        driverInputs: {
          inflationExcess: 8.0,
          negativeRealRateGap: 6.0,
          unrestGap: 10,
          safetyNetGap: 0,
        },
        leverUses: [],
      }
    );
    expect(inflStep.driverTotal).toBeGreaterThan(4.0);
    expect(inflStep.after).toBeGreaterThan(34.0);
  });
});

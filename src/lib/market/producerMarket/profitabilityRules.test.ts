import { describe, expect, it } from "vitest";
import { minorInputShortfallCost } from "./makeDoRules";
import { planRecoveryRunShare } from "./outputResponseRules";
import {
  AUTO_ASK_COST_PASSTHROUGH_MARGIN,
  COST_PASSTHROUGH_MAX_REF_MULTIPLIER,
  RESILIENT_MINOR_SHORTFALL_PREMIUM,
  costPassthroughAskFloor,
  isTemporaryMarginSqueeze,
} from "./profitabilityRules";

describe("profitabilityRules", () => {
  it("passes input cost spikes through into automatic asks up to a bounded floor", () => {
    // Reference price 100, input cost jumped to 92 + 10 fixed = 102 -> floor 110.16 (inside 1.2x cap).
    const ask = costPassthroughAskFloor({
      candidateAsk: 100,
      variableUnitCost: 92,
      fixedCost: 100,
      offeredUnits: 10,
      referenceUnitPrice: 100,
      highestBuyerBid: 125,
    });
    expect(ask).toBeCloseTo(102 * (1 + AUTO_ASK_COST_PASSTHROUGH_MARGIN), 6);
  });

  it("never lifts an ask above the highest funded buyer bid in the book", () => {
    const ask = costPassthroughAskFloor({
      candidateAsk: 100,
      variableUnitCost: 110,
      fixedCost: 100,
      offeredUnits: 10,
      referenceUnitPrice: 100,
      highestBuyerBid: 112,
    });
    expect(ask).toBeCloseTo(112, 6);
  });

  it("does not lift ask when a seller sold nothing last turn (allows glut clearing)", () => {
    const ask = costPassthroughAskFloor({
      candidateAsk: 80,
      variableUnitCost: 105,
      fixedCost: 100,
      offeredUnits: 10,
      referenceUnitPrice: 100,
      soldNothingLastTurn: true,
    });
    expect(ask).toBe(80);
  });

  it("releases passthrough floor when last turn's sell-through collapsed below threshold", () => {
    const ask = costPassthroughAskFloor({
      candidateAsk: 80,
      variableUnitCost: 105,
      fixedCost: 100,
      offeredUnits: 10,
      referenceUnitPrice: 100,
      lowSellThroughLastTurn: true,
    });
    expect(ask).toBe(80);
  });

  it("caps cost-passthrough at reference x maxMultiplier", () => {
    const ask = costPassthroughAskFloor({
      candidateAsk: 100,
      variableUnitCost: 400,
      fixedCost: 0,
      offeredUnits: 10,
      referenceUnitPrice: 100,
    });
    expect(ask).toBeCloseTo(100 * COST_PASSTHROUGH_MAX_REF_MULTIPLIER, 6);
  });

  it("softens minor-input shortage surcharge under resilient profitability", () => {
    const legacy = minorInputShortfallCost({
      produced: 100,
      unitsPerOutput: 0.05,
      available: 0,
      maximumUnitPrice: 20,
    });
    const resilient = minorInputShortfallCost({
      produced: 100,
      unitsPerOutput: 0.05,
      available: 0,
      maximumUnitPrice: 20,
      shortfallPremium: RESILIENT_MINOR_SHORTFALL_PREMIUM,
    });
    expect(resilient).toBeLessThan(legacy);
    expect(resilient).toBeCloseTo(5 * 20 * RESILIENT_MINOR_SHORTFALL_PREMIUM, 6);
  });

  it("prevents lossCutBelowSales death spirals during a brief margin squeeze with high sell-through", () => {
    const squeezedReceipt = {
      activeUnits: 100,
      producedUnits: 100,
      offeredUnits: 100,
      soldUnits: 92,
      revenue: 920,
      inputsConsumed: 650,
      labourPaid: 220,
      otherOperatingPaid: 100,
      plannedRunShare: 1,
    };
    expect(
      isTemporaryMarginSqueeze({
        sellThrough: 0.92,
        revenue: 920,
        inputsConsumed: 650,
      })
    ).toBe(true);

    const legacyPlan = planRecoveryRunShare(squeezedReceipt, {
      lossCutBelowSales: true,
      resilientProfitability: false,
    });
    const resilientPlan = planRecoveryRunShare(squeezedReceipt, {
      lossCutBelowSales: true,
      resilientProfitability: true,
    });
    expect(legacyPlan).toBeCloseTo(0.9, 6);
    expect(resilientPlan).toBeGreaterThan(legacyPlan);
  });
});

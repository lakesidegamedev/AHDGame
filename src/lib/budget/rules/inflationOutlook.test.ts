import { expect, it } from "vitest";
import { simulateBaselineInflationOutlook } from "./inflationOutlook";

const baseline = {
  v2Inputs: {
    unemployment: 5,
    gdpGrowth: 2,
    primeRate: 6,
    effectivePrimeRate: 3.9,
    surplusToGdp: 0,
    tariffRate: 3,
    wageGrowth: 2.5,
    commodityPressure: 0,
    forexPressure: 0,
    savingsPressure: 0,
    previousInflation: 2,
    moneySupplyGrowthPct: 2,
  },
  expectedInflation: 2,
  offTargetInflationStreak: 0,
};

it("transmits a held rate hike gradually as older rates roll off", () => {
  const result = simulateBaselineInflationOutlook({
    ...baseline,
    primeRateHistory: Array(12).fill(3),
  });
  expect(result.trajectory[0].cpi).toBeGreaterThan(1.65);
  expect(result.trajectory[0].cpi).toBeLessThan(2);
  expect(result.realPolicyRatePct).toBeCloseTo(1.9);
  expect(result.trajectory.at(-1)!.cpi).toBeLessThan(1);
});

it("uses the settled money signal first and ages out a past expansion", () => {
  const history = new Map(
    Array.from({ length: 28 }, (_, turn) => [turn, turn < 4 ? 100 : 150] as const)
  );
  const result = simulateBaselineInflationOutlook({
    ...baseline,
    moneyHistory: history,
    latestMoneyGrowth: 125,
  });
  expect(result.trajectory[0].cpi).toBe(2.35);
  expect(result.trajectory.at(-1)!.cpi).toBeLessThan(2);
});

it("projects the full step from the hourly base while keeping the displayed half-step", () => {
  const full = simulateBaselineInflationOutlook(baseline);
  const half = simulateBaselineInflationOutlook({
    ...baseline,
    v2Inputs: { ...baseline.v2Inputs, previousInflation: 1.9 },
    startOfTurnInflation: 2,
  });
  expect(half.currentInflation).toBe(1.9);
  expect(half.trajectory).toEqual(full.trajectory);
});

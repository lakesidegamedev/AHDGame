import { describe, expect, it } from "vitest";
import {
  CEO_BASE_SALARY_MULTIPLIERS,
  CEO_MAX_LEVEL,
  CEO_OVERHEAD_DISCOUNT_CAP_PP,
  CEO_OVERHEAD_DISCOUNT_PER_LEVEL,
  CEO_PAY_REVIEW_TURNS,
  CEO_PROFIT_SHARE_CAP,
  CEO_SCOUTING_REVEAL_TURNS,
  DEFAULT_CEO_PAY_AUTO_ACCEPT_SHARE,
  ceoBaseSalary,
  ceoLevel,
  ceoNextLevelGate,
  ceoOverheadDiscountPp,
  ceoPayDemand,
  ceoProfitShareCap,
  ceoScoutingProfile,
  ceoSalaryUnit,
  counterAccepted,
  defaultPayAction,
  nextPayReviewTurn,
  resolveCeoPayResponse,
} from "./nppCeoCareer";

describe("CEO constants", () => {
  it("keeps the level range at one to ten with a convex superstar base curve", () => {
    expect(CEO_MAX_LEVEL).toBe(10);
    expect(CEO_BASE_SALARY_MULTIPLIERS).toHaveLength(10);
    // L10 costs nearly 2x L9 and over 8x L5.
    expect(CEO_BASE_SALARY_MULTIPLIERS[9]!).toBeGreaterThanOrEqual(
      CEO_BASE_SALARY_MULTIPLIERS[8]! * 1.8
    );
    expect(CEO_BASE_SALARY_MULTIPLIERS[9]!).toBeGreaterThanOrEqual(
      CEO_BASE_SALARY_MULTIPLIERS[4]! * 8
    );
  });

  it("reviews pay every 24 turns and scales profit share caps up to 25% at L10", () => {
    expect(CEO_PAY_REVIEW_TURNS).toBe(24);
    expect(CEO_PROFIT_SHARE_CAP).toBe(0.25);
    expect(ceoProfitShareCap(5)).toBe(0.08);
    expect(ceoProfitShareCap(9)).toBe(0.18);
    expect(ceoProfitShareCap(10)).toBe(0.25);
  });

  it("discounts overhead by ten percent per level up to two margin points", () => {
    expect(CEO_OVERHEAD_DISCOUNT_PER_LEVEL).toBe(0.1);
    expect(CEO_OVERHEAD_DISCOUNT_CAP_PP).toBe(2);
  });
});

describe("ceoLevel (pure merit curve)", () => {
  it("returns level one for a missing record or a record with no turns", () => {
    expect(ceoLevel(undefined)).toBe(1);
    expect(ceoLevel({ turns: 0, relMarginPp: 0 })).toBe(1);
    expect(ceoLevel({ turns: 0, relMarginPp: 14 })).toBe(1);
    expect(ceoLevel({ turns: -12, relMarginPp: 14 })).toBe(1);
    expect(ceoLevel({ turns: Number.NaN, relMarginPp: 5 })).toBe(1);
  });

  it("caps tenure-only average executives in the mid-tiers", () => {
    expect(ceoLevel({ turns: 48, relMarginPp: 0 })).toBe(1);
    expect(ceoLevel({ turns: 240, relMarginPp: 0 })).toBe(3);
    expect(ceoLevel({ turns: 480, relMarginPp: 0 })).toBe(4);
    // Even huge tenure at 0pp vs peers never reaches L8-L10.
    expect(ceoLevel({ turns: 10_000, relMarginPp: 0 })).toBeLessThanOrEqual(6);
  });

  it("enforces strict peer-beating and KPI merit gates for L8, L9, and L10", () => {
    // High turns + moderate margin without KPIs stops at L8.
    expect(ceoLevel({ turns: 720, relMarginPp: 8, kpisMet: 0 })).toBe(8);
    // Reaches L9 with >=360 turns, >=+8pp vs peers, and >=2 KPIs met.
    expect(ceoLevel({ turns: 600, relMarginPp: 10, kpisMet: 3 })).toBe(9);
    // Still blocked from L10 without +12pp vs peers and 4 met KPIs.
    expect(ceoLevel({ turns: 720, relMarginPp: 10, kpisMet: 4 })).toBe(9);
    expect(ceoLevel({ turns: 720, relMarginPp: 12, kpisMet: 3 })).toBe(9);
    // Missed KPIs ruin the >2:1 ratio required for L10.
    expect(ceoLevel({ turns: 720, relMarginPp: 14, kpisMet: 4, kpisMissed: 2 })).toBe(9);
    // Full generational merit achieves L10.
    expect(ceoLevel({ turns: 720, relMarginPp: 12, kpisMet: 4, kpisMissed: 1 })).toBe(10);
  });

  it("penalizes trailing peer margins and missed KPIs", () => {
    expect(ceoLevel({ turns: 240, relMarginPp: -10 })).toBe(1);
    expect(ceoLevel({ turns: 480, relMarginPp: 4, kpisMet: 0, kpisMissed: 3 })).toBeLessThan(
      ceoLevel({ turns: 480, relMarginPp: 4, kpisMet: 0, kpisMissed: 0 })
    );
  });
});

describe("ceoScoutingProfile", () => {
  it("hides proven tier until 48 lane turns and reveals full scouting afterward", () => {
    const rookie = ceoScoutingProfile({ turns: 24, relMarginPp: 9 }, { ambition: 72, loyalty: 60 });
    expect(rookie.scouted).toBe(false);
    expect(rookie.tier).toBe("promising");
    expect(rookie.turnsRemainingToReveal).toBe(CEO_SCOUTING_REVEAL_TURNS - 24);

    const unproven = ceoScoutingProfile(undefined, { ambition: 40, loyalty: 40 });
    expect(unproven.scouted).toBe(false);
    expect(unproven.tier).toBe("unproven");

    const star = ceoScoutingProfile({ turns: 600, relMarginPp: 10, kpisMet: 4 });
    expect(star.scouted).toBe(true);
    expect(star.tier).toBe("luminary");
    expect(star.turnsRemainingToReveal).toBe(0);
  });
});

describe("ceoOverheadDiscountPp", () => {
  it("gives no discount at level one and caps at two margin points", () => {
    expect(ceoOverheadDiscountPp(1, 10)).toBe(0);
    expect(ceoOverheadDiscountPp(5, 1)).toBeCloseTo(0.4, 10);
    expect(ceoOverheadDiscountPp(10, 100)).toBe(CEO_OVERHEAD_DISCOUNT_CAP_PP);
    expect(ceoOverheadDiscountPp(10, 0.5)).toBeCloseTo(0.45, 10);
    expect(ceoOverheadDiscountPp(5, -3)).toBe(0);
  });
});

describe("ceoBaseSalary (convex superstar curve)", () => {
  it("scales steeply from L1 to L5 to L9 to L10 and applies compensation tier", () => {
    expect(ceoBaseSalary(1, 100)).toBeCloseTo(40, 10);
    expect(ceoBaseSalary(5, 100)).toBeCloseTo(135, 10);
    expect(ceoBaseSalary(9, 100)).toBeCloseTo(600, 10);
    expect(ceoBaseSalary(10, 100)).toBeCloseTo(1100, 10);
    expect(ceoBaseSalary(5, 100, "austerity")).toBeCloseTo(114.75, 10);
    expect(ceoBaseSalary(5, 100, "incentive")).toBeCloseTo(168.75, 10);
  });

  it("returns zero when the era salary unit is unusable", () => {
    expect(ceoBaseSalary(5, 0)).toBe(0);
    expect(ceoBaseSalary(5, -100)).toBe(0);
    expect(ceoBaseSalary(5, Number.NaN)).toBe(0);
  });
});

describe("ceoPayDemand", () => {
  it("asks dramatically more at L10 than L9 and L5 on the same profitable firm", () => {
    const baseInput = {
      trailingProfit: 100_000,
      plantCount: 300,
      growthRate: 0.05,
      ambition: 50,
      loyalty: 50,
      eraSalaryUnit: 1000,
      currentSalary: 0,
    };
    const d5 = ceoPayDemand({ ...baseInput, level: 5 });
    const d9 = ceoPayDemand({ ...baseInput, level: 9 });
    const d10 = ceoPayDemand({ ...baseInput, level: 10 });
    expect(d9).toBeGreaterThan(d5 * 3.5);
    expect(d10).toBeGreaterThan(d9 * 1.5);
    expect(d10).toBeGreaterThan(d5 * 6);
  });

  it("softens demands when aligned, adds governance risk premium for L8+ on weak boards, and freezes on missed KPI", () => {
    const base = {
      level: 8,
      trailingProfit: 50_000,
      plantCount: 300,
      growthRate: 0,
      ambition: 50,
      loyalty: 50,
      eraSalaryUnit: 500,
      currentSalary: 2_000,
    };
    const steady = ceoPayDemand({ ...base, alignment: 60, governanceRating: "B" });
    const aligned = ceoPayDemand({ ...base, alignment: 85, governanceRating: "A" });
    const weakGov = ceoPayDemand({ ...base, alignment: 60, governanceRating: "D" });
    const frozen = ceoPayDemand({ ...base, alignment: 30, payDemandFrozen: true });

    expect(aligned).toBeLessThan(steady);
    expect(weakGov).toBeGreaterThan(steady);
    expect(frozen).toBeLessThanOrEqual(2_000);
  });

  it("asks for base salary on losses and survives non-finite inputs", () => {
    const lossDemand = ceoPayDemand({
      level: 5,
      trailingProfit: -1_000,
      plantCount: 300,
      growthRate: 0,
      ambition: 50,
      loyalty: 50,
      eraSalaryUnit: 100,
      currentSalary: 100,
    });
    expect(lossDemand).toBe(135);

    const zero = ceoPayDemand({
      level: Number.NaN,
      trailingProfit: Number.NaN,
      plantCount: Number.NaN,
      growthRate: Number.NaN,
      ambition: Number.NaN,
      loyalty: Number.NaN,
      eraSalaryUnit: Number.NaN,
      currentSalary: Number.NaN,
    });
    expect(zero).toBe(0);
  });
});

describe("counterAccepted, defaultPayAction, and nextPayReviewTurn", () => {
  it("handles counters based on stubbornness", () => {
    expect(counterAccepted(100, 75, 0)).toBe(true);
    expect(counterAccepted(100, 74, 0)).toBe(false);
    expect(counterAccepted(100, 80, 100)).toBe(false);
    expect(counterAccepted(100, 100, 100)).toBe(true);
  });

  it("auto-accepts L1-L5 under default 8% profit share while L10 requires explicit flagship scale or approval", () => {
    const dailyRevenue = 10_000_000;
    const dailyProfit = 1_000_000;
    const d5 = ceoPayDemand({
      level: 5,
      trailingProfit: dailyProfit,
      plantCount: 300,
      growthRate: 0.05,
      ambition: 50,
      loyalty: 50,
      eraSalaryUnit: ceoSalaryUnit(dailyRevenue),
      currentSalary: 0,
    });
    const d10 = ceoPayDemand({
      level: 10,
      trailingProfit: dailyProfit,
      plantCount: 300,
      growthRate: 0.05,
      ambition: 50,
      loyalty: 50,
      eraSalaryUnit: ceoSalaryUnit(dailyRevenue),
      currentSalary: 0,
    });
    expect(defaultPayAction(d5, dailyProfit, DEFAULT_CEO_PAY_AUTO_ACCEPT_SHARE)).toBe("accept");
    // L10 superstar demands >8% of profit so the owner must explicitly sign off or raise the cap.
    expect(defaultPayAction(d10, dailyProfit, DEFAULT_CEO_PAY_AUTO_ACCEPT_SHARE)).toBe("replace");
  });

  it("computes next review turns and resolves owner pay responses", () => {
    expect(nextPayReviewTurn(0, 0, 0)).toBe(24);
    expect(nextPayReviewTurn(0, 24, 0)).toBe(48);
    expect(nextPayReviewTurn(0, 0, 100)).toBe(120);
    expect(resolveCeoPayResponse(1000, { action: "accept" }, 50)).toEqual({
      kind: "salary",
      salary: 1000,
      accepted: "demand",
    });
    expect(resolveCeoPayResponse(1000, { action: "counter", amount: 800 }, 100)).toEqual({
      kind: "replace",
      reason: "refusedCounter",
    });
  });

  it("reports pure next-level merit thresholds for L1 through L10", () => {
    expect(ceoNextLevelGate(4)).toEqual({
      nextLevel: 5,
      minTurns: null,
      minRelMarginPp: null,
      minKpisMet: null,
      requiresPositiveKpiRatio: false,
    });
    expect(ceoNextLevelGate(7)).toEqual({
      nextLevel: 8,
      minTurns: 144,
      minRelMarginPp: 4,
      minKpisMet: null,
      requiresPositiveKpiRatio: false,
    });
    expect(ceoNextLevelGate(8)).toEqual({
      nextLevel: 9,
      minTurns: 360,
      minRelMarginPp: 8,
      minKpisMet: 2,
      requiresPositiveKpiRatio: false,
    });
    expect(ceoNextLevelGate(9)).toEqual({
      nextLevel: 10,
      minTurns: 600,
      minRelMarginPp: 12,
      minKpisMet: 4,
      requiresPositiveKpiRatio: true,
    });
    expect(ceoNextLevelGate(10)).toBeNull();
  });
});

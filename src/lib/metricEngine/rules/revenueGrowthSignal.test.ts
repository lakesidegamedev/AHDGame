import { describe, expect, it } from "vitest";
import { realRevenueGrowth } from "@/lib/metricEngine/rules/revenueGrowthSignal";
import {
  computeRealizedRevenueGrowthRate,
  computeTrailingRevenueGrowthRate,
  SECTOR_SIGNAL_MAX,
} from "@/lib/turn/gdpGrowth";

describe("realRevenueGrowth", () => {
  it("strips inflation from a nominal reading", () => {
    expect(realRevenueGrowth(16, 16)).toBeCloseTo(0, 6);
    expect(realRevenueGrowth(10, 0)).toBeCloseTo(10, 6);
    expect(realRevenueGrowth(10, undefined)).toBeCloseTo(10, 6);
  });

  it("caps the deflator at the commodity index ceiling", () => {
    expect(realRevenueGrowth(60, 61)).toBeCloseTo((1.6 / 1.25 - 1) * 100, 6);
  });

  it("stays strictly monotone across 100% growth without a discontinuous cliff", () => {
    const justBelow = realRevenueGrowth(99.5, 4);
    const justAbove = realRevenueGrowth(100.5, 4);
    const doubled = realRevenueGrowth(137, 0);
    expect(justAbove).toBeGreaterThan(justBelow);
    expect(doubled).toBeCloseTo(137, 6);
  });
});

describe("revenue trend signals are real, not nominal", () => {
  it("a 16% nominal trend at 16% inflation is flat", () => {
    const signal = computeTrailingRevenueGrowthRate(116, { value: 100, spanTurns: 48 }, 48, 16);
    expect(signal).toBeCloseTo(0, 6);
  });

  it("saturates rapid real expansions above 100% YoY at SECTOR_SIGNAL_MAX instead of dropping to 0.5%", () => {
    const at95 = computeTrailingRevenueGrowthRate(195, { value: 100, spanTurns: 48 }, 48);
    const at137 = computeTrailingRevenueGrowthRate(237, { value: 100, spanTurns: 48 }, 48);
    const startup = computeTrailingRevenueGrowthRate(
      4_180_000,
      { value: 65_000, spanTurns: 32 },
      48,
      14
    );
    expect(at95).toBe(SECTOR_SIGNAL_MAX);
    expect(at137).toBe(SECTOR_SIGNAL_MAX);
    expect(startup).toBe(SECTOR_SIGNAL_MAX);
  });

  it("the one-turn fallback is deflated and monotonically capped at SECTOR_SIGNAL_MAX", () => {
    expect(computeRealizedRevenueGrowthRate(100.3, 100, 1, 48, 16)).toBeCloseTo(
      ((1 + 0.3 * 0.48) / 1.16 - 1) * 100,
      3
    );
    expect(computeRealizedRevenueGrowthRate(500, 100, 1, 48, 14)).toBe(SECTOR_SIGNAL_MAX);
  });
});

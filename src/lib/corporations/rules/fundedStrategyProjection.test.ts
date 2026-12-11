import { describe, expect, it } from "vitest";
import type { CommodityType } from "@/lib/constants/commoditiesCore";
import { projectFundedStrategy } from "./fundedStrategyProjection";

describe("projectFundedStrategy", () => {
  const prices = new Map<CommodityType, number>([
    ["freight", 18_366],
    ["consulting_services", 132_862],
    ["oil", 148],
    ["energy", 110],
    ["software", 3_158],
    ["vehicles", 26_753],
  ]);

  const baseline = {
    currentRevenuePerTurn: 146_000_000,
    currentTotalCostPerTurn: 34_400_000,
    currentInputCostPerTurn: 14_500_000,
    currentSupply: { freight: 0.65, consulting_services: 0.35 },
    currentDemand: { energy: 0.1, oil: 0.12, software: 0.08, vehicles: 0.08 },
    priceByCommodity: prices,
    nominalDailyRevenue: 2_000_000_000,
  };

  it("returns zero deltas and exact current figures for the active strategy", () => {
    const res = projectFundedStrategy(
      {
        id: "full_service",
        isCurrent: true,
        supply: baseline.currentSupply,
        demand: baseline.currentDemand,
        capacityRescaleRatio: 1,
      },
      baseline
    );
    expect(res.projectedRevenuePerTurn).toBe(146_000_000);
    expect(res.projectedProfitPerTurn).toBe(111_600_000);
    expect(res.marginDelta).toBe(0);
    expect(res.realizationDelta).toBe(0);
    expect(res.netProfitDeltaPerTurn).toBe(0);
  });

  it("computes real non-null revenue, margin and signed profit deltas for candidates", () => {
    const res = projectFundedStrategy(
      {
        id: "standard",
        isCurrent: false,
        supply: { freight: 1.0 },
        demand: { energy: 0.1, oil: 0.15, vehicles: 0.08 },
        capacityRescaleRatio: 1.11,
      },
      baseline
    );
    expect(res.realizationDelta).not.toBeNull();
    expect(res.projectedRevenuePerTurn).toBeGreaterThan(0);
    expect(res.netProfitDeltaPerTurn).toBe(res.projectedProfitPerTurn - 111_600_000);
    expect(
      Math.abs(
        res.projectedMarginPct - (res.projectedProfitPerTurn / res.projectedRevenuePerTurn) * 100
      )
    ).toBeLessThan(0.2);
  });
});

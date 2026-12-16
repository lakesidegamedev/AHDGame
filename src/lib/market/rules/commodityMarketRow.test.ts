import { describe, expect, it } from "vitest";
import { buildCommodityFlowBreakdown } from "./commodityMarketRow";

describe("buildCommodityFlowBreakdown", () => {
  it("reconciles producer output, old stock, and background economy to displayed totals", () => {
    const out = buildCommodityFlowBreakdown({
      globalSupply: 792_813,
      globalDemand: 707_725,
      carriedStock: 56_776,
      backgroundEconomy: { sold: 62, bought: 56 },
    });

    expect(out.producerNewOutput + out.oldStock + out.backgroundSold).toBe(out.totalSupply);
    expect(out.activeBuyerDemand + out.backgroundBought).toBe(out.totalDemand);
    expect(out.producerNewOutput).toBe(735_975);
    expect(out.oldStock).toBe(56_776);
    expect(out.backgroundSold).toBe(62);
    expect(out.activeBuyerDemand).toBe(707_669);
    expect(out.backgroundBought).toBe(56);
    expect(out.netUnits).toBe(85_088);
    expect(out.balanceDeltaPct).toBeCloseTo(12.0227, 3);
    expect(out.bars.newSupplyPct + out.bars.oldStockPct).toBeCloseTo(100, 6);
    expect(out.bars.demandPct).toBeCloseTo((707_725 / 792_813) * 100, 4);
  });

  it("scales supply bar against demand during a shortage", () => {
    const out = buildCommodityFlowBreakdown({
      globalSupply: 83_021,
      globalDemand: 119_131,
      backgroundEconomy: { sold: 256, bought: 56 },
    });

    expect(out.producerNewOutput + out.oldStock + out.backgroundSold).toBe(out.totalSupply);
    expect(out.activeBuyerDemand + out.backgroundBought).toBe(out.totalDemand);
    expect(out.balanceDeltaPct).toBeCloseTo(-30.311, 2);
    expect(out.bars.demandPct).toBe(100);
    expect(out.bars.newSupplyPct).toBeCloseTo((83_021 / 119_131) * 100, 4);
    expect(out.bars.oldStockPct).toBe(0);
  });

  it("keeps displayed integer rows additive even with fractional supply and demand inputs", () => {
    const out = buildCommodityFlowBreakdown({
      globalSupply: 652.4,
      globalDemand: 27_358.8,
      carriedStock: 10.4,
      backgroundEconomy: { sold: 2.6, bought: 3.4 },
    });

    expect(out.totalSupply).toBe(652);
    expect(out.totalDemand).toBe(27_359);
    expect(out.netUnits).toBe(652 - 27_359);
    expect(out.producerNewOutput + out.oldStock + out.backgroundSold).toBe(out.totalSupply);
    expect(out.activeBuyerDemand + out.backgroundBought).toBe(out.totalDemand);
  });

  it("handles zero supply and demand cleanly", () => {
    const out = buildCommodityFlowBreakdown({ globalSupply: 0, globalDemand: 0 });
    expect(out.balanceDeltaPct).toBeNull();
    expect(out.bars).toEqual({ newSupplyPct: 0, oldStockPct: 0, demandPct: 0 });
  });
});

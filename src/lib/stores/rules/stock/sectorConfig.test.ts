import { describe, expect, it } from "vitest";
import {
  defaultRetailRange,
  isRetailRoutedCommodity,
  normalizeRetailStrategyId,
  RETAIL_SITE_PRESETS,
  resolveRetailSectorConfig,
} from "./sectorConfig";

describe("resolveRetailSectorConfig", () => {
  it("defaults to auto pricing, auto inventory, and format-appropriate ranges", () => {
    const local = resolveRetailSectorConfig("brick_mortar");
    expect(local.pricingMode).toBe("auto");
    expect(local.autoInventory).toBe(true);
    expect(local.range).toEqual(["food", "consumer_goods", "electronics"]);
    expect(local.targetCoverTurns).toBeUndefined();
    expect(local.opportunisticBuying).toBe(false);

    const ecom = resolveRetailSectorConfig("ecommerce_fulfillment");
    expect(ecom.range).toEqual(["consumer_goods", "electronics"]);
    expect(ecom.basis).toBe("replacement_cost");
    expect(ecom.opportunisticBuying).toBe(true);
  });

  it("falls back from volume_leader to auto for a single-good specialist", () => {
    const spec = resolveRetailSectorConfig("brick_mortar", {
      range: ["food"],
      pricingMode: "volume_leader",
    });
    expect(spec.range).toEqual(["food"]);
    expect(spec.pricingMode).toBe("auto");
  });

  it("normalizes unknown strategy ids and clamps custom cover and loss leader bounds", () => {
    expect(normalizeRetailStrategyId("unknown")).toBe("standard");
    expect(defaultRetailRange("ecommerce")).toEqual(["consumer_goods", "electronics"]);

    const manual = resolveRetailSectorConfig("brick_mortar", {
      range: ["food", "consumer_goods"],
      pricingMode: "manual",
      autoInventory: false,
      targetCoverTurns: 99,
      lossLeader: { good: "food", markup: -0.9, featuredShare: 0.9 },
    });
    expect(manual.targetCoverTurns).toBe(3);
    expect(manual.lossLeader?.markup).toBe(-0.5);
    expect(manual.lossLeader?.featuredShare).toBe(0.25);
  });

  it("identifies only consumer goods as retail-routed and ships valid site presets", () => {
    expect(isRetailRoutedCommodity("food")).toBe(true);
    expect(isRetailRoutedCommodity("consumer_goods")).toBe(true);
    expect(isRetailRoutedCommodity("electronics")).toBe(true);
    expect(isRetailRoutedCommodity("steel")).toBe(false);
    expect(isRetailRoutedCommodity("healthcare_services")).toBe(false);
    expect(isRetailRoutedCommodity("construction_services")).toBe(false);
    expect(RETAIL_SITE_PRESETS).toHaveLength(4);
    for (const preset of RETAIL_SITE_PRESETS) {
      const resolved = resolveRetailSectorConfig(preset.recommendedFormat, preset.config);
      expect(resolved.range.length).toBeGreaterThan(0);
    }
  });
});

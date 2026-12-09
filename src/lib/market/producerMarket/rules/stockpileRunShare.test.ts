import { describe, expect, it } from "vitest";
import { applyStockpileRunOverride } from "./stockpileRunShare";

describe("applyStockpileRunOverride", () => {
  it("runs active capacity at 100% when stockpiling is enabled on a storable sector", () => {
    expect(
      applyStockpileRunOverride({
        normalRunShare: 0.45,
        stockpileUnsold: true,
        hasStorableOutput: true,
      })
    ).toBe(1);
  });

  it("ignores stockpiling on non-storable service sectors", () => {
    expect(
      applyStockpileRunOverride({
        normalRunShare: 0.45,
        stockpileUnsold: true,
        hasStorableOutput: false,
      })
    ).toBe(0.45);
  });

  it("preserves the normal planned run share when stockpiling is off", () => {
    expect(
      applyStockpileRunOverride({
        normalRunShare: 0.62,
        stockpileUnsold: false,
        hasStorableOutput: true,
      })
    ).toBe(0.62);
  });

  it("clamps non-finite or out-of-range normal run shares safely", () => {
    expect(
      applyStockpileRunOverride({
        normalRunShare: Number.NaN,
        stockpileUnsold: false,
        hasStorableOutput: true,
      })
    ).toBe(0);
    expect(
      applyStockpileRunOverride({
        normalRunShare: 1.5,
        stockpileUnsold: false,
        hasStorableOutput: true,
      })
    ).toBe(1);
  });
});

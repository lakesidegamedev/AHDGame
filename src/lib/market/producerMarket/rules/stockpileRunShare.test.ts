import { describe, expect, it } from "vitest";
import { applyStockpileRunOverride } from "./stockpileRunShare";

describe("applyStockpileRunOverride", () => {
  it("runs active capacity at 100% when full-run stockpiling is opted in on a storable sector", () => {
    expect(
      applyStockpileRunOverride({
        normalRunShare: 0.45,
        runFullToStockpile: true,
        hasStorableOutput: true,
      })
    ).toBe(1);
  });

  it("ignores full-run stockpiling on non-storable service sectors", () => {
    expect(
      applyStockpileRunOverride({
        normalRunShare: 0.45,
        runFullToStockpile: true,
        hasStorableOutput: false,
      })
    ).toBe(0.45);
  });

  it("preserves the normal planned run share when full-run stockpiling is off or unset", () => {
    expect(
      applyStockpileRunOverride({
        normalRunShare: 0.62,
        runFullToStockpile: false,
        hasStorableOutput: true,
      })
    ).toBe(0.62);
    expect(
      applyStockpileRunOverride({
        normalRunShare: 0.62,
        runFullToStockpile: undefined,
        hasStorableOutput: true,
      })
    ).toBe(0.62);
  });

  it("clamps non-finite or out-of-range normal run shares safely", () => {
    expect(
      applyStockpileRunOverride({
        normalRunShare: Number.NaN,
        runFullToStockpile: false,
        hasStorableOutput: true,
      })
    ).toBe(0);
    expect(
      applyStockpileRunOverride({
        normalRunShare: 1.5,
        runFullToStockpile: false,
        hasStorableOutput: true,
      })
    ).toBe(1);
  });
});

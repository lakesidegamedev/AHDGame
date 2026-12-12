import { describe, expect, it } from "vitest";
import { appropriationEffectStrength, readMetricEffectMultiplier } from "./effectStrength";

describe("appropriated program strength", () => {
  it("anchors normal funding and gives successively less benefit to each extra dollar", () => {
    expect(appropriationEffectStrength(0)).toBe(0);
    expect(appropriationEffectStrength(0.25)).toBe(0.3125);
    expect(appropriationEffectStrength(0.5)).toBeCloseTo(7 / 12);
    expect(appropriationEffectStrength(1)).toBe(1);
    expect(appropriationEffectStrength(1.5)).toBeCloseTo(1.25);
    expect(appropriationEffectStrength(2)).toBeCloseTo(4 / 3);
    let lastGain = Infinity;
    for (let percent = 1; percent <= 200; percent++) {
      const gain =
        appropriationEffectStrength(percent / 100) -
        appropriationEffectStrength((percent - 1) / 100);
      expect(gain).toBeGreaterThan(0);
      expect(gain).toBeLessThan(lastGain);
      lastGain = gain;
    }
  });

  it("bounds funding and reads both current and older settlements", () => {
    expect(appropriationEffectStrength(10)).toBe(appropriationEffectStrength(2));
    expect([NaN, Infinity, -1].map(appropriationEffectStrength)).toEqual([0, 0, 0]);
    expect(readMetricEffectMultiplier(0.4)).toBe(0.4);
    expect(readMetricEffectMultiplier(1.5)).toBe(1);
    expect(readMetricEffectMultiplier(0.5, NaN)).toBe(0.5);
    expect(readMetricEffectMultiplier(0, 1.25)).toBe(0);
    expect(readMetricEffectMultiplier(1, 1.25)).toBe(1.25);
    expect(readMetricEffectMultiplier(1, 20)).toBeCloseTo(4 / 3);
  });
});

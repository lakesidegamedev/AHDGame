import { describe, expect, it } from "vitest";
import {
  organisationalOutputFactor,
  ORGANISATIONAL_EFFICIENCY_MIN_FACTOR,
} from "./efficiencyRules";

describe("physical production efficiency", () => {
  it("uses regional conditions and state enterprise efficiency", () => {
    expect(organisationalOutputFactor({ regionalPp: 5, soeEfficiencyPp: -10 })).toBeCloseTo(0.95);
  });
  it("state-company drag only ever lowers output", () => {
    expect(organisationalOutputFactor({ soeEfficiencyPp: -20 })).toBeCloseTo(0.8, 12);
    expect(organisationalOutputFactor({ soeEfficiencyPp: 7 })).toBe(1);
  });
  it("never drops below the floor and ignores junk", () => {
    expect(organisationalOutputFactor({ regionalPp: -90, soeEfficiencyPp: -25 })).toBe(
      ORGANISATIONAL_EFFICIENCY_MIN_FACTOR
    );
    expect(organisationalOutputFactor({ regionalPp: NaN, soeEfficiencyPp: NaN })).toBe(1);
  });
});

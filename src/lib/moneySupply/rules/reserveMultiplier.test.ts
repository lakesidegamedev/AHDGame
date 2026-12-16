import { describe, expect, it } from "vitest";
import {
  computeReserveRequirementMacroEffect,
  MAX_RESERVE_INFLATION_PRESSURE_PP,
  MAX_RESERVE_MACRO_ANNUAL_M2_SHIFT_PCT,
} from "./reserveMultiplier";

describe("reserveMultiplier", () => {
  it("produces zero macro impulse at the era baseline reserve ratio", () => {
    const base = computeReserveRequirementMacroEffect(0.1, 0.1);
    expect(base.annualizedM2ShiftPct).toBe(0);
    expect(base.perTurnExternalBroadMoneyRate).toBe(0);
    expect(base.inflationPressurePp).toBe(0);
  });

  it("tightens broad money and cools inflation when reserve requirement rises above baseline", () => {
    const tight = computeReserveRequirementMacroEffect(0.2, 0.1);
    expect(tight.annualizedM2ShiftPct).toBeLessThan(0);
    expect(tight.perTurnExternalBroadMoneyRate).toBeLessThan(0);
    expect(tight.inflationPressurePp).toBeLessThan(0);
  });

  it("loosens credit when reserve requirement drops below baseline and respects caps", () => {
    const loose = computeReserveRequirementMacroEffect(0.05, 0.1);
    expect(loose.annualizedM2ShiftPct).toBeGreaterThan(0);
    expect(loose.inflationPressurePp).toBeGreaterThan(0);

    const extreme = computeReserveRequirementMacroEffect(0.95, 0.1);
    expect(extreme.annualizedM2ShiftPct).toBe(-MAX_RESERVE_MACRO_ANNUAL_M2_SHIFT_PCT);
    expect(extreme.inflationPressurePp).toBe(-MAX_RESERVE_INFLATION_PRESSURE_PP);
  });
});

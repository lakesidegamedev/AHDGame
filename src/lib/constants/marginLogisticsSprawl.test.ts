import { describe, it, expect } from "vitest";
import {
  computeAllMarginModifiers,
  getLogisticsSupportedSectorCount,
  getSprawlModifier,
  isSprawlExemptSectorType,
  sprawlScaleForSectorType,
  type CorporationType,
  type StateMetricValues,
} from "./corporations";

const NEUTRAL_METRICS: StateMetricValues = {
  fullMetrics: null,
  unemploymentRate: null,
  gridReliability: null,
  corruptionIndex: null,
  workforceSkill: null,
  crimeRate: null,
  broadbandAccess: null,
  roadCondition: null,
  carbonEmissions: null,
  costOfLiving: null,
};

function sprawlFor(sectorType: CorporationType, totalSectors: number, logisticsStrength = 0) {
  return computeAllMarginModifiers(
    sectorType,
    30,
    NEUTRAL_METRICS,
    0,
    0,
    "logistics",
    totalSectors,
    undefined,
    logisticsStrength,
    null
  ).sprawlModifier;
}

describe("logistics sector sprawl and logistics cap", () => {
  it("gives logistics depots a 50% sprawl scale instead of a full exemption", () => {
    expect(isSprawlExemptSectorType("logistics")).toBe(false);
    expect(sprawlScaleForSectorType("logistics")).toBe(0.5);
    expect(sprawlScaleForSectorType("energy")).toBe(1);
  });

  it("charges zero sprawl up to 15 sectors (and up to 25 with max logistics)", () => {
    expect(sprawlFor("logistics", 15, 0)).toBe(0);
    expect(sprawlFor("energy", 15, 0)).toBe(0);
    expect(sprawlFor("logistics", 25, 200)).toBe(0);
    expect(sprawlFor("logistics", 25, 600)).toBe(0);
    // Above 25 sectors, even very high logistics no longer eliminates sprawl
    expect(getSprawlModifier(29, 600, false)).toBeLessThan(0);
    // NPP shortage-entry capacity remains unbounded with logistics strength
    expect(getLogisticsSupportedSectorCount(1000)).toBeGreaterThan(40);
  });

  it("applies half the normal sprawl penalty to logistics depots above the threshold", () => {
    // 55 sectors at LS 0 -> 20 excess pairs * -0.75 = -15 for energy, -7.5 for logistics
    expect(getSprawlModifier(55, 0, false)).toBe(-15);
    expect(sprawlFor("energy", 55, 0)).toBe(-15);
    expect(sprawlFor("logistics", 55, 0)).toBe(-7.5);
  });
});

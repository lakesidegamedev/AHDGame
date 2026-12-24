import { describe, expect, it } from "vitest";
import { plantSizeUnits } from "@/lib/constants/facilityQuantum";
import { SECTOR_EXPANSION_BASE_COST } from "@/lib/constants/corporations";
import { getEraNominalAmount } from "@/lib/constants/sectorSeedEra";
import { foundingStarterUnits, sectorEntryFeeAnchor } from "./foundingPlant";

describe("foundingPlant", () => {
  it("sizes the starter to one facility quantum", () => {
    expect(foundingStarterUnits("agriculture")).toBe(plantSizeUnits("agriculture"));
    expect(foundingStarterUnits("agriculture")).toBe(6000);
    expect(foundingStarterUnits("manufacturing")).toBe(2500);
  });

  it("era-deflates the entry fee for 1953 and leaves modern unchanged", () => {
    expect(sectorEntryFeeAnchor("2019-default")).toBe(SECTOR_EXPANSION_BASE_COST);
    expect(sectorEntryFeeAnchor("1953-default")).toBe(
      getEraNominalAmount(SECTOR_EXPANSION_BASE_COST, "1953-default")
    );
    expect(sectorEntryFeeAnchor("1953-default")).toBeLessThan(SECTOR_EXPANSION_BASE_COST / 50);
  });

  it("applies the tech expansion discount after era scaling", () => {
    const full = sectorEntryFeeAnchor("1953-default", 0);
    const half = sectorEntryFeeAnchor("1953-default", 0.5);
    expect(half).toBe(Math.round(full * 0.5));
  });

  it("charges the lower flat 2027 fee before tech discounts", () => {
    expect(sectorEntryFeeAnchor("2027-default")).toBe(5_000);
    expect(sectorEntryFeeAnchor("2027-default", 0.5)).toBe(2_500);
  });
});

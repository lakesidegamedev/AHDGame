import { describe, expect, it } from "vitest";
import {
  evaluateGroupSupplySectorStatus,
  groupSupplyReinvestPriority,
  shouldProtectFromGroupSupplyMothball,
  shouldReopenForGroupSupply,
} from "./supplyFocus";

describe("Group Supply Focus pure rules", () => {
  const needs = new Map([
    ["steel", { neededUnits: 200, missingUnits: 60 }],
    ["energy", { neededUnits: 150, missingUnits: 0 }],
  ]);

  it("identifies active group deficits, ongoing group supply, and unrelated sectors", () => {
    const steelSector = { sectorType: "manufacturing" as const };
    const energySector = { sectorType: "energy" as const };
    const healthSector = { sectorType: "healthcare" as const };

    const steelStatus = evaluateGroupSupplySectorStatus(steelSector, needs, 100);
    expect(steelStatus.feedsGroup).toBe(true);
    expect(steelStatus.hasDeficit).toBe(true);
    expect(steelStatus.missingUnits).toBe(60);
    expect(shouldReopenForGroupSupply(steelStatus)).toBe(true);
    expect(shouldProtectFromGroupSupplyMothball(steelStatus)).toBe(true);
    expect(groupSupplyReinvestPriority(steelStatus)).toBe(2);

    const energyStatus = evaluateGroupSupplySectorStatus(energySector, needs, 100);
    expect(energyStatus.feedsGroup).toBe(true);
    expect(energyStatus.hasDeficit).toBe(false);
    expect(shouldReopenForGroupSupply(energyStatus)).toBe(false);
    expect(shouldProtectFromGroupSupplyMothball(energyStatus)).toBe(true);
    expect(groupSupplyReinvestPriority(energyStatus)).toBe(1);

    const healthStatus = evaluateGroupSupplySectorStatus(healthSector, needs, 100);
    expect(healthStatus.feedsGroup).toBe(false);
    expect(healthStatus.hasDeficit).toBe(false);
    expect(shouldReopenForGroupSupply(healthStatus)).toBe(false);
    expect(shouldProtectFromGroupSupplyMothball(healthStatus)).toBe(false);
    expect(groupSupplyReinvestPriority(healthStatus)).toBe(0);
  });

  it("returns inactive status when groupSupplyNeeds is undefined", () => {
    const status = evaluateGroupSupplySectorStatus({ sectorType: "manufacturing" }, undefined, 100);
    expect(status).toEqual({
      feedsGroup: false,
      hasDeficit: false,
      neededUnits: 0,
      missingUnits: 0,
    });
    expect(groupSupplyReinvestPriority(status)).toBe(0);
  });
});

import { describe, expect, it } from "vitest";
import { CAPACITY_BUILD_TURNS } from "@/lib/constants/capacityEconomy";
import { acceleratedBuildWindow } from "@/lib/turn/corporation/sectorTurn/shortageBuildSpeedup";
import {
  minAcceleratedRemainingTurns,
  pacedBuildTurns,
  queuedUndeliveredUnitsTotal,
} from "./capexPacing";

describe("sublinear site build pacing", () => {
  it("preserves base duration for a single facility on an empty queue", () => {
    expect(pacedBuildTurns({ baseTurns: 48, unitsOrdered: 250, plantUnits: 250 })).toBe(48);
    expect(pacedBuildTurns({ baseTurns: 36, unitsOrdered: 25, plantUnits: 25 })).toBe(36);
    expect(pacedBuildTurns({ baseTurns: 12, unitsOrdered: 40, plantUnits: 80 })).toBe(12);
  });

  it("scales duration sublinearly for larger orders and enforces the 25 plants/turn site cap", () => {
    const t1 = pacedBuildTurns({ baseTurns: 48, unitsOrdered: 250, plantUnits: 250 });
    const t10 = pacedBuildTurns({ baseTurns: 48, unitsOrdered: 2_500, plantUnits: 250 });
    const t100 = pacedBuildTurns({ baseTurns: 48, unitsOrdered: 25_000, plantUnits: 250 });
    const t1000 = pacedBuildTurns({ baseTurns: 48, unitsOrdered: 250_000, plantUnits: 250 });
    const tMega = pacedBuildTurns({ baseTurns: 29, unitsOrdered: 32_605_200, plantUnits: 60 });

    expect(t1).toBe(48);
    expect(t10).toBeGreaterThan(t1);
    expect(t100).toBeGreaterThan(t10);
    expect(t1000).toBeGreaterThan(t100);
    // 543,420 plants cannot build faster than the 25/turn per-site ceiling.
    expect(tMega).toBe(Math.ceil(543_420 / 25));
    expect(543_420 / tMega).toBeLessThanOrEqual(25);
  });

  it("accounts for undelivered units already queued on the same site", () => {
    const alone = pacedBuildTurns({ baseTurns: 36, unitsOrdered: 25_000, plantUnits: 25 });
    const stacked = pacedBuildTurns({
      baseTurns: 36,
      unitsOrdered: 25_000,
      plantUnits: 25,
      queuedUndeliveredUnits: 125_000,
    });
    expect(stacked).toBeGreaterThan(alone);
    expect(stacked).toBeGreaterThanOrEqual(Math.ceil(6_000 / 25));
  });

  it("sums undelivered units across active queue orders", () => {
    const total = queuedUndeliveredUnitsTotal(
      [
        {
          unitsOrdered: 100,
          costPaidAnchor: 1000,
          startTurn: 10,
          onlineTurn: 20,
          smooth: true,
          deliveryBaseFraction: 0,
        },
        {
          unitsOrdered: 50,
          costPaidAnchor: 500,
          startTurn: 15,
          onlineTurn: 25,
          smooth: true,
          deliveryBaseFraction: 0,
        },
      ],
      15
    );
    // Order 1 is 50% delivered (50 left); Order 2 is 0% delivered (50 left).
    expect(total).toBeCloseTo(100, 6);
  });

  it("keeps shortage build speedup within the emergency per-site facility ceiling", () => {
    const megaPlants = 10_000;
    const minTurns = minAcceleratedRemainingTurns({
      unitsOrdered: megaPlants * 60,
      plantUnits: 60,
      undeliveredFraction: 1,
    });
    expect(minTurns).toBe(Math.ceil(megaPlants / 37.5));

    const accelerated = acceleratedBuildWindow(
      {
        unitsOrdered: megaPlants * 60,
        plantUnits: 60,
        costPaidAnchor: 1_000_000,
        startTurn: 100,
        onlineTurn: 500,
        smooth: true,
        deliveryBaseFraction: 0,
      },
      100,
      0.5
    );
    expect(accelerated).not.toBeNull();
    expect(accelerated!.onlineTurn - 100).toBe(minTurns);
  });

  it("orders medium-sited sectors strictly below heavy industry (no Telecom/Real Estate inversion)", () => {
    expect(CAPACITY_BUILD_TURNS("energy")).toBe(48);
    expect(CAPACITY_BUILD_TURNS("chemical_industries")).toBe(42);
    expect(CAPACITY_BUILD_TURNS("manufacturing")).toBe(36);
    expect(CAPACITY_BUILD_TURNS("real_estate")).toBeLessThanOrEqual(
      CAPACITY_BUILD_TURNS("manufacturing")
    );
    expect(CAPACITY_BUILD_TURNS("telecommunications")).toBeLessThanOrEqual(
      CAPACITY_BUILD_TURNS("manufacturing")
    );
    expect(CAPACITY_BUILD_TURNS("construction")).toBeLessThanOrEqual(
      CAPACITY_BUILD_TURNS("manufacturing")
    );
    expect(CAPACITY_BUILD_TURNS("telecommunications")).toBeGreaterThan(
      CAPACITY_BUILD_TURNS("technology")
    );
  });
});

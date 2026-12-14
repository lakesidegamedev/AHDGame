import { describe, expect, it } from "vitest";
import { CAPACITY_BUILD_TURNS } from "@/lib/constants/capacityEconomy";
import { acceleratedBuildWindow } from "@/lib/turn/corporation/sectorTurn/shortageBuildSpeedup";
import {
  CAPEX_PACING_LOG_SLOPE,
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

  it("scales duration smoothly and sublinearly for large orders without multi-week linear cliffs", () => {
    const t1 = pacedBuildTurns({ baseTurns: 48, unitsOrdered: 250, plantUnits: 250 });
    const t10 = pacedBuildTurns({ baseTurns: 48, unitsOrdered: 2_500, plantUnits: 250 });
    const t100 = pacedBuildTurns({ baseTurns: 48, unitsOrdered: 25_000, plantUnits: 250 });
    const t1000 = pacedBuildTurns({ baseTurns: 48, unitsOrdered: 250_000, plantUnits: 250 });
    const tMedia30k = pacedBuildTurns({
      baseTurns: 24,
      unitsOrdered: 29_903 * 80,
      plantUnits: 80,
    });
    const tMega = pacedBuildTurns({ baseTurns: 29, unitsOrdered: 32_605_200, plantUnits: 60 });

    expect(t1).toBe(48);
    expect(t10).toBeGreaterThan(t1);
    expect(t100).toBeGreaterThan(t10);
    expect(t1000).toBeGreaterThan(t100);
    // Late-game multi-thousand-plant orders remain sublinear (~2-4 real-life days)
    // instead of blowing up to 1,200-21,737 turns under a flat plants/turn wall.
    expect(tMedia30k).toBe(Math.ceil(24 * (1 + CAPEX_PACING_LOG_SLOPE * Math.log(29_903))));
    expect(tMedia30k).toBeGreaterThan(24);
    expect(tMedia30k).toBeLessThan(72);
    expect(tMega).toBe(Math.ceil(29 * (1 + CAPEX_PACING_LOG_SLOPE * Math.log(543_420))));
    expect(tMega).toBeGreaterThan(29);
    expect(tMega).toBeLessThan(96);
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
    expect(stacked).toBe(Math.ceil(36 * (1 + CAPEX_PACING_LOG_SLOPE * Math.log(6_000))));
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

  it("applies a sublinear floor to shortage speedup without blocking large-order acceleration", () => {
    const smallFloor = minAcceleratedRemainingTurns({
      unitsOrdered: 60,
      plantUnits: 60,
      undeliveredFraction: 1,
    });
    const megaPlants = 10_000;
    const minTurns = minAcceleratedRemainingTurns({
      unitsOrdered: megaPlants * 60,
      plantUnits: 60,
      undeliveredFraction: 1,
    });
    expect(smallFloor).toBe(1);
    expect(minTurns).toBeGreaterThan(10);
    expect(minTurns).toBeLessThan(30);

    // When halving remaining time would drop below the sublinear floor, the floor holds.
    const floored = acceleratedBuildWindow(
      {
        unitsOrdered: megaPlants * 60,
        plantUnits: 60,
        costPaidAnchor: 1_000_000,
        startTurn: 100,
        onlineTurn: 130,
        smooth: true,
        deliveryBaseFraction: 0,
      },
      100,
      0.5
    );
    expect(floored).not.toBeNull();
    expect(floored!.onlineTurn - 100).toBe(minTurns);

    // A normal paced 60-turn mega-order still accelerates cleanly by 50%.
    const halved = acceleratedBuildWindow(
      {
        unitsOrdered: 29_903 * 80,
        plantUnits: 80,
        costPaidAnchor: 1_000_000,
        startTurn: 100,
        onlineTurn: 160,
        smooth: true,
        deliveryBaseFraction: 0,
      },
      100,
      0.5
    );
    expect(halved).not.toBeNull();
    expect(halved!.onlineTurn - 100).toBe(30);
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

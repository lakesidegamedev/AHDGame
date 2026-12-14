import { describe, expect, it } from "vitest";
import { CAPACITY_BUILD_TURNS } from "@/lib/constants/capacityEconomy";
import { acceleratedBuildWindow } from "@/lib/turn/corporation/sectorTurn/shortageBuildSpeedup";
import {
  CAPEX_PACING_LOG_SLOPE,
  CAPEX_PACING_MAX_MULTIPLIER,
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
    expect(t10).toBe(57);
    expect(t100).toBe(66);
    expect(t1000).toBe(75);
    // Late-game multi-thousand-plant orders stay compact (capped at 2.0x base)
    // so mega-builds remain slower than single plants without starving capex flow.
    expect(tMedia30k).toBe(
      Math.ceil(
        24 * Math.min(CAPEX_PACING_MAX_MULTIPLIER, 1 + CAPEX_PACING_LOG_SLOPE * Math.log(29_903))
      )
    );
    expect(tMedia30k).toBe(44);
    expect(tMega).toBe(
      Math.ceil(
        29 * Math.min(CAPEX_PACING_MAX_MULTIPLIER, 1 + CAPEX_PACING_LOG_SLOPE * Math.log(543_420))
      )
    );
    expect(tMega).toBe(58);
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
    expect(stacked).toBe(
      Math.ceil(
        36 * Math.min(CAPEX_PACING_MAX_MULTIPLIER, 1 + CAPEX_PACING_LOG_SLOPE * Math.log(6_000))
      )
    );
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

  it("preserves mid-size shortage speedup without inversion while capping mega-order floors sublinearly", () => {
    const f1 = minAcceleratedRemainingTurns({ unitsOrdered: 60, plantUnits: 60 });
    const f10 = minAcceleratedRemainingTurns({ unitsOrdered: 10 * 60, plantUnits: 60 });
    const f100 = minAcceleratedRemainingTurns({ unitsOrdered: 100 * 60, plantUnits: 60 });
    const f500 = minAcceleratedRemainingTurns({ unitsOrdered: 500 * 60, plantUnits: 60 });
    const megaPlants = 10_000;
    const minTurns = minAcceleratedRemainingTurns({
      unitsOrdered: megaPlants * 60,
      plantUnits: 60,
      undeliveredFraction: 1,
    });
    const f30k = minAcceleratedRemainingTurns({ unitsOrdered: 29_903 * 80, plantUnits: 80 });

    // Small shortages stay at ceil(p / 37.5); larger orders follow ceil(1 + ln(p)).
    expect(f1).toBe(1);
    expect(f10).toBe(1);
    expect(f100).toBe(3);
    expect(f500).toBe(8);
    // Monotonic non-decreasing everywhere, bounded logarithmically for mega-orders.
    expect(minTurns).toBe(11);
    expect(f30k).toBe(12);

    // When halving remaining time would drop below the sublinear floor, the floor holds.
    const floored = acceleratedBuildWindow(
      {
        unitsOrdered: megaPlants * 60,
        plantUnits: 60,
        costPaidAnchor: 1_000_000,
        startTurn: 100,
        onlineTurn: 118,
        smooth: true,
        deliveryBaseFraction: 0,
      },
      100,
      0.5
    );
    expect(floored).not.toBeNull();
    expect(floored!.onlineTurn - 100).toBe(minTurns);

    // A normal paced 44-turn mega-order still accelerates cleanly by 50%.
    const halved = acceleratedBuildWindow(
      {
        unitsOrdered: 29_903 * 80,
        plantUnits: 80,
        costPaidAnchor: 1_000_000,
        startTurn: 100,
        onlineTurn: 144,
        smooth: true,
        deliveryBaseFraction: 0,
      },
      100,
      0.5
    );
    expect(halved).not.toBeNull();
    expect(halved!.onlineTurn - 100).toBe(22);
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

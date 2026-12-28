import { describe, expect, it } from "vitest";
import { plantBuildProgress, wholeBuiltPlantCount } from "./plantBuildProgress";
import { summarizeBuildQueue } from "@/lib/corporations/sectorBuildQueue";
import { deliveredFraction } from "@/lib/corporations/buildDelivery";
import type { SectorBuildOrder } from "@/lib/db/types/corporation";

const order = (over: Partial<SectorBuildOrder>): SectorBuildOrder => ({
  unitsOrdered: 8_500,
  costPaidAnchor: 1_000,
  startTurn: 100,
  onlineTurn: 200,
  smooth: true,
  deliveryBaseFraction: 0,
  ...over,
});

describe("plantBuildProgress", () => {
  it("counts a plant as built only once all of it has arrived", () => {
    const p = plantBuildProgress([{ unitsOrdered: 1_000, unitsDelivered: 990 }], 100);
    expect(p).toEqual({ ordered: 10, built: 9, building: 1 });
  });

  it("never reports more built than ordered", () => {
    const p = plantBuildProgress([{ unitsOrdered: 300, unitsDelivered: 9_999 }], 100);
    expect(p).toEqual({ ordered: 3, built: 3, building: 0 });
  });

  it("matches the sector panel and the Operations table on the same queue", () => {
    const queue = [order({}), order({ unitsOrdered: 3_700, startTurn: 120, onlineTurn: 180 })];
    const size = 100;
    const currentTurn = 150;
    const settled = 149;
    // Sector panel: per order, from the order's own settled delivery.
    const panel = queue
      .map((o) =>
        plantBuildProgress(
          [
            {
              unitsOrdered: o.unitsOrdered,
              unitsDelivered: o.unitsOrdered * deliveredFraction(o, settled),
            },
          ],
          size
        )
      )
      .reduce((a, b) => ({
        ordered: a.ordered + b.ordered,
        built: a.built + b.built,
        building: a.building + b.building,
      }));
    // Operations table: the list summary through the same helper.
    const summary = summarizeBuildQueue(queue, currentTurn, settled);
    expect(plantBuildProgress(summary?.orderUnits ?? [], size)).toEqual(panel);
  });

  it("stops counting delivery at the settled turn, not the schedule", () => {
    const queue = [order({})];
    const caughtUp = summarizeBuildQueue(queue, 150, 150);
    const lagging = summarizeBuildQueue(queue, 150, 110);
    const built = (s: typeof caughtUp) => plantBuildProgress(s?.orderUnits ?? [], 100).built;
    expect(built(lagging)).toBeLessThan(built(caughtUp));
  });

  it("uses each order's stamped plantUnits when present (pre-1.24 orders on a 25x sector)", () => {
    const p = plantBuildProgress(
      [
        { unitsOrdered: 100, unitsDelivered: 25, plantUnits: 25 },
        { unitsOrdered: 1_250, unitsDelivered: 625, plantUnits: 625 },
      ],
      625
    );
    expect(p).toEqual({ ordered: 6, built: 2, building: 4 });
  });

  it("falls back to the sector size when plantUnits is missing or invalid", () => {
    expect(
      plantBuildProgress(
        [
          { unitsOrdered: 1_250, unitsDelivered: 625 },
          { unitsOrdered: 625, unitsDelivered: 0, plantUnits: 0 },
          { unitsOrdered: 625, unitsDelivered: 625, plantUnits: Number.NaN },
        ],
        625
      )
    ).toEqual({ ordered: 4, built: 2, building: 2 });
  });
});

describe("wholeBuiltPlantCount", () => {
  it("drops a partly delivered plant that rounding counted", () => {
    // 81.6 plants delivered rounds to 82 in a header; the list says 81 built.
    expect(wholeBuiltPlantCount(82, [{ unitsOrdered: 8600, unitsDelivered: 8160 }], 100)).toBe(81);
  });
  it("keeps the count when the partial plant rounded down", () => {
    expect(wholeBuiltPlantCount(81, [{ unitsOrdered: 8600, unitsDelivered: 8130 }], 100)).toBe(81);
  });
  it("leaves the count alone with no open orders", () => {
    expect(wholeBuiltPlantCount(12, [], 100)).toBe(12);
  });
  it("keeps counting partial rounding in the sector's current plant size for pre-1.24 orders", () => {
    // A 12.5-unit partial delivery on a legacy 25-unit order is negligible vs a 625-unit plant.
    expect(
      wholeBuiltPlantCount(4, [{ unitsOrdered: 25, unitsDelivered: 12.5, plantUnits: 25 }], 625)
    ).toBe(4);
  });
});

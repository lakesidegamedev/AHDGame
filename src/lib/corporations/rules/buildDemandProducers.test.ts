import { describe, expect, it } from "vitest";
import { remainingBuildQueue } from "./buildDemandProducers";

describe("remainingBuildQueue", () => {
  const order = { unitsOrdered: 100, costPaidAnchor: 500, startTurn: 10, onlineTurn: 20 };

  it("excludes completed work and the portions delivered before and after acceleration", () => {
    const accelerated = { ...order, deliveryBaseFraction: 0.4, acceleratedFromTurn: 35 };
    expect(remainingBuildQueue([accelerated, { ...order, onlineTurn: 14 }], 15)).toEqual({
      units: expect.closeTo(30),
      lastTurn: 20,
    });
    expect(remainingBuildQueue([accelerated], 20)).toEqual({ units: 0, lastTurn: null });
  });

  it("does not promise a calendar finish for a partly delivered material order", () => {
    const material = {
      ...order,
      capexMode: "material_v1" as const,
      unitsDelivered: 75,
      onlineTurn: 12,
    };
    expect(remainingBuildQueue([material, order], 15)).toEqual({ units: 125, lastTurn: null });
    expect(remainingBuildQueue([{ ...material, unitsDelivered: 100 }, order], 15)).toEqual({
      units: 100,
      lastTurn: 20,
    });
  });
});

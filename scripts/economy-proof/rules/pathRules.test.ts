import { describe, expect, it } from "vitest";
import { growthFromBuilds, markPath, shareInPlace, type BuildOrderRow } from "./pathRules";

const order: BuildOrderRow = {
  id: "plant",
  size: 100,
  units: 40,
  startTurn: 10,
  onlineTurn: 20,
  delivered: null,
  base: 0,
};

describe("shareInPlace", () => {
  it("arrives evenly and never passes the whole order", () => {
    expect(shareInPlace(order, 10, 10)).toBe(0);
    expect(shareInPlace(order, 15, 10)).toBe(0.5);
    expect(shareInPlace(order, 30, 10)).toBe(1);
  });
  it("runs an order paced by materials on from where it was read", () => {
    expect(shareInPlace({ ...order, delivered: 0.6 }, 15, 10)).toBeCloseTo(0.8);
  });
});

describe("growthFromBuilds", () => {
  it("compares what arrives with the plant's size at the time", () => {
    // Read on turn 15 at size 100, so on turn 10 the plant was still 80.
    expect(growthFromBuilds([order], 10, 11, 15).get("plant")).toBeCloseTo(4 / 80);
  });
  it("adds up several orders for one plant and stops when they are done", () => {
    expect(growthFromBuilds([order, order], 19, 20, 10).get("plant")).toBeCloseTo(8 / 172);
    expect(growthFromBuilds([order], 20, 25, 10).size).toBe(0);
  });
});

describe("markPath", () => {
  it("measures the miss beside guessing no change", () => {
    const real = new Map([[2, { steel: 110, coal: 50 }]]);
    const [mark] = markPath(
      { steel: 100, coal: 50 },
      [
        { turn: 2, prices: { steel: 110, coal: 55 } },
        { turn: 3, prices: { steel: 1, coal: 1 } },
      ],
      real
    );
    expect(mark.miss).toBeCloseTo(0.05);
    expect(mark.noChange).toBeCloseTo((1 - 100 / 110) / 2);
    expect(mark.worst[0].good).toBe("coal");
  });
});

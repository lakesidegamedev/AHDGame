import { describe, expect, it } from "vitest";
import { receive, spoil, take } from "./stockLedger";

describe("shelf stock at average cost", () => {
  it("averages the cost of new stock in", () => {
    expect(receive({ units: 100, averageCost: 1 }, 100, 2)).toEqual({
      units: 200,
      averageCost: 1.5,
    });
    expect(receive(undefined, 50, 1.2)).toEqual({ units: 50, averageCost: 1.2 });
  });

  it("charges cost of goods at average cost and never sells stock it lacks", () => {
    const sold = take({ units: 100, averageCost: 1.5 }, 150);
    expect(sold.units).toBe(100);
    expect(sold.costOfGoods).toBe(150);
    expect(sold.line.units).toBe(0);
  });

  it("writes spoiled stock off at average cost", () => {
    const spoiled = spoil({ units: 100, averageCost: 2 }, 0.04);
    expect(spoiled.spoiledUnits).toBeCloseTo(4);
    expect(spoiled.writeOff).toBeCloseTo(8);
    expect(spoiled.line.units).toBeCloseTo(96);
  });
});

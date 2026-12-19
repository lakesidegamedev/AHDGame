import { describe, expect, it } from "vitest";
import { fundedIdleWeights } from "./sectorFundedIdle";

describe("fundedIdleWeights", () => {
  it("names the input that cut the run", () => {
    const weights = fundedIdleWeights(
      {
        turn: 10,
        activeUnits: 100,
        offeredUnits: 50,
        soldUnits: 50,
        producedUnits: 50,
        plannedRunShare: 1,
        billedRunShare: 0.5,
        runCutBy: ["inputs"],
        bindingInput: "steel",
      } as never,
      10
    );
    const inputs = weights?.find((w) => w.cause === "inputs");
    expect(inputs?.heldInput).toBe("Steel & Metals");
  });

  it("names deposits when an extraction geology cap explains the idle gap", () => {
    const weights = fundedIdleWeights(
      {
        turn: 10,
        activeUnits: 100,
        offeredUnits: 32,
        soldUnits: 0,
        producedUnits: 13,
        plannedRunShare: 1,
        billedRunShare: 1,
        runCutBy: [],
        products: [
          { commodity: "coal", internalDeliveredUnits: 12 },
          { commodity: "timber", internalDeliveredUnits: 1 },
        ],
      } as never,
      10,
      0.102
    );
    const deposits = weights?.find((w) => w.cause === "deposits");
    expect(deposits?.w).toBeCloseTo(1 - 0.102, 12);
    expect(weights?.some((w) => w.cause === "inputs" || w.cause === "cash")).toBe(false);
  });

  it("does not blame deposits when the geology reading is full or absent", () => {
    const base = {
      turn: 10,
      activeUnits: 100,
      offeredUnits: 100,
      soldUnits: 100,
      producedUnits: 50,
      plannedRunShare: 1,
      billedRunShare: 1,
      runCutBy: [],
    } as never;
    expect(fundedIdleWeights(base, 10, 1)).toEqual([]);
    expect(fundedIdleWeights(base, 10, null)).toEqual([]);
  });
});

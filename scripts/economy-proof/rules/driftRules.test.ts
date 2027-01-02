import { describe, expect, it } from "vitest";
import { driftOf, fadedDrift, NO_DRIFT, type PlantState } from "./driftRules";

const plant = (id: string, over: Partial<PlantState> = {}): PlantState => ({
  id,
  group: "energy",
  run: 0.5,
  capacity: 10,
  outputMultiplier: 1,
  labourCost: 100,
  inputs: { coal: 2 },
  ...over,
});
const turn = (over: Partial<PlantState> = {}) => ["a", "b", "c"].map((id) => plant(id, over));

describe("how plants drift", () => {
  it("does not take running harder for a drift", () => {
    const played = [turn(), turn({ run: 0.75, outputMultiplier: 1.5, labourCost: 150 })];
    expect(driftOf(played).get("energy")).toEqual(NO_DRIFT);
  });

  it("sees output climb, input use fall and new plants open", () => {
    const after = [...turn({ outputMultiplier: 1.05, inputs: { coal: 1.98 } }), plant("new")];
    const drift = driftOf([turn(), after]).get("energy")!;
    expect(drift.output).toBeCloseTo(1.05);
    expect(drift.inputs).toBeCloseTo(0.99);
    // A third more plants in one turn is opening day, not a pace to keep up.
    expect(drift.capacity).toBeCloseTo(1.1);
  });

  it("is not moved by one odd plant", () => {
    const after = [plant("a", { outputMultiplier: 9 }), plant("b"), plant("c")];
    expect(driftOf([turn(), after]).get("energy")!.output).toBe(1);
  });

  it("leaves out the first step once there are enough, because a new world is settling", () => {
    const steady = turn({ labourCost: 91 });
    const played = [turn(), steady, steady, steady];
    expect(driftOf(played).get("energy")!.labour).toBe(1);
    expect(driftOf(played.slice(0, 2)).get("energy")!.labour).toBeCloseTo(0.91);
  });

  it("knows nothing from one turn and lets what it saw fade", () => {
    expect(driftOf([turn()]).size).toBe(0);
    const drift = { ...NO_DRIFT, output: 1.05 };
    expect(fadedDrift(drift, 0).output).toBeCloseTo(1.05);
    expect(fadedDrift(drift, 200).output).toBeCloseTo(1);
  });
});

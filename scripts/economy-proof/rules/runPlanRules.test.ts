import { describe, expect, it } from "vitest";
import { atRun, plannedRun } from "./runPlanRules";

const around = {
  stages: { runPlanStage: 3, demandPlanStage: 1 },
  stockCoverTurns: 1,
  resilient: false,
  pressureByBook: new Map<string, number>(),
};
/** Ran at half of 100 units and paid its way unless told otherwise. */
const receipt = {
  activeUnits: 100,
  plannedRunShare: 0.5,
  producedUnits: 50,
  offeredUnits: 50,
  soldUnits: 50,
  revenue: 500,
  inputsConsumed: 100,
  labourPaid: 100,
  otherOperatingPaid: 50,
};

describe("how hard a plant runs next turn", () => {
  it("runs more after selling out at a profit and less after selling at a loss", () => {
    expect(plannedRun(receipt, around).run).toBeGreaterThan(0.5);
    expect(plannedRun({ ...receipt, revenue: 100 }, around).run).toBeLessThan(0.5);
  });

  it("drops no further in a turn than the game lets it", () => {
    const glut = { ...receipt, soldUnits: 0, revenue: 0 };
    const free = plannedRun(glut, around).run;
    const paced = plannedRun(glut, { ...around, stages: { ...around.stages, runPaceDrop: 0.05 } });
    expect(paced.run).toBeGreaterThan(free);
  });
});

describe("a plant at another pace", () => {
  const plan = {
    outputMultiplier: 0.5,
    labourCost: 100,
    otherOperatingCost: 60,
    idleOperatingCost: 10,
  };

  it("makes more and pays more wages and upkeep, while standing idle costs the same", () => {
    const faster = atRun(plan, 0.5, 0.75);
    expect(faster.outputMultiplier).toBeCloseTo(0.75);
    expect(faster.labourCost).toBeCloseTo(150);
    expect(faster.idleOperatingCost).toBe(10);
    expect(faster.otherOperatingCost).toBeCloseTo(85);
  });

  it("never has more upkeep to set money aside for than it pays", () => {
    const faster = atRun({ ...plan, reserveEligibleUpkeep: 60 }, 0.5, 0.75);
    expect(faster.reserveEligibleUpkeep).toBe(faster.otherOperatingCost);
  });

  it("is unchanged at the same pace", () => {
    expect(atRun(plan, 0.5, 0.5)).toEqual(plan);
  });
});

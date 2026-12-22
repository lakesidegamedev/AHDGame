import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import {
  computeStateUnionSignal,
  UNION_LABOUR_APPEAL_CAP,
  UNION_TURNOUT_LIFT_CAP,
  unionLabourCandidateMultiplier,
  unionWorkingClassTurnoutBoostByBucket,
} from "./unionMobilization";

describe("unionMobilization", () => {
  it("computes worker-weighted union density and live dispute count", () => {
    const s1 = new ObjectId();
    const s2 = new ObjectId();
    const signal = computeStateUnionSignal(
      [
        { _id: s1, workers: 900, unionization: 80 },
        { _id: s2, workers: 100, unionization: 20 },
      ],
      new Set([s1.toString()])
    );
    expect(signal).not.toBeNull();
    expect(signal!.avgUnionization).toBeCloseTo(74, 10);
    expect(signal!.activeDisputeCount).toBe(1);
    expect(signal!.workerTotal).toBe(1000);
  });

  it("lifts working-class and no-college bucket turnout capped cleanly", () => {
    const low = unionWorkingClassTurnoutBoostByBucket({
      avgUnionization: 10,
      activeDisputeCount: 0,
      workerTotal: 100,
    });
    expect(low).toBeUndefined();

    const high = unionWorkingClassTurnoutBoostByBucket({
      avgUnionization: 95,
      activeDisputeCount: 3,
      workerTotal: 1000,
    });
    expect(high).toBeDefined();
    expect(high!["wealth:low"]).toBe(UNION_TURNOUT_LIFT_CAP);
    expect(high!["education:no_college"]).toBeCloseTo(UNION_TURNOUT_LIFT_CAP * 0.75, 10);
  });

  it("rewards pro-labour candidates in union/strike states and leaves right-leaning neutral", () => {
    const signal = { avgUnionization: 65, activeDisputeCount: 1, workerTotal: 1000 };
    expect(unionLabourCandidateMultiplier(signal, 2.5)).toBe(1);
    const leftMult = unionLabourCandidateMultiplier(signal, -5);
    expect(leftMult).toBeGreaterThan(1);
    expect(leftMult).toBeLessThanOrEqual(1 + UNION_LABOUR_APPEAL_CAP);
  });
});

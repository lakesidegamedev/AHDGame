import { describe, expect, it } from "vitest";
import {
  criticalT,
  judgeProof,
  measureEffect,
  remainingMovement,
  type Claim,
  type WorldRuns,
} from "./proofRules";
import type { TurnReading } from "./types";

const TURNS = 6;
/** Run-to-run drift of a few parts in ten thousand, as the real market shows. */
const DRIFT = [0, 3e-4, -2e-4];

function run(
  drift: number,
  shape: (turn: number) => { revenue: number; losing: number },
  residual = 0
): TurnReading[] {
  return Array.from({ length: TURNS }, (_, t) => {
    const { revenue, losing } = shape(t);
    return {
      turn: 100 + t,
      metrics: {
        "level.revenue": 1000 * (1 + revenue) * (1 + drift),
        "level.wages": 400 * (1 + drift),
        "level.householdBasket": 300 * (1 + drift),
        "share.householdFill": 0.9 + drift,
        "share.losing": 0.2 + losing + drift,
        "share.idle": 0.05 + drift,
        "level.price:steel": 50 * (1 + revenue * 3) * (1 + drift),
      },
      residuals: { importsEqualExports: residual, walletsBelowZero: 0 },
    };
  });
}

const flat = () => ({ revenue: 0, losing: 0 });
function world(shape: Parameters<typeof run>[1], name = "live", residual = 0): WorldRuns {
  return {
    world: name,
    current: DRIFT.map((d) => run(d, flat)),
    proposed: DRIFT.map((d) => run(-d, shape, residual)),
  };
}
const fewerLosing: Claim = { metric: "share.losing", direction: "down", atLeast: 0.03 };

describe("criticalT", () => {
  it("matches the published 95% table", () => {
    expect(criticalT(4)).toBeCloseTo(2.776, 2);
    expect(criticalT(10)).toBeCloseTo(2.228, 2);
  });
});

describe("judgeProof", () => {
  it("proves a settled effect that clears its minimum in every world", () => {
    const shape = () => ({ revenue: 0.01, losing: -0.05 });
    const verdict = judgeProof([world(shape), world(shape, "2027")], [fewerLosing]);
    expect(verdict.reasons).toEqual([]);
    expect(verdict.finding).toBe("proven");
  });

  it("refutes a claim when the change does nothing", () => {
    const verdict = judgeProof([world(flat)], [fewerLosing]);
    expect(verdict.finding).toBe("refuted");
  });

  it("does not credit a difference the same rules produce by themselves", () => {
    const runs = world(flat);
    runs.current = [0, 0.04, -0.04].map((d) => run(0, () => ({ revenue: 0, losing: d })));
    runs.proposed = [-0.04, -0.05, 0.03].map((d) => run(0, () => ({ revenue: 0, losing: d })));
    const verdict = judgeProof([runs], [{ ...fewerLosing, atLeast: 0.01 }]);
    expect(verdict.finding).toBe("not shown");
  });

  it("fails when one world disagrees", () => {
    const verdict = judgeProof(
      [world(() => ({ revenue: 0, losing: -0.05 })), world(flat, "2027")],
      [fewerLosing]
    );
    expect(verdict.finding).toBe("refuted");
    expect(verdict.reasons).toEqual(["2027: share.losing refuted"]);
  });

  it("refuses a real gain that costs a protected figure too much", () => {
    const verdict = judgeProof([world(() => ({ revenue: -0.05, losing: -0.05 }))], [fewerLosing]);
    expect(verdict.finding).toBe("refuted");
    expect(verdict.reasons).toContain("live: level.revenue harmed");
  });

  it("refuses any change that breaks the books, however good the effect", () => {
    const verdict = judgeProof(
      [world(() => ({ revenue: 0, losing: -0.05 }), "live", 1e-4)],
      [fewerLosing]
    );
    expect(verdict.finding).toBe("refuted");
    expect(verdict.worlds[0].accounting.failures).toEqual(["importsEqualExports"]);
  });

  it("does not call an effect proven while it is still building", () => {
    const verdict = judgeProof(
      [world((t) => ({ revenue: 0, losing: -0.03 * (t + 1) }))],
      [fewerLosing]
    );
    expect(verdict.finding).toBe("not shown");
  });

  it("reports a large movement nobody claimed", () => {
    const verdict = judgeProof([world(() => ({ revenue: 0.01, losing: -0.05 }))], [fewerLosing]);
    expect(verdict.worlds[0].surprises.map((s) => s.metric)).toEqual(["level.price:steel"]);
  });

  it("does not pass a figure the world never recorded", () => {
    const claim: Claim = { metric: "share.losing:toys", direction: "down", atLeast: 0.01 };
    expect(judgeProof([world(flat)], [claim]).finding).toBe("not shown");
  });

  it("needs a claim", () => {
    expect(() => judgeProof([world(flat)], [])).toThrow("at least one claim");
  });
});

describe("remainingMovement", () => {
  it("bounds a geometric approach by the distance still to go", () => {
    const path = Array.from({ length: 7 }, (_, t) => 1 - 0.5 ** t);
    const { tail, settling } = remainingMovement(path, 1e-6);
    expect(settling).toBe(true);
    expect(path[6] + tail).toBeGreaterThanOrEqual(0.999);
  });

  it("will not call a short window settled", () => {
    expect(remainingMovement([0, 1, 1], 1).settling).toBe(false);
  });
});

describe("measureEffect", () => {
  it("needs repeats on both sides", () => {
    const runs = world(flat);
    runs.proposed = runs.proposed.slice(0, 1);
    expect(measureEffect(runs, "share.losing")).toBeNull();
  });
});

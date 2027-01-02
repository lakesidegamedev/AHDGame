import { describe, expect, it } from "vitest";
import { trackOf } from "./outlookRules";
import { sameOpening, scoreSimulated } from "./simulatedRules";

const TURNS = 120;
/** Ten countries that grow at their own pace, which changes halfway. */
const world = (turns: number, pace: (who: number, turn: number) => number, opening = 100) =>
  Array.from({ length: 10 }, (_, who) => {
    let value = opening;
    return trackOf(
      String(who),
      Array.from({ length: turns }, (_unused, turn) => ({
        turn,
        value: turn === 0 ? value : (value *= 1 + pace(who, turn)),
      })),
      turns - 1,
      "amount"
    );
  });
const turning = (who: number, turn: number) => (turn < 60 ? 0.002 : -0.001) * (who + 1);

describe("simulated worlds", () => {
  const real = world(TURNS, turning);

  it("rewards a run that saw the turn coming, which growth alone cannot", () => {
    const score = scoreSimulated(
      real,
      world(TURNS, (who, turn) => turning(who, turn) * 1.1),
      24
    )!;
    expect(score.simulated).toBeCloseTo(0.1, 1);
    expect(score.won).toBe(1);
    expect(score.growthGoesOn).toBeGreaterThan(score.simulated);
  });

  it("marks down a run that went the other way", () => {
    const score = scoreSimulated(
      real,
      world(TURNS, (who, turn) => -turning(who, turn)),
      24
    )!;
    expect(score.simulated).toBeGreaterThan(1);
    // Around the turn itself the real move is nearly nothing, and either guess can be nearer.
    expect(score.won).toBeLessThan(0.05);
  });

  it("uses only turns both worlds have, and only separate starts as evidence", () => {
    const score = scoreSimulated(real, world(101, turning), 72)!;
    expect(score.separate).toBe(1);
    expect(score.simulated).toBeCloseTo(0);
    expect(scoreSimulated(real, world(80, turning), 72)).toBeNull();
  });

  it("tells another opening apart", () => {
    expect(sameOpening(real, world(50, turning))).toBe(true);
    expect(sameOpening(real, world(50, turning, 130))).toBe(false);
    expect(sameOpening(real, [])).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { builtUp, longView, type Point } from "./longViewRules";
import {
  ENOUGH_MARKS,
  markPredictions,
  trackRecord,
  type MarkedPrediction,
} from "./trackRecordRules";

function noise(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648 - 0.5;
  };
}

/** Pulled back toward 0.8 every turn, with a random knock. */
function settling(turns: number): Point[] {
  const next = noise(3);
  let value = 0.8;
  return Array.from({ length: turns }, (_, turn) => {
    value = 0.8 + (value - 0.8) * 0.5 + next() * 0.05;
    return { turn, value };
  });
}

describe("long view", () => {
  it("learns that a figure returns to normal, and says how wide the range is", () => {
    const view = longView("share.averageFill", settling(500), [1, 6, 24])!;
    expect(view.model).toBe("returns to normal");
    expect(view.skill).toBeLessThan(1);
    expect(view.covered).toBeGreaterThan(0.8);
    expect(view.persistence).toBeGreaterThan(0.3);
    expect(view.persistence).toBeLessThan(0.7);
    expect(view.projections[2].expected).toBeCloseTo(0.8, 1);
  });

  it("keeps shares between 0 and 1", () => {
    const view = longView("share.averageFill", settling(500), [1, 6, 24], 50)!;
    for (const row of view.projections) {
      expect(row.low).toBeGreaterThanOrEqual(0);
      expect(row.high).toBeLessThanOrEqual(1);
    }
  });

  it("refuses to project from too little history", () => {
    expect(longView("level.price", settling(80), [1, 24])).toBeNull();
  });

  it("adds a lasting change up only as far as old shocks fade", () => {
    expect(builtUp(1, 0, 10)).toBe(1);
    expect(builtUp(1, 0.5, 100)).toBeCloseTo(2, 10);
    expect(builtUp(1, 1, 10)).toBe(10);
  });
});

const mark = (actual: number): MarkedPrediction => ({
  metric: "share.averageFill",
  from: 1,
  turn: 2,
  expected: 0.5,
  low: 0.4,
  high: 0.6,
  still: 0.45,
  actual,
});

describe("track record", () => {
  it("marks a projection only once its turn has happened", () => {
    const { actual: _, ...open } = mark(0);
    const later = { ...open, turn: 9 };
    const result = markPredictions([open, later], new Map([["share.averageFill@2", 0.52]]));
    expect(result.marked).toEqual([{ ...open, actual: 0.52 }]);
    expect(result.open).toEqual([later]);
  });

  it("widens ranges that keep missing and stops recommending the figure", () => {
    const record = trackRecord(
      "share.averageFill",
      Array.from({ length: 40 }, () => mark(0.75))
    );
    expect(record.inRange).toBe(0);
    expect(record.widen).toBeCloseTo(2.5, 8);
    expect(record.trust).toBe("do not use");
  });

  it("narrows ranges that were too cautious", () => {
    const record = trackRecord(
      "share.averageFill",
      Array.from({ length: 40 }, () => mark(0.51))
    );
    expect(record.widen).toBe(0.5);
    expect(record.trust).toBe("trusted");
  });

  it("claims nothing from a handful of marks", () => {
    const few = Array.from({ length: ENOUGH_MARKS - 1 }, () => mark(0.9));
    expect(trackRecord("share.averageFill", few)).toMatchObject({
      widen: 1,
      trust: "too early to say",
    });
  });
});

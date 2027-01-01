import { describe, expect, it } from "vitest";
import type { Point } from "./longViewRules";
import {
  replayLongView,
  scoreForecasts,
  separateStarts,
  shownProjection,
  type ScoredForecast,
} from "./scoreboardRules";

const row = (from: number, ahead: number, miss: number, still: number): ScoredForecast => ({
  metric: "level.price",
  from,
  ahead,
  miss,
  still,
});

/** Fixed pseudo-random knocks between -0.5 and 0.5. */
function noise(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648 - 0.5;
  };
}

describe("scoreboard", () => {
  it("counts only windows that share no turns", () => {
    expect(separateStarts([0, 24, 48, 72, 96], 72)).toBe(2);
    expect(separateStarts([0, 24, 48, 72, 96], 24)).toBe(5);
  });

  it("passes a method only when it wins clearly and often", () => {
    const starts = [0, 10, 20, 30, 40, 50];
    const grade = (miss: number) => scoreForecasts(starts.map((s) => row(s, 6, miss, 1)))[0].grade;
    expect(grade(0.4)).toBe("beats no change");
    expect(grade(0.99)).toBe("no better than no change");
    expect(grade(1.3)).toBe("no better than no change");
  });

  it("does not let one lucky start carry a method that usually loses", () => {
    const rows = [row(0, 6, 0, 20), ...[10, 20, 30, 40, 50].map((from) => row(from, 6, 1.1, 1))];
    const [score] = scoreForecasts(rows);
    expect(score.ratio).toBeLessThan(0.95);
    expect(score.grade).toBe("no better than no change");
  });

  it("says when there is too little to go on, however good it looks", () => {
    const rows = [0, 24, 48, 72].map((from) => row(from, 72, 0.1, 1));
    expect(scoreForecasts(rows)[0].grade).toBe("too few starts");
  });

  it("never lets a replay see past its starting turn", () => {
    const next = noise(7);
    let value = 0.5;
    const calm: Point[] = Array.from({ length: 400 }, (_, turn) => {
      value = 0.5 + (value - 0.5) * 0.6 + next() * 0.05;
      return { turn, value };
    });
    const before = replayLongView("share.averageFill", calm, [1, 6], 20);
    const changed = calm.map((point) => (point.turn > 300 ? { ...point, value: 0.01 } : point));
    const after = replayLongView("share.averageFill", changed, [1, 6], 20);
    const early = (rows: ScoredForecast[]) => rows.filter((r) => r.from + r.ahead <= 300);
    expect(early(before).length).toBeGreaterThan(5);
    expect(early(after)).toEqual(early(before));
  });

  it("finds skill in figures that settle and never in random walks", () => {
    let found = 0;
    const seeds = [3, 7, 11, 19, 23, 31, 47, 59, 71, 83];
    for (const seed of seeds) {
      const next = noise(seed);
      let settled = 0.5;
      let walk = 5;
      const settling: Point[] = [];
      const wandering: Point[] = [];
      for (let turn = 0; turn < 900; turn++) {
        settled = 0.5 + (settled - 0.5) * 0.3 + next() * 0.1;
        walk += next() * 0.05;
        settling.push({ turn, value: settled });
        wandering.push({ turn, value: Math.exp(walk) });
      }
      const [good] = scoreForecasts(replayLongView("share.averageFill", settling, [24], 7));
      const [none] = scoreForecasts(replayLongView("level.price", wandering, [24], 7));
      if (good.grade === "beats no change") found++;
      expect(none.grade).toBe("no better than no change");
    }
    expect(found).toBeGreaterThanOrEqual(8);
  });

  it("hides a projection that has not earned its place but still gives a range", () => {
    const projection = { turnsAhead: 6, expected: 200, low: 150, high: 260 };
    const [bad] = scoreForecasts([0, 10, 20, 30, 40].map((from) => row(from, 6, 0.2, 0.1)));
    const hidden = shownProjection("level.price", 100, projection, bad);
    expect(hidden.expected).toBeNull();
    expect(hidden.low).toBeCloseTo(100 * Math.exp(-0.1));
    expect(hidden.high).toBeCloseTo(100 * Math.exp(0.1));
    const [good] = scoreForecasts([0, 10, 20, 30, 40].map((from) => row(from, 6, 0.02, 0.1)));
    expect(shownProjection("level.price", 100, projection, good).expected).toBe(200);
  });
});

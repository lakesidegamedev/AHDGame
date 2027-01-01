import { describe, expect, it } from "vitest";
import { scoreForecasts, separateStarts, type ScoredForecast } from "./scoreboardRules";

const row = (from: number, ahead: number, miss: number, still: number): ScoredForecast => ({
  metric: "level.price",
  from,
  ahead,
  miss,
  still,
});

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
});

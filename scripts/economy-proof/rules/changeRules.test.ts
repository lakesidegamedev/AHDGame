import { describe, expect, it } from "vitest";
import {
  amount,
  averageRun,
  effectLines,
  effectsOf,
  markEffects,
  momentsOf,
  type ForecastTurn,
} from "./changeRules";

const run = (...turns: Record<string, number>[]): ForecastTurn[] =>
  turns.map((metrics, turn) => ({ turn, metrics }));

describe("what a change does", () => {
  const without = run(
    { "level.revenue": 100, "share.losing": 0.4, "level.price:steel": 10 },
    { "level.revenue": 100, "share.losing": 0.4, "level.price:steel": 10 }
  );
  const withIt = run(
    { "level.revenue": 110, "share.losing": 0.3, "level.price:steel": 10 },
    { "level.revenue": 120, "share.losing": 0.2, "level.price:steel": 5 }
  );

  it("reads a level in percent and a share in points", () => {
    const effects = effectsOf(without, withIt);
    const of = (metric: string) => effects.find((one) => one.metric === metric)!.byTurn;
    expect(of("level.revenue")[1]).toBeCloseTo(0.2);
    expect(of("share.losing")[1]).toBeCloseTo(-0.2);
    expect(amount("level.revenue", 0.2)).toBe("+20.0%");
    expect(amount("share.losing", -0.2)).toBe("-20.0 points");
  });

  it("leaves out a figure that one side lacks or that starts at nothing", () => {
    const effects = effectsOf(
      run({ "level.revenue": 100, "level.gone": 5, "level.empty": 0 }),
      run({ "level.revenue": 100, "level.empty": 3 })
    );
    expect(effects.map((one) => one.metric)).toEqual(["level.revenue"]);
  });

  it("lists headlines and only the prices that move", () => {
    const text = effectLines(effectsOf(without, withIt)).join("\n");
    expect(text).toContain("| Company sales | +10.0% | +20.0% |");
    expect(text).toContain("| steel | +0.0% | -50.0% |");
    expect(text).not.toContain("Industry sales");
  });

  it("shows each moment once in a short forecast", () => {
    expect(momentsOf(1)).toEqual([0]);
    expect(momentsOf(2)).toEqual([0, 1]);
    expect(momentsOf(13)).toEqual([0, 6, 12]);
  });

  it("averages repeated runs over the shortest", () => {
    const average = averageRun([run({ a: 1 }, { a: 3 }), run({ a: 3 })]);
    expect(average).toEqual([{ turn: 0, metrics: { a: 2 } }]);
  });
});

describe("marking a forecast of a change", () => {
  const played = [
    { metric: "level.up", byTurn: [0.1] },
    { metric: "level.down", byTurn: [-0.1] },
    { metric: "level.still", byTurn: [0.001] },
  ];

  it("gives a perfect forecast no miss and leaves out what did not move", () => {
    expect(markEffects(played, played)).toEqual([{ ahead: 0, figures: 2, rightWay: 1, ratio: 0 }]);
  });

  it("gives saying nothing happens a miss of one and no right calls", () => {
    const nothing = played.map(({ metric }) => ({ metric, byTurn: [0] }));
    const [mark] = markEffects(nothing, played);
    expect(mark.rightWay).toBe(0);
    expect(mark.ratio).toBeCloseTo(1);
  });

  it("does not let one wild price decide the mark", () => {
    const wild = [{ metric: "level.up", byTurn: [50] }, played[1]];
    expect(markEffects(wild, played)[0].ratio).toBeCloseTo(4.5);
  });

  it("has no mark when nothing moved", () => {
    expect(markEffects([played[2]], [played[2]])).toEqual([]);
  });
});

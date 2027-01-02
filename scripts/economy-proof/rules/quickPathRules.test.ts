import { describe, expect, it } from "vitest";
import { effectsOf } from "./changeRules";
import { quickTurns, type ModelAnswer } from "./quickPathRules";

const answer = (sales: number, delivered: number): ModelAnswer => ({
  from: {
    turn: 5,
    goods: { coal: { asked: 10, delivered: 5, price: 2 } },
    industries: { energy: [100, 40, 20, 5], retail: [50, 10, 10, 5] },
  },
  steps: [
    {
      turn: 6,
      goods: {
        coal: { asked: 10, delivered, price: 2 },
        idle: { asked: 0, delivered: 0, price: 0 },
      },
      industries: { energy: [sales, 40, 20, 5], retail: [50, 10, 10, 5] },
    },
  ],
});

describe("the quick model's answer", () => {
  it("starts with the played turn and adds the industries up", () => {
    const turns = quickTurns(answer(150, 8));
    expect(turns.map((one) => one.turn)).toEqual([5, 6]);
    expect(turns[0].metrics["level.revenue"]).toBe(150);
    expect(turns[1].metrics["level.revenue"]).toBe(200);
    expect(turns[1].metrics["level.wages"]).toBe(30);
    expect(turns[1].metrics["share.fill:coal"]).toBeCloseTo(0.8);
  });

  it("says nothing about a good nobody asked for or sold", () => {
    const { metrics } = quickTurns(answer(150, 8))[1];
    expect(Object.keys(metrics).some((metric) => metric.endsWith(":idle"))).toBe(false);
  });

  it("compares two answers the way played turns are compared", () => {
    const effects = effectsOf(quickTurns(answer(100, 5)), quickTurns(answer(175, 8)));
    const of = (metric: string) => effects.find((one) => one.metric === metric)!.byTurn[1];
    expect(of("level.revenue")).toBeCloseTo(0.5);
    expect(of("share.fill:coal")).toBeCloseTo(0.3);
  });
});

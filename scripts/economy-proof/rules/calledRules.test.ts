import { describe, expect, it } from "vitest";
import { callsOf, markCalled, type Called } from "./calledRules";
import { trackOf } from "./outlookRules";

/** Grows by one a turn, as a rate so the numbers stay plain. */
const rising = (last: number) =>
  trackOf(
    "US",
    Array.from({ length: last + 1 }, (_, turn) => ({ turn, value: turn })),
    last,
    "rate"
  );
const called = (turn: number, expected: number): Called => ({
  figure: "jobs",
  scale: "rate",
  turn,
  madeAt: "2027-01-02T00:00:00.000Z",
  calls: [{ ahead: 24, who: "US", now: turn, expected, low: expected - 1, high: expected + 1 }],
});

describe("forecasts kept from the day they were made", () => {
  it("marks only those whose turns are over", () => {
    expect(markCalled([called(100, 124)], [rising(123)])).toEqual([]);
    expect(markCalled([called(100, 124)], [rising(124)])).toMatchObject([
      { ahead: 24, starts: 1, miss: 0, still: 24, inside: 1, grade: "too few starts" },
    ]);
  });

  it("needs five separate starts, and can find a forecast wanting", () => {
    const turns = [0, 24, 48, 72, 96];
    const good = turns.map((turn) => called(turn, turn + 20));
    const bad = turns.map((turn) => called(turn, turn - 20));
    expect(markCalled(good, [rising(200)])[0]).toMatchObject({
      separate: 5,
      inside: 0,
      grade: "beats no change",
    });
    expect(markCalled(bad, [rising(200)])[0].grade).toBe("no better than no change");
  });

  it("keeps only what had earned a forecast", () => {
    const view = {
      now: 1,
      expected: 2,
      low: 1,
      high: 3,
      method: {} as never,
    };
    const calls = callsOf(
      [rising(10), rising(10)],
      [
        { ahead: 24, earned: true, views: [view, null] },
        { ahead: 72, earned: false, views: [view, view] },
      ]
    );
    expect(calls).toEqual([{ ahead: 24, who: "US", now: 1, expected: 2, low: 1, high: 3 }]);
  });
});

import { describe, expect, it } from "vitest";
import { layoffGap, shortageGap } from "./hardship";

describe("layoffGap", () => {
  it("measures the rise from the recent low past an ordinary slowdown", () => {
    const points = [
      { turn: 1, value: 6 },
      { turn: 2, value: 4 },
      { turn: 3, value: 9 },
    ];
    expect(layoffGap(points)).toBe(3);
  });

  it("reads zero while unemployment is steady, high or falling", () => {
    expect(
      layoffGap([
        { turn: 1, value: 20 },
        { turn: 2, value: 18 },
      ])
    ).toBe(0);
    expect(layoffGap([{ turn: 1, value: 20 }])).toBeNull();
  });
});

describe("shortageGap", () => {
  it("reads the worst-supplied essential, not the average", () => {
    expect(
      shortageGap([
        { requested: 100, spillover: 0, filled: 100 },
        { requested: 100, spillover: 0, filled: 40 },
      ])
    ).toBe(50);
  });

  it("leaves substitution orders out and never reads below zero", () => {
    expect(shortageGap([{ requested: 120, spillover: 20, filled: 100 }])).toBe(0);
    expect(shortageGap([{ requested: 0, spillover: 0, filled: 0 }])).toBeNull();
    expect(shortageGap([])).toBeNull();
  });
});

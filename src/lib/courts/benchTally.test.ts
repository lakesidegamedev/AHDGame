import { describe, expect, it } from "vitest";
import { tallyBench } from "./benchTally";

describe("tallyBench", () => {
  it("counts the chosen axis without a historical outcome or country", () => {
    const judges = [
      { economicLean: 5, socialLean: -2 },
      { economicLean: -1, socialLean: -1 },
      { economicLean: 0, socialLean: 1 },
    ];
    expect(tallyBench(judges, "economic")).toEqual({
      seatedCount: 3,
      positiveCount: 1,
      negativeCount: 1,
      neutralCount: 1,
      majoritySide: 0,
    });
    expect(tallyBench(judges, "social").majoritySide).toBe(-1);
  });

  it("returns no majority for an empty bench", () => {
    expect(tallyBench([], "social")).toEqual({
      seatedCount: 0,
      positiveCount: 0,
      negativeCount: 0,
      neutralCount: 0,
      majoritySide: 0,
    });
  });
});

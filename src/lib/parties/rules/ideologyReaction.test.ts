import { describe, expect, it } from "vitest";
import {
  activeIdeologyReaction,
  ideologyReactionVoteWeight,
  recordIdeologyShift,
} from "./ideologyReaction";

describe("party ideology reaction", () => {
  const prior = { economicPosition: -2, socialPosition: 0 };
  const shifted = { economicPosition: 0, socialPosition: 0 };

  it("detects cumulative changes while ignoring one step or a reversal", () => {
    const minor = { ...prior, economicPosition: -1 };
    const first = recordIdeologyShift(prior, undefined, 100);
    expect(activeIdeologyReaction(first, minor, 100)).toBeUndefined();

    const second = recordIdeologyShift(minor, first, 101);
    expect(activeIdeologyReaction(second, shifted, 101)).toMatchObject({
      baseline: { ...prior, expiresTurn: 149 },
      turnsRemaining: 48,
    });
    expect(activeIdeologyReaction(second, prior, 102)).toBeUndefined();
  });

  it("affects voters who lost alignment and recovers over the reaction window", () => {
    const baseline = recordIdeologyShift(prior, undefined, 100);
    const immediate = activeIdeologyReaction(baseline, shifted, 100);
    const halfway = activeIdeologyReaction(baseline, shifted, 124);
    expect(ideologyReactionVoteWeight(immediate, -3, 0)).toBeCloseTo(0.96);
    expect(ideologyReactionVoteWeight(immediate, 1, 0)).toBe(1);
    expect(ideologyReactionVoteWeight(halfway, -3, 0)).toBeCloseTo(0.98);
    expect(activeIdeologyReaction(baseline, shifted, 148)).toBeUndefined();
  });
});

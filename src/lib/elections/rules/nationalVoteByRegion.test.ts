import { describe, expect, it } from "vitest";
import { spreadNationalVote } from "./nationalVoteByRegion";

const group = (economicLean: number) => ({
  populationPct: 100,
  economicLean,
  socialLean: 0,
  turnout: 60,
});
const regions = [
  { id: "W", name: "West", population: 3_000_000, groups: [group(-2)] },
  { id: "E", name: "East", population: 1_000_000, groups: [group(3)] },
];
const candidates = [
  { id: "left", economicPosition: -3, socialPosition: 0 },
  { id: "right", economicPosition: 3, socialPosition: 0 },
];

describe("national vote by region", () => {
  it("adds up to the exact national count for every candidate", () => {
    const votes = { left: 700_001, right: 512_345 };
    const out = spreadNationalVote({ votes, candidates, regions });
    for (const c of candidates)
      expect(out.reduce((n, r) => n + r.votesByCandidate[c.id], 0)).toBe(
        votes[c.id as keyof typeof votes]
      );
  });
  it("gives each candidate a better share where voters are closer to them", () => {
    const out = spreadNationalVote({
      votes: { left: 500_000, right: 500_000 },
      candidates,
      regions,
    });
    const share = (id: string, c: string) => {
      const v = out.find((r) => r.id === id)!.votesByCandidate;
      return v[c] / (v.left + v.right);
    };
    expect(share("W", "left")).toBeGreaterThan(0.5);
    expect(share("E", "right")).toBeGreaterThan(share("W", "right"));
  });
  it("casts ballots in proportion to each region's voters", () => {
    const out = spreadNationalVote({
      votes: { left: 400_000, right: 400_000 },
      candidates,
      regions,
    });
    const cast = (i: number) => out[i].votesByCandidate.left + out[i].votesByCandidate.right;
    expect(cast(0) / cast(1)).toBeCloseTo(3, 2);
  });
  it("has nothing to show before ballots exist or in a single-region country", () => {
    expect(spreadNationalVote({ votes: {}, candidates, regions })).toEqual([]);
    expect(
      spreadNationalVote({ votes: { left: 1 }, candidates, regions: regions.slice(0, 1) })
    ).toEqual([]);
  });
});

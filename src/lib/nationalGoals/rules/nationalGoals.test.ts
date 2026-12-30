import { describe, expect, it } from "vitest";
import {
  chooseNationalGoals,
  chooseTies,
  goalMet,
  goalProgress,
  readingFor,
  type CountryReading,
  type TieEvidence,
} from "./nationalGoals";

const calm: CountryReading = {
  unemployment: 4,
  inflation: 2,
  debt: 40,
  growth: 3,
  approval: 60,
  rivalGrowth: 1,
  partnerStanding: 0,
  atWar: false,
};
const tie = (countryId: string, over: Partial<TieEvidence> = {}): TieEvidence => ({
  countryId: countryId as never,
  atWar: false,
  sameWarSide: false,
  embargoed: false,
  standing: 0,
  similarity: null,
  sharedOrganizations: 0,
  tradeShare: 0,
  sizeRatio: 1,
  ...over,
});

describe("chooseNationalGoals", () => {
  it("picks the two worst problems at home and the partner abroad", () => {
    const goals = chooseNationalGoals({ ...calm, unemployment: 14, inflation: 12 });
    expect(goals.map((g) => g.kind).sort()).toEqual(["jobs", "partner", "prices"]);
  });

  it("puts ending the war first for a country that is fighting", () => {
    expect(chooseNationalGoals({ ...calm, atWar: true })[0].kind).toBe("peace");
  });

  it("never sets a goal that is already met", () => {
    const readings = [
      calm,
      { ...calm, atWar: true },
      { ...calm, partnerStanding: 100 },
      { ...calm, unemployment: 5.05, inflation: 3.05, debt: 60.04 },
      { ...calm, growth: -4, rivalGrowth: 6, approval: 10 },
    ];
    for (const reading of readings) {
      const goals = chooseNationalGoals(reading);
      expect(new Set(goals.map((g) => g.kind)).size).toBe(goals.length);
      expect(goals.length).toBeGreaterThanOrEqual(2);
      for (const goal of goals) {
        expect(goalMet(goal, readingFor(goal.kind, reading))).toBe(false);
        expect(goalProgress(goal, readingFor(goal.kind, reading))).toBeLessThan(0.2);
      }
    }
  });
});

describe("chooseTies", () => {
  it("names the enemy as rival and the main trading partner as partner", () => {
    const ties = chooseTies([
      tie("RU", { atWar: true }),
      tie("PL", { tradeShare: 0.4 }),
      tie("BR"),
    ]);
    expect(ties.rival).toEqual({ countryId: "RU", reason: "You are at war." });
    expect(ties.partner).toEqual({ countryId: "PL", reason: "It handles 40% of your trade." });
  });

  it("never names one country as both", () => {
    const ties = chooseTies([tie("PL", { tradeShare: 0.4 })]);
    expect(ties.rival?.countryId).toBe("PL");
    expect(ties.partner).toBeNull();
  });
});

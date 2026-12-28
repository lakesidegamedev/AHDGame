import { describe, expect, it } from "vitest";
import { isUsCandidacyFilingOpen } from "./dualCandidacy";

const NOW = new Date("2026-12-28T01:30:00.000Z");

describe("isUsCandidacyFilingOpen", () => {
  it("keeps a general-only race open after its seeded primary boundary until endTurn", () => {
    const election = {
      primaryDurationHours: 0,
      primaryEndTurn: 1,
      primaryEndTime: new Date("2026-12-28T01:30:00.000Z"),
      startTurn: 1,
      endTurn: 13,
    };
    expect(isUsCandidacyFilingOpen(election, 2, NOW)).toBe(true);
    expect(isUsCandidacyFilingOpen(election, 12, NOW)).toBe(true);
    expect(isUsCandidacyFilingOpen(election, 13, NOW)).toBe(false);
  });

  it("treats primaryEndTurn <= startTurn as general-only", () => {
    const election = {
      primaryEndTurn: 4,
      startTurn: 4,
      endTurn: 13,
    };
    expect(isUsCandidacyFilingOpen(election, 5, NOW)).toBe(true);
  });

  it("still closes a race with a primary phase once its primary ends", () => {
    const election = {
      primaryDurationHours: 168,
      primaryEndTurn: 5,
      startTurn: 1,
      endTurn: 13,
    };
    expect(isUsCandidacyFilingOpen(election, 4, NOW)).toBe(true);
    expect(isUsCandidacyFilingOpen(election, 6, NOW)).toBe(false);
  });

  it("falls back to endTime when endTurn is absent", () => {
    const election = {
      primaryDurationHours: 0,
      endTime: new Date("2026-12-29T01:30:00.000Z"),
    };
    expect(isUsCandidacyFilingOpen(election, 2, NOW)).toBe(true);
    expect(isUsCandidacyFilingOpen(election, 2, new Date("2026-12-30T01:30:00.000Z"))).toBe(false);
  });
});

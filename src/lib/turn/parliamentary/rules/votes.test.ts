import { describe, expect, it } from "vitest";
import {
  appointmentVoteHasMajority,
  isVoteClosed,
  noConfidenceMotionCarries,
  noConfidenceThreshold,
} from "./votes";

describe("parliamentary vote deadlines", () => {
  it("uses the turn deadline over the closing date, including turn zero", () => {
    const now = new Date("2026-12-09T12:00:00Z");
    expect(isVoteClosed({ closesOnTurn: 2, closesAt: now }, 1, now)).toBe(false);
    expect(isVoteClosed({ closesOnTurn: 0 }, 0, now)).toBe(true);
  });

  it("closes a legacy vote at its closing date and leaves a vote without a deadline open", () => {
    const now = new Date("2026-12-09T12:00:00Z");
    expect(isVoteClosed({ closesOnTurn: null, closesAt: now }, 0, now)).toBe(true);
    expect(isVoteClosed({ closesOnTurn: null, closesAt: null }, 0, now)).toBe(false);
  });
});

describe("parliamentary vote outcomes", () => {
  it("requires a strict appointment majority but keeps an incumbent on a tie or empty ballot", () => {
    expect(appointmentVoteHasMajority(2, 1)).toBe(true);
    expect(appointmentVoteHasMajority(2, 2)).toBe(false);
    expect(appointmentVoteHasMajority(2, 2, true)).toBe(true);
    expect(appointmentVoteHasMajority(0, 0, true)).toBe(true);
    expect(appointmentVoteHasMajority(1, 2, true)).toBe(false);
  });

  it("uses a positive stored threshold before falling back to whole-chamber capacity", () => {
    expect(noConfidenceThreshold({ majorityThreshold: 60, totalSeats: 100 })).toBe(60);
    expect(noConfidenceThreshold({ majorityThreshold: 0, totalSeats: 100 })).toBe(51);
    expect(noConfidenceThreshold({ majorityThreshold: null, totalSeats: 99 })).toBe(50);
    expect(noConfidenceThreshold({ totalSeats: 0 })).toBeNull();
  });

  it("requires the seat-weighted chamber threshold even if few members vote", () => {
    expect(noConfidenceMotionCarries({ votesFor: 49, votesAgainst: 0, totalSeats: 100 })).toBe(
      false
    );
    expect(noConfidenceMotionCarries({ votesFor: 51, votesAgainst: 0, totalSeats: 100 })).toBe(
      true
    );
    expect(noConfidenceMotionCarries({ votesFor: 49, votesAgainst: 48, totalSeats: 0 })).toBe(true);
    expect(noConfidenceMotionCarries({ votesFor: 49, votesAgainst: 49 })).toBe(false);
  });

  it.each([
    [164, 121, true],
    [19, 0, false],
    [11, 9, true],
    [10, 10, false],
    [9, 11, false],
  ])(
    "settles Canadian no-confidence votes with %i Aye and %i Nay as %s",
    (votesFor, votesAgainst, passed) => {
      const vote = {
        countryId: "CA",
        votesFor,
        votesAgainst,
        totalSeats: 343,
        majorityThreshold: 172,
      };
      expect(noConfidenceMotionCarries(vote)).toBe(passed);
    }
  );
});

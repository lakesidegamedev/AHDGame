import { describe, expect, it } from "vitest";
import { canEnter, canWithdraw, raceEntryBlock } from "./entryRules";

const race = {
  inPrimary: true,
  isEnded: false,
  myCharId: "c1",
  viewerWithdrew: false,
};

describe("entryRules", () => {
  it("offers Enter only in the primary to someone not in it", () => {
    expect(canEnter(race, false)).toBe(true);
    expect(canEnter(race, true)).toBe(false);
    expect(canEnter({ ...race, inPrimary: false }, false)).toBe(false);
    expect(canEnter({ ...race, myCharId: null }, false)).toBe(false);
    expect(canEnter({ ...race, isEnded: true }, false)).toBe(false);
  });

  it("allows Enter in active general-only races outside primary", () => {
    const generalOnlyByDuration = { ...race, inPrimary: false, primaryDurationHours: 0 };
    expect(raceEntryBlock(generalOnlyByDuration, false)).toBeNull();
    expect(canEnter(generalOnlyByDuration, false)).toBe(true);

    const generalOnlyByFlag = { ...race, inPrimary: false, isGeneralOnly: true };
    expect(raceEntryBlock(generalOnlyByFlag, false)).toBeNull();
    expect(canEnter(generalOnlyByFlag, false)).toBe(true);

    expect(raceEntryBlock({ ...generalOnlyByDuration, isEnded: true }, false)).toBe("raceEnded");
    expect(raceEntryBlock({ ...generalOnlyByDuration, viewerWithdrew: true }, false)).toBe(
      "alreadyWithdrew"
    );
    expect(raceEntryBlock({ ...race, inPrimary: false, primaryDurationHours: 24 }, false)).toBe(
      "nominationsUnavailable"
    );
  });

  it("keeps a runoff closed to everyone but its finalists", () => {
    const runoff = {
      inPrimary: false,
      isEnded: false,
      myCharId: "me",
      primaryDurationHours: 0,
      isGeneralOnly: true,
      isRunoff: true,
    };
    expect(raceEntryBlock(runoff, false)).toBe("nominationsUnavailable");
    expect(canWithdraw(runoff, true)).toBe(true);
  });

  it("blocks viewers from a different country", () => {
    expect(raceEntryBlock({ ...race, countryId: "US", myCountryId: "UKR" }, false)).toBe(
      "wrongCountry"
    );
    expect(canEnter({ ...race, countryId: "US", myCountryId: "UKR" }, false)).toBe(false);
    expect(canEnter({ ...race, countryId: "UKR", myCountryId: "ukr" }, false)).toBe(true);
  });

  it("never offers Enter after a withdrawal", () => {
    expect(canEnter({ ...race, viewerWithdrew: true }, false)).toBe(false);
  });

  it("offers Withdraw until the race ends", () => {
    expect(canWithdraw(race, true)).toBe(true);
    expect(canWithdraw({ ...race, inPrimary: false }, true)).toBe(true);
    expect(canWithdraw({ ...race, isEnded: true }, true)).toBe(false);
    expect(canWithdraw(race, false)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { isParliamentaryLowerChamberRace } from "./parliamentaryReferendum";
import { isUSMidtermElection } from "@/lib/countries/us/elections/midtermTiming";

describe("parliamentaryReferendum and US midterm eligibility", () => {
  it("matches lower-chamber parliamentary races only", () => {
    expect(
      isParliamentaryLowerChamberRace({
        countryId: "UK",
        electionType: "commons",
      })
    ).toBe(true);
    expect(
      isParliamentaryLowerChamberRace({
        countryId: "UK",
        electionType: "snap_commons",
      })
    ).toBe(true);
    expect(
      isParliamentaryLowerChamberRace({
        countryId: "DE",
        electionType: "bundestag",
      })
    ).toBe(true);
    expect(
      isParliamentaryLowerChamberRace({
        countryId: "US",
        electionType: "house",
      })
    ).toBe(false);
    expect(
      isParliamentaryLowerChamberRace({
        countryId: "UK",
        electionType: "regionalCouncil",
      })
    ).toBe(false);
  });

  it("identifies US midterm elections and excludes presidential election years", () => {
    // 2019-default: president anchor = 2024; 2040 is presidential, 2042 is midterm.
    expect(
      isUSMidtermElection({
        countryId: "US",
        electionType: "house",
        cycle: 1,
        electionYear: 2042,
      })
    ).toBe(true);
    expect(
      isUSMidtermElection({
        countryId: "US",
        electionType: "house",
        cycle: 10,
        electionYear: 2040,
      })
    ).toBe(false);
    expect(
      isUSMidtermElection({
        countryId: "US",
        electionType: "president",
        cycle: 5,
        electionYear: 2040,
      })
    ).toBe(false);
    expect(
      isUSMidtermElection({
        countryId: "US",
        electionType: "governor",
        cycle: 4,
        electionYear: 2042,
      })
    ).toBe(true);
  });
});

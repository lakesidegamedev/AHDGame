import { describe, expect, it } from "vitest";
import {
  countGoverningPartySeats,
  countLowerChamberSeatsByCountry,
  countSeatsByParty,
  getLargestParty,
  hasLostGoverningMajority,
} from "./seats";

describe("parliamentary seat counts", () => {
  it("counts weighted seats and legacy single seats, skipping holdings without a party", () => {
    expect(
      countSeatsByParty([
        { party: "1", seatsHeld: 4 },
        { party: "1" },
        { party: "2", seatsHeld: null },
        { party: "2", seatsHeld: 0 },
        { party: "", seatsHeld: 6 },
        { seatsHeld: 9 },
      ])
    ).toEqual({ "1": 5, "2": 1 });
  });

  it("matches the exact country and lower chamber pair and keeps countries with no seats", () => {
    const holdings = [
      { countryId: "UK", officeType: "commons", party: "1", seatsHeld: 4 },
      { countryId: "JP", officeType: "shugiin", party: "1" },
      { countryId: "JP", officeType: "commons", party: "1", seatsHeld: 3 },
      { countryId: "US", officeType: "house", party: "2", seatsHeld: 6 },
      { officeType: "commons", party: "2" },
    ];
    const chambers = new Map([
      ["UK", "commons"],
      ["JP", "shugiin"],
      ["CA", "commons"],
    ]);

    expect(countLowerChamberSeatsByCountry(holdings, chambers)).toEqual({
      UK: { "1": 4 },
      JP: { "1": 1 },
      CA: {},
    });
  });

  it("returns the first party in tally order on a tie", () => {
    expect(getLargestParty({ independent: 3, coalition: 3 })).toBe("independent");
    expect(getLargestParty({})).toBeNull();
  });

  it("counts coalition support when present and falls back to the leading party", () => {
    const seats = { "1": 7, "2": 3, "3": 2 };
    expect(countGoverningPartySeats(seats, "1", ["2", "3", "4"])).toBe(5);
    expect(countGoverningPartySeats(seats, "1", [])).toBe(7);
    expect(countGoverningPartySeats(seats, null)).toBe(0);
  });

  it("marks lost majority only below the threshold for a formed, collapsible majority bloc", () => {
    const government = {
      status: "formed",
      formationType: "coalition",
      canCollapse: true,
      totalSeatsSupporting: 49,
      majorityThreshold: 50,
    } as const;

    expect(hasLostGoverningMajority(government)).toBe(true);
    expect(hasLostGoverningMajority({ ...government, totalSeatsSupporting: 50 })).toBe(false);
    expect(hasLostGoverningMajority({ ...government, canCollapse: false })).toBe(false);
    expect(hasLostGoverningMajority({ ...government, status: "pending" })).toBe(false);
    expect(hasLostGoverningMajority({ ...government, formationType: "minority" })).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { getScotusPresetSeed } from ".";

// Fictional identities mirror the existing game rosters. Real membership at
// each January opening date is verified against the Supreme Court's oath list.
const expected = {
  "1999-default": [
    "William H. Renwick",
    "Miriam Gold Sterling",
    "Calvin Thornton",
    "Simon Brewster",
    "Paul Stetson",
    "Susan Ostrander",
    "Anthony Varela",
    "Arthur M. Kessler",
    "Douglas H. Seaver",
  ],
  "2007-default": [
    "Jonathan Rowe",
    "Miriam Gold Sterling",
    "Calvin Thornton",
    "Simon Brewster",
    "Paul Stetson",
    "Salvatore Amato",
    "Anthony Varela",
    "Arthur M. Kessler",
    "Douglas H. Seaver",
  ],
  "2023-default": [
    "Jonathan Rowe",
    "Calvin Thornton",
    "Margaret Ellison Cole",
    "Kendra Brooks Jamison",
    "Salvatore Amato",
    "Sofia Valdemoro",
    "Elise Kaminski",
    "Nathan Gorham",
    "Bradley Keegan",
  ],
} as const;

describe("intermediate US court presets", () => {
  it.each(Object.entries(expected))("seeds the opening bench for %s", (preset, names) => {
    const seed = getScotusPresetSeed(preset)!;
    expect(seed.seats.map((seat) => seat.seatNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(seed.seats.map((seat) => seat.historicalOccupants[0]?.name)).toEqual(names);
    expect(seed.docket.length).toBeGreaterThan(0);
    expect(seed.docket.every((c) => c.decisionYear > Number(preset.slice(0, 4)))).toBe(true);
  });

  it("retains scheduled departures without automatically seating successors", () => {
    const seed = getScotusPresetSeed("1999-default")!;
    expect(seed.seats[0].historicalOccupants[0]).toMatchObject({
      departureYear: 2005,
      departureReason: "death",
    });
    expect(seed.seats[0].historicalOccupants[1].name).toBe("Jonathan Rowe");
  });
});

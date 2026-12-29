import { describe, expect, it } from "vitest";
import {
  closedCountryIds,
  countryFullMessage,
  resolveCountryLimits,
  suggestOpenCountries,
  type CountryLimitInput,
} from "./countryLimit";

/** A world with this many active one-character players per country. */
function world(counts: Record<string, number>, extra: Partial<CountryLimitInput> = {}) {
  const residents = Object.entries(counts).flatMap(([countryId, n]) =>
    Array.from({ length: n }, (_, i) => ({ userId: `${countryId}-${i}`, countryId }))
  );
  return resolveCountryLimits({
    regionMode: "rp",
    countryIds: ["US", "UK", "FR", "JP", "BR"],
    residents,
    activeUserIds: new Set(residents.map((r) => r.userId)),
    closedBefore: [],
    ...extra,
  });
}

describe("country limit", () => {
  it("stays open with 9 active players and applies from 10", () => {
    const nine = world({ US: 9 });
    expect(nine.US).toMatchObject({ open: true, reason: "few-players", sharePercent: 100 });
    const ten = world({ US: 4, UK: 2, FR: 2, JP: 2 });
    expect(ten.US).toMatchObject({ open: false, reason: "full", activePlayers: 4 });
    expect(closedCountryIds(ten)).toEqual(["US"]);
  });

  it("closes at exactly 30% and not at 29%", () => {
    expect(world({ US: 29, UK: 25, FR: 25, JP: 21 }).US.open).toBe(true);
    expect(world({ US: 30, UK: 25, FR: 25, JP: 20 }).US.open).toBe(false);
    expect(world({ US: 3, UK: 2, FR: 2, JP: 2, BR: 1 }).US.open).toBe(false);
  });

  it("keeps a closed country closed until its share is below 27%", () => {
    const share = (us: number, closedBefore: string[]) =>
      world({ US: us, UK: 25, FR: 25, JP: 100 - 50 - us }, { closedBefore }).US.open;
    expect(share(28, ["US"])).toBe(false);
    expect(share(27, ["US"])).toBe(false);
    expect(share(26, ["US"])).toBe(true);
    // The same 28% never closed a country that was open.
    expect(share(28, [])).toBe(true);
  });

  it("ignores inactive players on both sides of the share", () => {
    const residents = [
      ...Array.from({ length: 8 }, (_, i) => ({ userId: `us${i}`, countryId: "US" })),
      ...Array.from({ length: 10 }, (_, i) => ({
        userId: `x${i}`,
        countryId: i < 5 ? "UK" : "FR",
      })),
    ];
    const activeUserIds = new Set(["us0", "us1", ...residents.slice(8).map((r) => r.userId)]);
    const limits = world({}, { residents, activeUserIds });
    expect(limits.US).toMatchObject({ activePlayers: 2, sharePercent: 17, open: true });
    expect(limits.UK.open).toBe(false);
  });

  it("counts people, not characters", () => {
    // Ten people. Two of them also live in the US with a second profile.
    const residents = [
      ...Array.from({ length: 10 }, (_, i) => ({
        userId: `p${i}`,
        countryId: ["UK", "FR", "JP", "BR", "UK"][i % 5],
      })),
      { userId: "p0", countryId: "US" },
      { userId: "p1", countryId: "US" },
      { userId: "p1", countryId: "US" },
    ];
    const limits = world({}, { residents, activeUserIds: new Set(residents.map((r) => r.userId)) });
    expect(limits.US).toMatchObject({ activePlayers: 2, sharePercent: 20, open: true });
  });

  it("never closes a country in a Classic world", () => {
    for (const regionMode of ["full", undefined, null] as const) {
      const limits = world({ US: 50, UK: 5 }, { regionMode, closedBefore: ["US"] });
      expect(limits.US).toMatchObject({ open: true, reason: "no-limit" });
    }
  });

  it("opens every country when all of them would be full", () => {
    const limits = world({ US: 5, UK: 5, FR: 5 }, { countryIds: ["US", "UK", "FR"] });
    expect(Object.values(limits).map((l) => l.reason)).toEqual(Array(3).fill("nowhere-else"));
    expect(closedCountryIds(limits)).toEqual([]);
  });
});

describe("where to go instead", () => {
  it("offers the three open countries with the most open seats", () => {
    const limits = world({ US: 6, UK: 1, FR: 1, JP: 1, BR: 1 });
    expect(suggestOpenCountries(limits, { US: 900, UK: 10, FR: 40, JP: 30, BR: 20 })).toEqual([
      "FR",
      "JP",
      "BR",
    ]);
  });

  it("names the country, the share and the alternatives", () => {
    expect(countryFullMessage("France", 31, ["Japan", "Brazil", "Italy"])).toBe(
      "France is full for now. It holds 31% of active players, and places open again as players leave or go inactive. Countries with room: Japan, Brazil or Italy."
    );
    expect(countryFullMessage("France", 31, [])).not.toContain("Countries with room");
  });
});

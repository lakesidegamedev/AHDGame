import { describe, expect, it } from "vitest";
import { bgRegions2027 } from "@/lib/countries/bg/data/bgRegions2027";
import { BG_2027_SEATS } from "@/lib/countries/bg/data/historicalSeats2027";
import { HU_2027_SEATS } from "@/lib/countries/hu/data/historicalSeats2027";
import { huRegions2027 } from "@/lib/countries/hu/data/huRegions2027";
import { RO_2027_SEATS } from "@/lib/countries/ro/data/historicalSeats2027";
import { roRegions2027 } from "@/lib/countries/ro/data/roRegions2027";
import type { State } from "@/lib/db/types/state";
import { INDEPENDENT_SLUGS, SLUG_TO_NAME } from "@/lib/npp/seedHistorical";
import { partySeedsForPreset } from "@/lib/seeds/partySeedRegistry";
import { canonicalTurnsForCycle } from "@/lib/elections/canonicalCycle";
import { electionToLarpYear } from "@/lib/utils/formatters";
import type { HistoricalSeat } from "./historicalSeat";

const seated = (
  seats: readonly HistoricalSeat[],
  officeType: string,
  key: "state" | "party"
): Record<string, number> => {
  const totals: Record<string, number> = {};
  for (const seat of seats)
    if (seat.officeType === officeType)
      totals[seat[key]] = (totals[seat[key]] ?? 0) + (seat.seatsHeld ?? 1);
  return totals;
};
const regional = (regions: readonly State[], field: "houseDistricts" | "stateSenateSeats") =>
  Object.fromEntries(regions.map((region) => [region._id, region[field]]));

describe("2027 opening parliaments of Hungary, Romania and Bulgaria", () => {
  it("fills every region's seats", () => {
    expect(seated(HU_2027_SEATS, "assemblyDelegate", "state")).toEqual(
      regional(huRegions2027, "houseDistricts")
    );
    expect(seated(RO_2027_SEATS, "deputy", "state")).toEqual(
      regional(roRegions2027, "houseDistricts")
    );
    expect(seated(RO_2027_SEATS, "senator", "state")).toEqual(
      regional(roRegions2027, "stateSenateSeats")
    );
    expect(seated(BG_2027_SEATS, "assemblyDeputy", "state")).toEqual(
      regional(bgRegions2027, "houseDistricts")
    );
  });

  it("matches the national election results", () => {
    expect(seated(HU_2027_SEATS, "assemblyDelegate", "party")).toEqual({
      hu_tisza: 141,
      hu_fidesz: 52,
      hu_mh: 6,
    });
    expect(seated(BG_2027_SEATS, "assemblyDeputy", "party")).toEqual({
      bg_pb: 131,
      bg_gerb: 39,
      bg_ppdb: 37,
      bg_dps: 21,
      bg_v: 12,
    });
    expect(seated(RO_2027_SEATS, "deputy", "party")).toMatchObject({
      ro_psd: 86,
      ro_aur: 63,
      ro_udmr: 22,
      independent: 19,
    });
  });

  it("resolves every party slug to a seeded party", () => {
    for (const [countryId, seats] of [
      ["HU", HU_2027_SEATS],
      ["RO", RO_2027_SEATS],
      ["BG", BG_2027_SEATS],
    ] as const) {
      const names = new Set(partySeedsForPreset(countryId, "2027-default").map((p) => p.name));
      for (const seat of seats)
        if (!INDEPENDENT_SLUGS.has(seat.party)) expect(names).toContain(SLUG_TO_NAME[seat.party]);
    }
  });
});

describe("2027 transition-country election calendar", () => {
  const ctx = { startingYear: 2027, preset: "2027-default" } as const;
  it.each([
    ["PL", "sejm", 2031],
    ["PL", "senat", 2031],
    ["HU", "nationalAssembly", 2030],
    ["RO", "chamberOfDeputies", 2028],
    ["RO", "senat", 2028],
    ["BG", "nationalAssembly", 2030],
  ] as const)("%s %s first votes in %i, then every four years", (countryId, electionType, year) => {
    for (const cycle of [1, 2]) {
      const turns = canonicalTurnsForCycle({ electionType, cycle, countryId, ctx });
      expect(turns?.endTurn).toBe((year - 2027 + 1) * 48 + (cycle - 1) * 192);
      expect(electionToLarpYear(electionType, cycle, undefined, undefined, ctx, countryId)).toBe(
        year + (cycle - 1) * 4
      );
    }
  });

  it("gives France its own Senate clock and Romania a five-year presidency", () => {
    expect(
      canonicalTurnsForCycle({ electionType: "senat", cycle: 1, countryId: "FR", ctx })?.endTurn
    ).toBe(3 * 48);
    expect(
      canonicalTurnsForCycle({ electionType: "president", cycle: 2, countryId: "RO", ctx })?.endTurn
    ).toBe(4 * 48 + 240);
  });
});

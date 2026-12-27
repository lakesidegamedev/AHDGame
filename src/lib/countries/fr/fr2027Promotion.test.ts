import { describe, expect, it } from "vitest";
import { checkSeedContract } from "@/lib/seeds/contract/checkSeedContract";
import { isBackgroundInPreset, tierFor } from "@/lib/world/eraRoster";
import { getCycleAnchors } from "@/lib/elections/cycleAnchorContext";
import { canonicalTurnsForCycle } from "@/lib/elections/canonicalCycle";
import {
  ORDERS_OF_BATTLE_BY_ERA,
  resolveOrderOfBattle,
} from "@/lib/seeds/reference/ordersOfBattle";
import { buildCountryRoster } from "@/lib/admin/seed/seedMilitaryUnits";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { NATIONAL_FIGURES_2027 } from "@/lib/seeds/reference/nationalFigures2027";
import { frRegions2027 } from "./data/frRegions2027";
import { frRegionCensusData2027 } from "./data/frRegionCensusData2027";
import { frParties } from "./data/frParties";
import {
  FR_2027_SEATS,
  FR_DEPUTIES_2027,
  FR_EXECUTIVE_2027,
  FR_SENATORS_2027,
} from "./data/historicalSeats2027";
import { SLUG_TO_NAME } from "@/lib/npp/seedHistorical";

describe("FR 2027 NPP promotion contract", () => {
  it("promotes FR to npp in 2027-default and passes checkSeedContract", () => {
    expect(tierFor("2027-default", "FR")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "FR")).toBe(false);
    expect(checkSeedContract("2027-default")).toEqual([]);
  });

  it("matches 2027 FR region population, EUR GDP, and census sums", () => {
    const popSum = frRegions2027.reduce((sum, r) => sum + r.population, 0);
    const gdpSum = frRegions2027.reduce((sum, r) => sum + (r.gdp ?? 0), 0);
    expect(popSum).toBe(NATIONAL_FIGURES_2027.FR.population);
    expect(gdpSum).toBe(Math.round(NATIONAL_FIGURES_2027.FR.gdp / 1_000_000));

    for (const region of frRegions2027) {
      const census = frRegionCensusData2027[String(region._id)];
      expect(census, String(region._id)).toBeDefined();
      for (const [dim, bucket] of Object.entries(census)) {
        const total = Object.values(bucket as Record<string, number>).reduce((a, b) => a + b, 0);
        expect(total, `${region._id}.${dim}`).toBe(100);
      }
    }
  });

  it("seats FR President, PM, 491 Deputies and 305 Senators matching regions", () => {
    expect(FR_EXECUTIVE_2027.map((s) => s.officeType)).toEqual(["president", "primeMinister"]);
    const deputyTotal = FR_DEPUTIES_2027.reduce((sum, row) => sum + (row.seatsHeld ?? 1), 0);
    const senatorTotal = FR_SENATORS_2027.reduce((sum, row) => sum + (row.seatsHeld ?? 1), 0);
    expect(deputyTotal).toBe(COUNTRY_CONFIGS.FR.legislature.lowerChamber.seats);
    expect(senatorTotal).toBe(COUNTRY_CONFIGS.FR.legislature.upperChamber!.seats);

    const partyNames = new Set(
      frParties.filter((p) => p.validForPresets?.includes("2027-default")).map((p) => p.name)
    );
    for (const seat of FR_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }

    for (const region of frRegions2027) {
      const id = String(region._id);
      const depSeats = FR_DEPUTIES_2027.filter((r) => r.state === id).reduce(
        (sum, r) => sum + (r.seatsHeld ?? 1),
        0
      );
      const senSeats = FR_SENATORS_2027.filter((r) => r.state === id).reduce(
        (sum, r) => sum + (r.seatsHeld ?? 1),
        0
      );
      expect(depSeats, `${id} deputies`).toBe(region.houseDistricts);
      expect(senSeats, `${id} senators`).toBe(region.stateSenateSeats);
    }
  });

  it("activates the FR presidential anchor only in 2027 with a 5-year cycle", () => {
    const ctx2027 = { startingYear: 2027, preset: "2027-default" };
    const a2027 = getCycleAnchors(ctx2027);
    expect(a2027.frPresident).not.toBeNull();
    const c1 = canonicalTurnsForCycle({
      electionType: "president",
      countryId: "FR",
      cycle: 1,
      ctx: ctx2027,
    });
    const c2 = canonicalTurnsForCycle({
      electionType: "president",
      countryId: "FR",
      cycle: 2,
      ctx: ctx2027,
    });
    expect(c1).not.toBeNull();
    expect(c2?.endTurn).toBe(c1!.endTurn + 240);

    for (const [preset, startingYear] of [
      ["1953-default", 1953],
      ["1979-default", 1979],
      ["1991-default", 1991],
    ] as const) {
      const ctx = { startingYear, preset };
      expect(getCycleAnchors(ctx).frPresident, preset).toBeNull();
      expect(
        canonicalTurnsForCycle({ electionType: "president", countryId: "FR", cycle: 1, ctx }),
        preset
      ).toBeNull();
    }
  });

  it("resolves explicit 2027 order of battle for FR with zero dropped unit types", () => {
    const oob2027 = resolveOrderOfBattle("FR", "2027");
    expect(oob2027).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.FR);
    const expectedTotal = oob2027!.reduce((sum, entry) => sum + entry.count, 0);
    const roster = buildCountryRoster("FR", ["FR_IDF"], 1, "2027", 2027);
    expect(roster.length).toBe(expectedTotal);
  });
});

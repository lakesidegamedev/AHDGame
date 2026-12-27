import { describe, expect, it } from "vitest";
import { checkSeedContract } from "@/lib/seeds/contract/checkSeedContract";
import { isBackgroundInPreset, tierFor } from "@/lib/world/eraRoster";
import {
  ORDERS_OF_BATTLE_BY_ERA,
  resolveOrderOfBattle,
} from "@/lib/seeds/reference/ordersOfBattle";
import { buildCountryRoster } from "@/lib/admin/seed/seedMilitaryUnits";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { brRegions2027 } from "./data/brRegions2027";
import { brRegionCensusData2027 } from "./data/brRegionCensusData2027";
import { brMetricPresets2019 } from "./data/brMetricPresets";
import { brMetricPresets2027 } from "./data/brMetricPresets2027";
import { brParties } from "./data/brParties";
import {
  BR_2027_NATIONAL_SEATS,
  BR_CHAMBER_2027,
  BR_EXECUTIVE_2027,
  BR_SENATE_2027,
} from "./data/historicalSeats2027";
import { SLUG_TO_NAME } from "@/lib/npp/seedHistorical";

describe("BR 2027 NPP promotion contract", () => {
  it("promotes BR to npp in 2027-default and passes checkSeedContract", () => {
    expect(tierFor("2027-default", "BR")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "BR")).toBe(false);
    expect(checkSeedContract("2027-default")).toEqual([]);
  });

  it("provides distinct 2027 BR census and metric presets with valid sums", () => {
    expect(brMetricPresets2027).not.toEqual(brMetricPresets2019);
    for (const region of brRegions2027) {
      const id = String(region._id);
      const census = brRegionCensusData2027[id];
      expect(census, id).toBeDefined();
      for (const [dim, bucket] of Object.entries(census)) {
        const total = Object.values(bucket as Record<string, number>).reduce((a, b) => a + b, 0);
        expect(total, `${id}.${dim}`).toBe(100);
      }
      expect(brMetricPresets2027[id], id).toBeDefined();
    }
  });

  it("seats BR President, VP, 513 Chamber deputies and 81 Senators matching regions", () => {
    expect(BR_EXECUTIVE_2027.map((s) => s.officeType)).toEqual(["president", "vicePresident"]);
    const chamberTotal = BR_CHAMBER_2027.reduce((sum, row) => sum + (row.seatsHeld ?? 1), 0);
    const senateTotal = BR_SENATE_2027.reduce((sum, row) => sum + (row.seatsHeld ?? 1), 0);
    expect(chamberTotal).toBe(COUNTRY_CONFIGS.BR.legislature.lowerChamber.seats);
    expect(senateTotal).toBe(COUNTRY_CONFIGS.BR.legislature.upperChamber!.seats);

    const partyNames = new Set(
      brParties.filter((p) => p.validForPresets?.includes("2027-default")).map((p) => p.name)
    );
    for (const seat of BR_2027_NATIONAL_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }

    for (const region of brRegions2027) {
      const id = String(region._id);
      const chSeats = BR_CHAMBER_2027.filter((r) => r.state === id).reduce(
        (sum, r) => sum + (r.seatsHeld ?? 1),
        0
      );
      const senSeats = BR_SENATE_2027.filter((r) => r.state === id).reduce(
        (sum, r) => sum + (r.seatsHeld ?? 1),
        0
      );
      expect(chSeats, `${id} chamber`).toBe(region.houseDistricts);
      expect(senSeats, `${id} senate`).toBe(region.stateSenateSeats);
    }
  });

  it("resolves explicit 2027 order of battle for BR with zero dropped unit types", () => {
    const oob2027 = resolveOrderOfBattle("BR", "2027");
    expect(oob2027).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.BR);
    const expectedTotal = oob2027!.reduce((sum, entry) => sum + entry.count, 0);
    const roster = buildCountryRoster("BR", ["SUDESTE"], 1, "2027", 2027);
    expect(roster.length).toBe(expectedTotal);
  });
});

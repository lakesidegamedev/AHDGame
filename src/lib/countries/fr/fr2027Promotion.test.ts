import { describe, expect, it } from "vitest";
import { checkSeedContract } from "@/lib/seeds/contract/checkSeedContract";
import { isBackgroundInPreset, tierFor } from "@/lib/world/eraRoster";
import { getCountryConfig } from "@/lib/constants/countries";
import { getCycleAnchors } from "@/lib/elections/cycleAnchorContext";
import { canonicalTurnsForCycle } from "@/lib/elections/canonicalCycle";
import {
  ORDERS_OF_BATTLE_BY_ERA,
  ORDERS_OF_BATTLE,
  resolveOrderOfBattle,
} from "@/lib/seeds/reference/ordersOfBattle";
import { buildCountryRoster } from "@/lib/admin/seed/seedMilitaryUnits";
import { getNationalBudgetSeedConfigsForPreset } from "@/lib/seeds/reference/budgets";
import { NATIONAL_FIGURES_2027 } from "@/lib/seeds/reference/nationalFigures2027";
import { canOpenCountryToPlayers } from "@/lib/world/countryReadinessContract";
import { frRegions2027 } from "./data/frRegions2027";
import {
  FR_2027_SEATS,
  FR_DEPUTIES_2027,
  FR_EXECUTIVE_2027,
  FR_SENATORS_2027,
} from "./data/historicalSeats2027";
import { SLUG_TO_NAME } from "@/lib/npp/seedHistorical";
import { partySeedsForPreset } from "@/lib/seeds/partySeedRegistry";

describe("FR 2027 NPP promotion contract", () => {
  it("promotes FR to npp in 2027-default and passes checkSeedContract", () => {
    expect(tierFor("2027-default", "FR")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "FR")).toBe(false);
    expect(checkSeedContract("2027-default")).toEqual([]);
  });

  it("authors the modern 577-seat National Assembly and 348-seat Senate", () => {
    const config = getCountryConfig("FR", "2027-default");
    expect(config.legislature.lowerChamber.seats).toBe(577);
    expect(config.legislature.upperChamber?.seats).toBe(348);
    expect(config.coalitionThreshold).toBe(289);
    expect(config.majorPartyIds).toEqual(["rn", "re", "lfi", "ps", "lr", "eelv", "pcf"]);
    expect(frRegions2027.reduce((s, r) => s + (r.houseDistricts ?? 0), 0)).toBe(577);
    expect(frRegions2027.reduce((s, r) => s + (r.stateSenateSeats ?? 0), 0)).toBe(348);
    expect(frRegions2027.reduce((s, r) => s + r.population, 0)).toBe(
      NATIONAL_FIGURES_2027.FR.population
    );
    expect(frRegions2027.reduce((s, r) => s + r.gdp, 0) * 1_000_000).toBeCloseTo(
      NATIONAL_FIGURES_2027.FR.gdp,
      -6
    );
  });

  it("seats President, PM, 577 deputies and 348 senators matching regions and party seeds", () => {
    expect(FR_EXECUTIVE_2027.map((s) => s.officeType)).toEqual(["president", "primeMinister"]);
    expect(FR_DEPUTIES_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0)).toBe(577);
    expect(FR_SENATORS_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0)).toBe(348);

    const partyNames = new Set(partySeedsForPreset("FR", "2027-default").map((p) => p.name));
    for (const seat of FR_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }
    for (const region of frRegions2027) {
      const id = String(region._id);
      const dep = FR_DEPUTIES_2027.filter((r) => r.state === id).reduce(
        (sum, r) => sum + (r.seatsHeld ?? 1),
        0
      );
      const sen = FR_SENATORS_2027.filter((r) => r.state === id).reduce(
        (sum, r) => sum + (r.seatsHeld ?? 1),
        0
      );
      expect(dep, `${id} deputies`).toBe(region.houseDistricts);
      expect(sen, `${id} senators`).toBe(region.stateSenateSeats);
    }
  });

  it("activates the French election cycles in 2027", () => {
    const ctx2027 = { startingYear: 2027, preset: "2027-default" };
    const anchors = getCycleAnchors(ctx2027);
    expect(anchors.frAssembly).not.toBeNull();
    expect(anchors.frSenat).not.toBeNull();
    for (const electionType of ["assembleeNationale", "senat"]) {
      expect(
        canonicalTurnsForCycle({ electionType, countryId: "FR", cycle: 1, ctx: ctx2027 }),
        electionType
      ).not.toBeNull();
    }
  });

  it("resolves an explicit 2027 order of battle with zero dropped unit types", () => {
    const oob2027 = resolveOrderOfBattle("FR", "2027");
    expect(oob2027).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.["FR"]);
    expect(oob2027).not.toBe(ORDERS_OF_BATTLE.FR);
    const expected = oob2027!.reduce((sum, entry) => sum + entry.count, 0);
    const roster = buildCountryRoster("FR", ["FR_IDF"], 1, "2027", 2027);
    expect(roster.length).toBe(expected);
  });

  it("seeds FR with a 2027 EUR budget and is player-openable once enabled", () => {
    const budget = getNationalBudgetSeedConfigsForPreset("2027-default").find(
      (row) => row.countryId === "FR"
    );
    expect(budget?.currencyCode).toBe("EUR");
    expect(budget?.gdp).toBe(NATIONAL_FIGURES_2027.FR.gdp);
    const report = canOpenCountryToPlayers("FR", "2027-default");
    expect(report.ok).toBe(true);
  });
});

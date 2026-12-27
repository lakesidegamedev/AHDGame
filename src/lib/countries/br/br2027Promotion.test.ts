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
import { brRegions2027 } from "./data/brRegions2027";
import {
  BR_2027_SEATS,
  BR_CHAMBER_2027,
  BR_EXECUTIVE_2027,
  BR_SENATE_2027,
} from "./data/historicalSeats2027";
import { SLUG_TO_NAME } from "@/lib/npp/seedHistorical";
import { partySeedsForPreset } from "@/lib/seeds/partySeedRegistry";

describe("BR 2027 NPP promotion contract", () => {
  it("promotes BR to npp in 2027-default and passes checkSeedContract", () => {
    expect(tierFor("2027-default", "BR")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "BR")).toBe(false);
    expect(checkSeedContract("2027-default")).toEqual([]);
  });

  it("keeps the 513-seat Chamber, 81-seat Senate and 2027 regional anchors", () => {
    const config = getCountryConfig("BR", "2027-default");
    expect(config.legislature.lowerChamber.seats).toBe(513);
    expect(config.legislature.upperChamber?.seats).toBe(81);
    expect(config.coalitionThreshold).toBe(257);
    expect(config.majorPartyIds).toEqual(["pt", "pl", "mdb", "uniao", "psd"]);
    expect(brRegions2027.reduce((s, r) => s + (r.houseDistricts ?? 0), 0)).toBe(513);
    expect(brRegions2027.reduce((s, r) => s + (r.stateSenateSeats ?? 0), 0)).toBe(81);
    expect(brRegions2027.reduce((s, r) => s + r.population, 0)).toBe(
      NATIONAL_FIGURES_2027.BR.population
    );
    expect(brRegions2027.reduce((s, r) => s + r.gdp, 0) * 1_000_000).toBeCloseTo(
      NATIONAL_FIGURES_2027.BR.gdp,
      -6
    );
  });

  it("seats President, VP, 513 deputies and 81 senators matching regions and party seeds", () => {
    expect(BR_EXECUTIVE_2027.map((s) => s.officeType)).toEqual(["president", "vicePresident"]);
    expect(BR_CHAMBER_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0)).toBe(513);
    expect(BR_SENATE_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0)).toBe(81);

    const partyNames = new Set(partySeedsForPreset("BR", "2027-default").map((p) => p.name));
    for (const seat of BR_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }
    for (const region of brRegions2027) {
      const id = String(region._id);
      const deputies = BR_CHAMBER_2027.filter((r) => r.state === id).reduce(
        (sum, r) => sum + (r.seatsHeld ?? 1),
        0
      );
      const senators = BR_SENATE_2027.filter((r) => r.state === id).reduce(
        (sum, r) => sum + (r.seatsHeld ?? 1),
        0
      );
      expect(deputies, `${id} deputies`).toBe(region.houseDistricts);
      expect(senators, `${id} senators`).toBe(region.stateSenateSeats);
    }
  });

  it("activates the Brazilian election cycles in 2027", () => {
    const ctx2027 = { startingYear: 2027, preset: "2027-default" };
    const anchors = getCycleAnchors(ctx2027);
    expect(anchors.brChamber).not.toBeNull();
    expect(anchors.brSenate).not.toBeNull();
    for (const electionType of ["chamber", "senate", "governor", "president"]) {
      expect(
        canonicalTurnsForCycle({ electionType, countryId: "BR", cycle: 1, ctx: ctx2027 }),
        electionType
      ).not.toBeNull();
    }
  });

  it("resolves an explicit 2027 order of battle with zero dropped unit types", () => {
    const oob2027 = resolveOrderOfBattle("BR", "2027");
    expect(oob2027).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.["BR"]);
    expect(oob2027).not.toBe(ORDERS_OF_BATTLE.BR);
    const expected = oob2027!.reduce((sum, entry) => sum + entry.count, 0);
    const roster = buildCountryRoster("BR", ["SUDESTE"], 1, "2027", 2027);
    expect(roster.length).toBe(expected);
  });

  it("seeds BR with a 2027 BRL budget and is player-openable once enabled", () => {
    const budget = getNationalBudgetSeedConfigsForPreset("2027-default").find(
      (row) => row.countryId === "BR"
    );
    expect(budget?.currencyCode).toBe("BRL");
    expect(budget?.gdp).toBe(NATIONAL_FIGURES_2027.BR.gdp);
    const report = canOpenCountryToPlayers("BR", "2027-default");
    expect(report.ok).toBe(true);
  });
});

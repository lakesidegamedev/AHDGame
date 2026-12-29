import { describe, expect, it } from "vitest";
import { TW } from "./index";
import { twParties } from "./data/twParties";
import { twRegions2027 } from "./data/twRegions2027";
import {
  TW_2027_SEATS,
  TW_EXECUTIVE_2027,
  TW_LEGISLATIVE_YUAN_2027,
} from "./data/historicalSeats2027";
import { twRegionCensusData2027 } from "./data/twRegionCensusData2027";
import { TW_NATIONAL_BUDGET_2027 } from "./data/nationalBudget2027";
import {
  TW_PUBLIC_CORPORATION_OID,
  TW_PUBLIC_CEO_OID,
  TW_PUBLIC_USER_OID,
  TW_PUBLIC_SEQUENTIAL_ID,
} from "./data/twCorporations";
import { SHIPPING_PRESETS, isBackgroundInPreset, tierFor } from "@/lib/world/eraRoster";
import { getWorldEntityOrThrow } from "@/lib/world/worldEntityManifest";
import { getCountryConfig } from "@/lib/constants/countries";
import { nppOpeningSlotProfile2027 } from "@/lib/admin/seed/rules/nppOpeningProfile";
import {
  ORDERS_OF_BATTLE_BY_ERA,
  resolveOrderOfBattle,
} from "@/lib/seeds/reference/ordersOfBattle";
import { buildCountryRoster } from "@/lib/admin/seed/seedMilitaryUnits";
import { SLUG_TO_NAME } from "@/lib/npp/seedHistorical";
import { COUNTRY_TO_ISO_NUMERIC, ISO_NUMERIC_TO_COUNTRY } from "@/lib/constants/countryIso";
import { INITIAL_RATES_2027 } from "@/lib/constants/currencies";

describe("Taiwan (TW) 2027-default full-sim NPP country", () => {
  it("satisfies the CountryFolder contract for every shipping preset", () => {
    expect(TW.id).toBe("TW");
    expect(TW.identity.displayName).toBe("Taiwan");
    expect(TW.economy.currencyCode).toBe("TWD");
    expect(INITIAL_RATES_2027.TW).toBe(32.0);
    expect(COUNTRY_TO_ISO_NUMERIC.TW).toBe("158");
    expect(ISO_NUMERIC_TO_COUNTRY["158"]).toBe("TW");
    for (const preset of SHIPPING_PRESETS) {
      expect(TW.eras[preset]?.preset).toBe(preset);
    }
  });

  it("is npp in 2027-default, player in 1979-default and absent in other pre-2027 eras", () => {
    expect(tierFor("2027-default", "TW")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "TW")).toBe(false);
    expect(tierFor("1979-default", "TW")).toBe("player");
    for (const preset of SHIPPING_PRESETS) {
      if (preset === "2027-default" || preset === "1979-default") continue;
      expect(tierFor(preset, "TW"), preset).toBe("absent");
    }
    const entity = getWorldEntityOrThrow("2027-default", "TW");
    expect(entity.simulationTier).toBe("full-autonomous");
    expect(entity.countryId).toBe("TW");
  });

  it("matches Legislative Yuan (113), population (23.3M), and party mappings", () => {
    const cfg = getCountryConfig("TW", "2027-default");
    expect(cfg.governmentType).toBe("presidential");
    expect(cfg.legislature.bicameral).toBe(false);
    expect(cfg.legislature.lowerChamber.seats).toBe(113);
    expect(TW_EXECUTIVE_2027.length).toBe(2);

    const lyTotal = TW_LEGISLATIVE_YUAN_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
    expect(lyTotal).toBe(113);

    const pop = twRegions2027.reduce((s, r) => s + (r.population ?? 0), 0);
    expect(pop).toBe(23_300_000);
    expect(TW_NATIONAL_BUDGET_2027.population).toBe(pop);
    expect(TW_NATIONAL_BUDGET_2027.gdp).toBe(26_800_000_000_000);

    const partyNames = new Set(twParties.map((p) => p.name));
    for (const seat of TW_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }

    for (const region of twRegions2027) {
      const id = String(region._id);
      const mpSum = TW_LEGISLATIVE_YUAN_2027.filter((r) => r.state === id).reduce(
        (s, r) => s + (r.seatsHeld ?? 1),
        0
      );
      expect(mpSum, `${id} LY`).toBe(region.houseDistricts);

      const census = twRegionCensusData2027[id];
      expect(census, id).toBeDefined();
      for (const [dim, bucket] of Object.entries(census)) {
        const sum = Object.values(bucket as Record<string, number>).reduce((a, b) => a + b, 0);
        expect(sum, `TW.${id}.${dim}`).toBe(100);
      }
    }
  });

  it("keeps compact opening corp footprints (8 plants), explicit 2027 OOB, and unique sovereign OIDs", () => {
    const slots = [0, 1, 2].map((i) => nppOpeningSlotProfile2027("TW", i));
    const totalPlants = slots.reduce((s, p) => s + p.sectorCount * p.plantsPerSector, 0);
    expect(totalPlants).toBe(8);

    const oob = resolveOrderOfBattle("TW", "2027");
    expect(oob).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.TW);
    const expectedTotal = oob!.reduce((sum, entry) => sum + entry.count, 0);
    const roster = buildCountryRoster("TW", ["TW_NOR"], 1, "2027", 2027);
    expect(roster.length).toBe(expectedTotal);

    const oids = [TW_PUBLIC_CORPORATION_OID, TW_PUBLIC_CEO_OID, TW_PUBLIC_USER_OID];
    expect(new Set(oids).size).toBe(3);
    expect(TW_PUBLIC_SEQUENTIAL_ID).toBe(900_036);
  });

  it("ships rich 2027 laws, reconciled budgets, full presets, sector specializations, and named units", async () => {
    const { existsSync } = await import("node:fs");
    const path = await import("node:path");
    const { PARTY_LOGOS } = await import("@/lib/constants");
    const { legislationTypes } = await import("@/lib/seeds/reference/legislationTypes");
    const { generateDefaultEnactedLaws } = await import("@/lib/seeds/reference/budgets");
    const { twMetricPresets2027 } = await import("./data/twMetricPresets2027");
    const { twStateMetrics2027 } = await import("./data/twStateMetrics2027");
    const { realBankNamesFor, realCompanyLogoUrl, realCompanyNamesFor } =
      await import("@/lib/corporations/names/realNames");
    const { OPERATING_SECTOR_TYPES } = await import("@/lib/constants/corporations");

    const parties2027 = twParties.filter((p) => p.validForPresets?.includes("2027-default"));
    expect(parties2027.length).toBe(7);
    for (const p of parties2027) {
      const url = PARTY_LOGOS[`TW:${p.abbreviation}`];
      expect(url, p.abbreviation).toBeDefined();
      expect(existsSync(path.join("public", url)), url).toBe(true);
    }

    const twLaws = legislationTypes.filter((lt) => lt.countryScope === "tw");
    expect(twLaws.length).toBe(19);
    for (const id of Object.values(TW_NATIONAL_BUDGET_2027.taxPolicyIds)) {
      expect(
        twLaws.some((lt) => lt._id === id),
        id
      ).toBe(true);
    }

    const enacted = generateDefaultEnactedLaws("2027-default").filter((l) => l.countryId === "TW");
    expect(enacted.length).toBe(19);
    const grantsTotal = enacted
      .filter((l) => l.isGrant)
      .reduce((s, l) => s + (l.gdpPerCapitaMultiplier ?? 0) * TW_NATIONAL_BUDGET_2027.gdp, 0);
    expect(Math.round(grantsTotal)).toBe(TW_NATIONAL_BUDGET_2027.baselineStateGrants);
    for (const [cat, target] of Object.entries(
      TW_NATIONAL_BUDGET_2027.baselineSpendingByCategory
    )) {
      const catTotal = enacted
        .filter((l) => !l.isGrant && l.rate === undefined && l.budgetCategory === cat)
        .reduce((s, l) => s + (l.gdpPerCapitaMultiplier ?? 0) * TW_NATIONAL_BUDGET_2027.gdp, 0);
      expect(Math.round(catTotal), cat).toBe(target);
    }

    for (const r of twRegions2027) {
      expect(r.sectorSpecializations?.primary).toBeDefined();
      expect(r.sectorSpecializations?.secondary).toBeDefined();
      expect(Object.keys(twMetricPresets2027[String(r._id)] ?? {}).length).toBeGreaterThanOrEqual(
        60
      );
    }
    const crimeRates = new Set(twStateMetrics2027.map((m) => m.publicSafety.crimeRate.value));
    expect(crimeRates.size).toBe(twRegions2027.length);

    const roster = buildCountryRoster("TW", ["TW_NOR"], 1, "2027", 2027);
    expect(new Set(roster.map((u) => u.name)).size).toBe(roster.length);
    for (const u of roster) {
      expect(u.name.includes("(") && u.name.includes(")"), u.name).toBe(true);
    }

    const corpNames = [
      ...OPERATING_SECTOR_TYPES.flatMap((lane) => realCompanyNamesFor("TW", lane)),
      ...realBankNamesFor("TW"),
    ];
    expect(corpNames.length).toBeGreaterThanOrEqual(80);
    for (const name of corpNames) {
      const logo = realCompanyLogoUrl(name);
      expect(logo, name).toBeDefined();
      expect(existsSync(path.join("public", logo!)), logo).toBe(true);
    }
  });
});

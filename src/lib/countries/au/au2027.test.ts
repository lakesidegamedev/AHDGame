import { describe, expect, it } from "vitest";
import { AU } from "./index";
import { auParties } from "./data/auParties";
import { auRegions2027 } from "./data/auRegions2027";
import {
  AU_2027_SEATS,
  AU_EXECUTIVE_2027,
  AU_HOUSE_2027,
  AU_SENATE_2027,
} from "./data/historicalSeats2027";
import { auRegionCensusData2027 } from "./data/auRegionCensusData2027";
import { AU_NATIONAL_BUDGET_2027 } from "./data/nationalBudget2027";
import {
  AU_PUBLIC_CORPORATION_OID,
  AU_PUBLIC_CEO_OID,
  AU_PUBLIC_USER_OID,
  AU_PUBLIC_SEQUENTIAL_ID,
} from "./data/auCorporations";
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

describe("Australia (AU) 2027-default full-sim NPP country", () => {
  it("satisfies the CountryFolder contract for every shipping preset", () => {
    expect(AU.id).toBe("AU");
    expect(AU.identity.displayName).toBe("Australia");
    expect(AU.identity.parliamentarySurface?.executiveTitle).toBe("Prime Minister");
    expect(AU.economy.currencyCode).toBe("AUD");
    expect(INITIAL_RATES_2027.AU).toBe(1.52);
    expect(COUNTRY_TO_ISO_NUMERIC.AU).toBe("036");
    expect(ISO_NUMERIC_TO_COUNTRY["036"]).toBe("AU");
    for (const preset of SHIPPING_PRESETS) {
      expect(AU.eras[preset]?.preset).toBe(preset);
    }
  });

  it("is npp in 2027-default, player in 1979-default and absent in other pre-2027 eras", () => {
    expect(tierFor("2027-default", "AU")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "AU")).toBe(false);
    expect(tierFor("1979-default", "AU")).toBe("player");
    for (const preset of SHIPPING_PRESETS) {
      if (preset === "2027-default" || preset === "1979-default") continue;
      expect(tierFor(preset, "AU"), preset).toBe("absent");
    }
    const entity = getWorldEntityOrThrow("2027-default", "AU");
    expect(entity.simulationTier).toBe("full-autonomous");
    expect(entity.countryId).toBe("AU");
  });

  it("matches House (151), Senate (76), population (27.5M), and party mappings", () => {
    const cfg = getCountryConfig("AU", "2027-default");
    expect(cfg.legislature.lowerChamber.seats).toBe(151);
    expect(cfg.legislature.upperChamber?.seats).toBe(76);
    expect(AU_EXECUTIVE_2027.length).toBe(2);

    const houseTotal = AU_HOUSE_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
    const senateTotal = AU_SENATE_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
    expect(houseTotal).toBe(151);
    expect(senateTotal).toBe(76);

    const pop = auRegions2027.reduce((s, r) => s + (r.population ?? 0), 0);
    expect(pop).toBe(27_500_000);
    expect(AU_NATIONAL_BUDGET_2027.population).toBe(pop);
    expect(AU_NATIONAL_BUDGET_2027.gdp).toBe(2_850_000_000_000);

    const partyNames = new Set(auParties.map((p) => p.name));
    for (const seat of AU_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }

    for (const region of auRegions2027) {
      const id = String(region._id);
      const house = AU_HOUSE_2027.filter((r) => r.state === id).reduce(
        (s, r) => s + (r.seatsHeld ?? 1),
        0
      );
      const senate = AU_SENATE_2027.filter((r) => r.state === id).reduce(
        (s, r) => s + (r.seatsHeld ?? 1),
        0
      );
      expect(house, `${id} House`).toBe(region.houseDistricts);
      expect(senate, `${id} Senate`).toBe(region.stateSenateSeats);

      const census = auRegionCensusData2027[id];
      expect(census, id).toBeDefined();
      for (const [dim, bucket] of Object.entries(census)) {
        const sum = Object.values(bucket as Record<string, number>).reduce((a, b) => a + b, 0);
        expect(sum, `AU.${id}.${dim}`).toBe(100);
      }
    }
  });

  it("keeps compact opening corp footprints, explicit 2027 OOB, and unique sovereign OIDs", () => {
    const slots = [0, 1, 2].map((i) => nppOpeningSlotProfile2027("AU", i));
    const totalPlants = slots.reduce((s, p) => s + p.sectorCount * p.plantsPerSector, 0);
    expect(totalPlants).toBeGreaterThanOrEqual(8);
    expect(totalPlants).toBeLessThanOrEqual(10);

    const oob = resolveOrderOfBattle("AU", "2027");
    expect(oob).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.AU);
    const expectedTotal = oob!.reduce((sum, entry) => sum + entry.count, 0);
    const roster = buildCountryRoster("AU", ["AU_ACT"], 1, "2027", 2027);
    expect(roster.length).toBe(expectedTotal);

    const oids = [AU_PUBLIC_CORPORATION_OID, AU_PUBLIC_CEO_OID, AU_PUBLIC_USER_OID];
    expect(new Set(oids).size).toBe(3);
    expect(AU_PUBLIC_SEQUENTIAL_ID).toBe(900_034);
  });

  it("ships rich 2027 laws, reconciled budgets, full presets, sector specializations, and named units", async () => {
    const { existsSync } = await import("node:fs");
    const path = await import("node:path");
    const { PARTY_LOGOS } = await import("@/lib/constants");
    const { legislationTypes } = await import("@/lib/seeds/reference/legislationTypes");
    const { generateDefaultEnactedLaws, getNationalBudgetSeedConfigsForPreset } =
      await import("@/lib/seeds/reference/budgets");
    const { auMetricPresets2027 } = await import("./data/auMetricPresets2027");
    const { auStateMetrics2027 } = await import("./data/auStateMetrics2027");
    const { realBankNamesFor, realCompanyLogoUrl, realCompanyNamesFor } =
      await import("@/lib/corporations/names/realNames");
    const { OPERATING_SECTOR_TYPES } = await import("@/lib/constants/corporations");

    const parties2027 = auParties.filter((p) => p.validForPresets?.includes("2027-default"));
    expect(parties2027.length).toBe(8);
    for (const p of parties2027) {
      const url = PARTY_LOGOS[`AU:${p.abbreviation}`];
      expect(url, p.abbreviation).toBeDefined();
      expect(existsSync(path.join("public", url)), url).toBe(true);
    }

    const auLaws = legislationTypes.filter((lt) => lt.countryScope === "au");
    expect(auLaws.length).toBe(19);
    for (const id of Object.values(AU_NATIONAL_BUDGET_2027.taxPolicyIds)) {
      expect(
        auLaws.some((lt) => lt._id === id),
        id
      ).toBe(true);
    }

    const enacted = generateDefaultEnactedLaws("2027-default").filter((l) => l.countryId === "AU");
    expect(enacted.length).toBe(19);
    // Laws price the opening book, which is fitted to receipts.
    const opening = getNationalBudgetSeedConfigsForPreset("2027-default").find(
      (b) => b.countryId === "AU"
    )!;
    const grantsTotal = enacted
      .filter((l) => l.isGrant)
      .reduce((s, l) => s + (l.gdpPerCapitaMultiplier ?? 0) * opening.gdp, 0);
    expect(Math.round(grantsTotal)).toBe(opening.baselineStateGrants);
    for (const [cat, target] of Object.entries(opening.baselineSpendingByCategory)) {
      const catTotal = enacted
        .filter((l) => !l.isGrant && l.rate === undefined && l.budgetCategory === cat)
        .reduce((s, l) => s + (l.gdpPerCapitaMultiplier ?? 0) * opening.gdp, 0);
      expect(Math.round(catTotal), cat).toBe(target);
    }

    for (const r of auRegions2027) {
      expect(r.sectorSpecializations?.primary).toBeDefined();
      expect(r.sectorSpecializations?.secondary).toBeDefined();
      expect(Object.keys(auMetricPresets2027[String(r._id)] ?? {}).length).toBeGreaterThanOrEqual(
        60
      );
    }
    const crimeRates = new Set(auStateMetrics2027.map((m) => m.publicSafety.crimeRate.value));
    expect(crimeRates.size).toBe(auRegions2027.length);

    const roster = buildCountryRoster("AU", ["AU_ACT"], 1, "2027", 2027);
    expect(new Set(roster.map((u) => u.name)).size).toBe(roster.length);
    for (const u of roster) {
      expect(u.name.includes("(") && u.name.includes(")"), u.name).toBe(true);
    }

    const corpNames = [
      ...OPERATING_SECTOR_TYPES.flatMap((lane) => realCompanyNamesFor("AU", lane)),
      ...realBankNamesFor("AU"),
    ];
    expect(corpNames.length).toBeGreaterThanOrEqual(80);
    for (const name of corpNames) {
      const logo = realCompanyLogoUrl(name);
      expect(logo, name).toBeDefined();
      expect(existsSync(path.join("public", logo!)), logo).toBe(true);
    }
  });
});

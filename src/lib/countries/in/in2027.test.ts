import { describe, expect, it } from "vitest";
import { IN } from "./index";
import { inParties } from "./data/inParties";
import { inRegions2027 } from "./data/inRegions2027";
import {
  IN_2027_SEATS,
  IN_EXECUTIVE_2027,
  IN_LOK_SABHA_2027,
  IN_RAJYA_SABHA_2027,
} from "./data/historicalSeats2027";
import { inRegionCensusData2027 } from "./data/inRegionCensusData2027";
import { IN_NATIONAL_BUDGET_2027 } from "./data/nationalBudget2027";
import {
  IN_PUBLIC_CORPORATION_OID,
  IN_PUBLIC_CEO_OID,
  IN_PUBLIC_USER_OID,
  IN_PUBLIC_SEQUENTIAL_ID,
} from "./data/inCorporations";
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

describe("India (IN) 2027-default full-sim NPP country", () => {
  it("satisfies the CountryFolder contract for every shipping preset", () => {
    expect(IN.id).toBe("IN");
    expect(IN.identity.displayName).toBe("India");
    expect(IN.identity.parliamentarySurface?.executiveTitle).toBe("Prime Minister");
    expect(IN.economy.currencyCode).toBe("INR");
    expect(INITIAL_RATES_2027.IN).toBe(83.5);
    expect(COUNTRY_TO_ISO_NUMERIC.IN).toBe("356");
    expect(ISO_NUMERIC_TO_COUNTRY["356"]).toBe("IN");
    for (const preset of SHIPPING_PRESETS) {
      expect(IN.eras[preset]?.preset).toBe(preset);
    }
  });

  it("is npp in 2027-default, player in 1979-default and absent in other pre-2027 eras", () => {
    expect(tierFor("2027-default", "IN")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "IN")).toBe(false);
    expect(tierFor("1979-default", "IN")).toBe("player");
    for (const preset of SHIPPING_PRESETS) {
      if (preset === "2027-default" || preset === "1979-default") continue;
      expect(tierFor(preset, "IN"), preset).toBe("absent");
    }
    const entity = getWorldEntityOrThrow("2027-default", "IN");
    expect(entity.simulationTier).toBe("full-autonomous");
    expect(entity.countryId).toBe("IN");
  });

  it("matches Lok Sabha (543), Rajya Sabha (245), population (1.45B), and party mappings", () => {
    const cfg = getCountryConfig("IN", "2027-default");
    expect(cfg.legislature.lowerChamber.seats).toBe(543);
    expect(cfg.legislature.upperChamber?.seats).toBe(245);
    expect(IN_EXECUTIVE_2027.length).toBe(2);

    const lsTotal = IN_LOK_SABHA_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
    const rsTotal = IN_RAJYA_SABHA_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
    expect(lsTotal).toBe(543);
    expect(rsTotal).toBe(245);

    const pop = inRegions2027.reduce((s, r) => s + (r.population ?? 0), 0);
    expect(pop).toBe(1_450_000_000);
    expect(IN_NATIONAL_BUDGET_2027.population).toBe(pop);
    expect(IN_NATIONAL_BUDGET_2027.gdp).toBe(375_000_000_000_000);

    const partyNames = new Set(inParties.map((p) => p.name));
    for (const seat of IN_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }

    for (const region of inRegions2027) {
      const id = String(region._id);
      const ls = IN_LOK_SABHA_2027.filter((r) => r.state === id).reduce(
        (s, r) => s + (r.seatsHeld ?? 1),
        0
      );
      const rs = IN_RAJYA_SABHA_2027.filter((r) => r.state === id).reduce(
        (s, r) => s + (r.seatsHeld ?? 1),
        0
      );
      expect(ls, `${id} LS`).toBe(region.houseDistricts);
      expect(rs, `${id} RS`).toBe(region.stateSenateSeats);

      const census = inRegionCensusData2027[id];
      expect(census, id).toBeDefined();
      for (const [dim, bucket] of Object.entries(census)) {
        const sum = Object.values(bucket as Record<string, number>).reduce((a, b) => a + b, 0);
        expect(sum, `IN.${id}.${dim}`).toBe(100);
      }
    }
  });

  it("keeps compact opening corp footprints, explicit 2027 OOB, and unique sovereign OIDs", () => {
    const slots = [0, 1, 2].map((i) => nppOpeningSlotProfile2027("IN", i));
    const totalPlants = slots.reduce((s, p) => s + p.sectorCount * p.plantsPerSector, 0);
    expect(totalPlants).toBeGreaterThanOrEqual(8);
    expect(totalPlants).toBeLessThanOrEqual(10);

    const oob = resolveOrderOfBattle("IN", "2027");
    expect(oob).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.IN);
    const expectedTotal = oob!.reduce((sum, entry) => sum + entry.count, 0);
    const roster = buildCountryRoster("IN", ["IN_NOR"], 1, "2027", 2027);
    expect(roster.length).toBe(expectedTotal);

    const oids = [IN_PUBLIC_CORPORATION_OID, IN_PUBLIC_CEO_OID, IN_PUBLIC_USER_OID];
    expect(new Set(oids).size).toBe(3);
    expect(IN_PUBLIC_SEQUENTIAL_ID).toBe(900_033);
  });

  it("ships rich 2027 laws, reconciled budgets, full presets, sector specializations, and named units", async () => {
    const { existsSync } = await import("node:fs");
    const path = await import("node:path");
    const { PARTY_LOGOS } = await import("@/lib/constants");
    const { legislationTypes } = await import("@/lib/seeds/reference/legislationTypes");
    const { generateDefaultEnactedLaws, getNationalBudgetSeedConfigsForPreset } =
      await import("@/lib/seeds/reference/budgets");
    const { inMetricPresets2027 } = await import("./data/inMetricPresets2027");
    const { inStateMetrics2027 } = await import("./data/inStateMetrics2027");
    const { realBankNamesFor, realCompanyLogoUrl, realCompanyNamesFor } =
      await import("@/lib/corporations/names/realNames");
    const { OPERATING_SECTOR_TYPES } = await import("@/lib/constants/corporations");

    const parties2027 = inParties.filter((p) => p.validForPresets?.includes("2027-default"));
    expect(parties2027.length).toBe(10);
    for (const p of parties2027) {
      const url = PARTY_LOGOS[`IN:${p.abbreviation}`];
      expect(url, p.abbreviation).toBeDefined();
      expect(existsSync(path.join("public", url)), url).toBe(true);
    }

    const inLaws = legislationTypes.filter((lt) => lt.countryScope === "in");
    expect(inLaws.length).toBe(19);
    for (const id of Object.values(IN_NATIONAL_BUDGET_2027.taxPolicyIds)) {
      expect(
        inLaws.some((lt) => lt._id === id),
        id
      ).toBe(true);
    }

    const enacted = generateDefaultEnactedLaws("2027-default").filter((l) => l.countryId === "IN");
    expect(enacted.length).toBe(19);
    // Laws price the opening book, which is fitted to receipts.
    const opening = getNationalBudgetSeedConfigsForPreset("2027-default").find(
      (b) => b.countryId === "IN"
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

    for (const r of inRegions2027) {
      expect(r.sectorSpecializations?.primary).toBeDefined();
      expect(r.sectorSpecializations?.secondary).toBeDefined();
      expect(Object.keys(inMetricPresets2027[String(r._id)] ?? {}).length).toBeGreaterThanOrEqual(
        60
      );
    }
    const crimeRates = new Set(inStateMetrics2027.map((m) => m.publicSafety.crimeRate.value));
    expect(crimeRates.size).toBe(inRegions2027.length);

    const roster = buildCountryRoster("IN", ["IN_NOR"], 1, "2027", 2027);
    expect(new Set(roster.map((u) => u.name)).size).toBe(roster.length);
    for (const u of roster) {
      expect(u.name.includes("(") && u.name.includes(")"), u.name).toBe(true);
    }

    const corpNames = [
      ...OPERATING_SECTOR_TYPES.flatMap((lane) => realCompanyNamesFor("IN", lane)),
      ...realBankNamesFor("IN"),
    ];
    expect(corpNames.length).toBeGreaterThanOrEqual(80);
    for (const name of corpNames) {
      const logo = realCompanyLogoUrl(name);
      expect(logo, name).toBeDefined();
      expect(existsSync(path.join("public", logo!)), logo).toBe(true);
    }
  });
});

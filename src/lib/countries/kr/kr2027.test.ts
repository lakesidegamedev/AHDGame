import { describe, expect, it } from "vitest";
import { KR } from "./index";
import { krParties } from "./data/krParties";
import { krRegions2027 } from "./data/krRegions2027";
import {
  KR_2027_SEATS,
  KR_EXECUTIVE_2027,
  KR_NATIONAL_ASSEMBLY_2027,
} from "./data/historicalSeats2027";
import { krRegionCensusData2027 } from "./data/krRegionCensusData2027";
import { KR_NATIONAL_BUDGET_2027 } from "./data/nationalBudget2027";
import {
  KR_PUBLIC_CORPORATION_OID,
  KR_PUBLIC_CEO_OID,
  KR_PUBLIC_USER_OID,
  KR_PUBLIC_SEQUENTIAL_ID,
} from "./data/krCorporations";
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

describe("South Korea (KR) 2027-default full-sim NPP country", () => {
  it("satisfies the CountryFolder contract for every shipping preset", () => {
    expect(KR.id).toBe("KR");
    expect(KR.identity.displayName).toBe("South Korea");
    expect(KR.economy.currencyCode).toBe("KRW");
    expect(INITIAL_RATES_2027.KR).toBe(1380);
    expect(COUNTRY_TO_ISO_NUMERIC.KR).toBe("410");
    expect(ISO_NUMERIC_TO_COUNTRY["410"]).toBe("KR");
    for (const preset of SHIPPING_PRESETS) {
      expect(KR.eras[preset]?.preset).toBe(preset);
    }
  });

  it("is npp in 2027-default, player in 1979-default and absent in other pre-2027 eras", () => {
    expect(tierFor("2027-default", "KR")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "KR")).toBe(false);
    expect(tierFor("1979-default", "KR")).toBe("player");
    for (const preset of SHIPPING_PRESETS) {
      if (preset === "2027-default" || preset === "1979-default") continue;
      expect(tierFor(preset, "KR"), preset).toBe("absent");
    }
    const entity = getWorldEntityOrThrow("2027-default", "KR");
    expect(entity.simulationTier).toBe("full-autonomous");
    expect(entity.countryId).toBe("KR");
  });

  it("matches National Assembly (300), population (51.5M), and party mappings", () => {
    const cfg = getCountryConfig("KR", "2027-default");
    expect(cfg.governmentType).toBe("presidential");
    expect(cfg.legislature.bicameral).toBe(false);
    expect(cfg.legislature.lowerChamber.seats).toBe(300);
    expect(KR_EXECUTIVE_2027.length).toBe(2);

    const assemblyTotal = KR_NATIONAL_ASSEMBLY_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
    expect(assemblyTotal).toBe(300);

    const pop = krRegions2027.reduce((s, r) => s + (r.population ?? 0), 0);
    expect(pop).toBe(51_500_000);
    expect(KR_NATIONAL_BUDGET_2027.population).toBe(pop);
    expect(KR_NATIONAL_BUDGET_2027.gdp).toBe(2_620_000_000_000_000);

    const partyNames = new Set(krParties.map((p) => p.name));
    for (const seat of KR_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }

    for (const region of krRegions2027) {
      const id = String(region._id);
      const mpSum = KR_NATIONAL_ASSEMBLY_2027.filter((r) => r.state === id).reduce(
        (s, r) => s + (r.seatsHeld ?? 1),
        0
      );
      expect(mpSum, `${id} NA`).toBe(region.houseDistricts);

      const census = krRegionCensusData2027[id];
      expect(census, id).toBeDefined();
      for (const [dim, bucket] of Object.entries(census)) {
        const sum = Object.values(bucket as Record<string, number>).reduce((a, b) => a + b, 0);
        expect(sum, `KR.${id}.${dim}`).toBe(100);
      }
    }
  });

  it("keeps compact opening corp footprints (8 plants), explicit 2027 OOB, and unique sovereign OIDs", () => {
    const slots = [0, 1, 2].map((i) => nppOpeningSlotProfile2027("KR", i));
    const totalPlants = slots.reduce((s, p) => s + p.sectorCount * p.plantsPerSector, 0);
    expect(totalPlants).toBe(8);

    const oob = resolveOrderOfBattle("KR", "2027");
    expect(oob).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.KR);
    const expectedTotal = oob!.reduce((sum, entry) => sum + entry.count, 0);
    const roster = buildCountryRoster("KR", ["KR_SEO"], 1, "2027", 2027);
    expect(roster.length).toBe(expectedTotal);

    const oids = [KR_PUBLIC_CORPORATION_OID, KR_PUBLIC_CEO_OID, KR_PUBLIC_USER_OID];
    expect(new Set(oids).size).toBe(3);
    expect(KR_PUBLIC_SEQUENTIAL_ID).toBe(900_035);
  });

  it("ships rich 2027 laws, reconciled budgets, full presets, sector specializations, and named units", async () => {
    const { existsSync } = await import("node:fs");
    const path = await import("node:path");
    const { PARTY_LOGOS } = await import("@/lib/constants");
    const { legislationTypes } = await import("@/lib/seeds/reference/legislationTypes");
    const { generateDefaultEnactedLaws, getNationalBudgetSeedConfigsForPreset } =
      await import("@/lib/seeds/reference/budgets");
    const { krMetricPresets2027 } = await import("./data/krMetricPresets2027");
    const { krStateMetrics2027 } = await import("./data/krStateMetrics2027");
    const { realBankNamesFor, realCompanyLogoUrl, realCompanyNamesFor } =
      await import("@/lib/corporations/names/realNames");
    const { OPERATING_SECTOR_TYPES } = await import("@/lib/constants/corporations");

    const parties2027 = krParties.filter((p) => p.validForPresets?.includes("2027-default"));
    expect(parties2027.length).toBe(8);
    for (const p of parties2027) {
      const url = PARTY_LOGOS[`KR:${p.abbreviation}`];
      expect(url, p.abbreviation).toBeDefined();
      expect(existsSync(path.join("public", url)), url).toBe(true);
    }

    const krLaws = legislationTypes.filter((lt) => lt.countryScope === "kr");
    expect(krLaws.length).toBe(19);
    for (const id of Object.values(KR_NATIONAL_BUDGET_2027.taxPolicyIds)) {
      expect(
        krLaws.some((lt) => lt._id === id),
        id
      ).toBe(true);
    }

    const enacted = generateDefaultEnactedLaws("2027-default").filter((l) => l.countryId === "KR");
    expect(enacted.length).toBe(19);
    // Laws price the opening book, which is fitted to receipts.
    const opening = getNationalBudgetSeedConfigsForPreset("2027-default").find(
      (b) => b.countryId === "KR"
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

    for (const r of krRegions2027) {
      expect(r.sectorSpecializations?.primary).toBeDefined();
      expect(r.sectorSpecializations?.secondary).toBeDefined();
      expect(Object.keys(krMetricPresets2027[String(r._id)] ?? {}).length).toBeGreaterThanOrEqual(
        60
      );
    }
    const crimeRates = new Set(krStateMetrics2027.map((m) => m.publicSafety.crimeRate.value));
    expect(crimeRates.size).toBe(krRegions2027.length);

    const roster = buildCountryRoster("KR", ["KR_SEO"], 1, "2027", 2027);
    expect(new Set(roster.map((u) => u.name)).size).toBe(roster.length);
    for (const u of roster) {
      expect(u.name.includes("(") && u.name.includes(")"), u.name).toBe(true);
    }

    const corpNames = [
      ...OPERATING_SECTOR_TYPES.flatMap((lane) => realCompanyNamesFor("KR", lane)),
      ...realBankNamesFor("KR"),
    ];
    expect(corpNames.length).toBeGreaterThanOrEqual(80);
    for (const name of corpNames) {
      const logo = realCompanyLogoUrl(name);
      expect(logo, name).toBeDefined();
      expect(existsSync(path.join("public", logo!)), logo).toBe(true);
    }
  });
});

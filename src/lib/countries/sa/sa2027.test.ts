import { describe, expect, it } from "vitest";
import { SA } from "./index";
import { saParties } from "./data/saParties";
import { saRegions2027 } from "./data/saRegions2027";
import {
  SA_2027_SEATS,
  SA_EXECUTIVE_2027,
  SA_MAJLIS_AL_SHURA_2027,
} from "./data/historicalSeats2027";
import { saRegionCensusData2027 } from "./data/saRegionCensusData2027";
import { SA_NATIONAL_BUDGET_2027 } from "./data/nationalBudget2027";
import {
  SA_PUBLIC_CORPORATION_OID,
  SA_PUBLIC_CEO_OID,
  SA_PUBLIC_USER_OID,
  SA_PUBLIC_SEQUENTIAL_ID,
} from "./data/saCorporations";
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

describe("Saudi Arabia (SA) 2027-default full-sim NPP country", () => {
  it("satisfies the CountryFolder contract for every shipping preset", () => {
    expect(SA.id).toBe("SA");
    expect(SA.identity.displayName).toBe("Saudi Arabia");
    expect(SA.economy.currencyCode).toBe("SAR");
    expect(INITIAL_RATES_2027.SA).toBe(3.75);
    expect(COUNTRY_TO_ISO_NUMERIC.SA).toBe("682");
    expect(ISO_NUMERIC_TO_COUNTRY["682"]).toBe("SA");
    for (const preset of SHIPPING_PRESETS) {
      expect(SA.eras[preset]?.preset).toBe(preset);
    }
  });

  it("is npp in 2027-default, player in 1979-default and absent in other pre-2027 eras", () => {
    expect(tierFor("2027-default", "SA")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "SA")).toBe(false);
    expect(tierFor("1979-default", "SA")).toBe("player");
    for (const preset of SHIPPING_PRESETS) {
      if (preset === "2027-default" || preset === "1979-default") continue;
      expect(tierFor(preset, "SA"), preset).toBe("absent");
    }
    const entity = getWorldEntityOrThrow("2027-default", "SA");
    expect(entity.simulationTier).toBe("full-autonomous");
    expect(entity.countryId).toBe("SA");
  });

  it("matches Majlis al-Shura (150), population (37.5M), and party mappings", () => {
    const cfg = getCountryConfig("SA", "2027-default");
    expect(cfg.governmentType).toBe("onePartyState");
    expect(cfg.legislature.bicameral).toBe(false);
    expect(cfg.legislature.lowerChamber.seats).toBe(150);
    expect(SA_EXECUTIVE_2027.length).toBe(2);

    const shuraTotal = SA_MAJLIS_AL_SHURA_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
    expect(shuraTotal).toBe(150);

    const pop = saRegions2027.reduce((s, r) => s + (r.population ?? 0), 0);
    expect(pop).toBe(37_500_000);
    expect(SA_NATIONAL_BUDGET_2027.population).toBe(pop);
    expect(SA_NATIONAL_BUDGET_2027.gdp).toBe(4_200_000_000_000);

    const partyNames = new Set(saParties.map((p) => p.name));
    for (const seat of SA_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }

    for (const region of saRegions2027) {
      const id = String(region._id);
      const seatSum = SA_MAJLIS_AL_SHURA_2027.filter((r) => r.state === id).reduce(
        (s, r) => s + (r.seatsHeld ?? 1),
        0
      );
      expect(seatSum, `${id} Shura`).toBe(region.houseDistricts);

      const census = saRegionCensusData2027[id];
      expect(census, id).toBeDefined();
      for (const [dim, bucket] of Object.entries(census)) {
        const sum = Object.values(bucket as Record<string, number>).reduce((a, b) => a + b, 0);
        expect(sum, `SA.${id}.${dim}`).toBe(100);
      }
    }
  });

  it("keeps compact opening corp footprints (8 plants), explicit 2027 OOB, and unique sovereign OIDs", () => {
    const slots = [0, 1, 2].map((i) => nppOpeningSlotProfile2027("SA", i));
    const totalPlants = slots.reduce((s, p) => s + p.sectorCount * p.plantsPerSector, 0);
    expect(totalPlants).toBe(8);

    const oob = resolveOrderOfBattle("SA", "2027");
    expect(oob).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.SA);
    const expectedTotal = oob!.reduce((sum, entry) => sum + entry.count, 0);
    const roster = buildCountryRoster("SA", ["SA_RIY"], 1, "2027", 2027);
    expect(roster.length).toBe(expectedTotal);

    const oids = [SA_PUBLIC_CORPORATION_OID, SA_PUBLIC_CEO_OID, SA_PUBLIC_USER_OID];
    expect(new Set(oids).size).toBe(3);
    expect(SA_PUBLIC_SEQUENTIAL_ID).toBe(900_037);
  });
});

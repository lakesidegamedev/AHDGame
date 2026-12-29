import { describe, expect, it } from "vitest";
import { ZA } from "./index";
import { zaParties } from "./data/zaParties";
import { zaRegions2027 } from "./data/zaRegions2027";
import {
  ZA_2027_SEATS,
  ZA_EXECUTIVE_2027,
  ZA_NATIONAL_ASSEMBLY_2027,
} from "./data/historicalSeats2027";
import { zaRegionCensusData2027 } from "./data/zaRegionCensusData2027";
import { ZA_NATIONAL_BUDGET_2027 } from "./data/nationalBudget2027";
import {
  ZA_PUBLIC_CORPORATION_OID,
  ZA_PUBLIC_CEO_OID,
  ZA_PUBLIC_USER_OID,
  ZA_PUBLIC_SEQUENTIAL_ID,
} from "./data/zaCorporations";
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

describe("South Africa (ZA) 2027-default full-sim NPP country", () => {
  it("satisfies the CountryFolder contract for every shipping preset", () => {
    expect(ZA.id).toBe("ZA");
    expect(ZA.identity.displayName).toBe("South Africa");
    expect(ZA.identity.parliamentarySurface).toBeDefined();
    expect(ZA.economy.currencyCode).toBe("ZAR");
    expect(INITIAL_RATES_2027.ZA).toBe(18.52);
    expect(COUNTRY_TO_ISO_NUMERIC.ZA).toBe("710");
    expect(ISO_NUMERIC_TO_COUNTRY["710"]).toBe("ZA");
    for (const preset of SHIPPING_PRESETS) {
      expect(ZA.eras[preset]?.preset).toBe(preset);
    }
  });

  it("is npp in 2027-default, player in 1979-default and absent in other pre-2027 eras", () => {
    expect(tierFor("2027-default", "ZA")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "ZA")).toBe(false);
    expect(tierFor("1979-default", "ZA")).toBe("player");
    for (const preset of SHIPPING_PRESETS) {
      if (preset === "2027-default" || preset === "1979-default") continue;
      expect(tierFor(preset, "ZA"), preset).toBe("absent");
    }
    const entity = getWorldEntityOrThrow("2027-default", "ZA");
    expect(entity.simulationTier).toBe("full-autonomous");
    expect(entity.countryId).toBe("ZA");
  });

  it("matches National Assembly (400), population (63.8M), and party mappings", () => {
    const cfg = getCountryConfig("ZA", "2027-default");
    expect(cfg.governmentType).toBe("parliamentaryRepublic");
    expect(cfg.legislature.bicameral).toBe(false);
    expect(cfg.legislature.lowerChamber.seats).toBe(400);
    expect(ZA_EXECUTIVE_2027.length).toBe(1);

    const assemblyTotal = ZA_NATIONAL_ASSEMBLY_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
    expect(assemblyTotal).toBe(400);

    const pop = zaRegions2027.reduce((s, r) => s + (r.population ?? 0), 0);
    expect(pop).toBe(63_800_000);
    expect(ZA_NATIONAL_BUDGET_2027.population).toBe(pop);
    expect(ZA_NATIONAL_BUDGET_2027.gdp).toBe(7_800_000_000_000);

    const partyNames = new Set(zaParties.map((p) => p.name));
    for (const seat of ZA_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }

    for (const region of zaRegions2027) {
      const id = String(region._id);
      const seatSum = ZA_NATIONAL_ASSEMBLY_2027.filter((r) => r.state === id).reduce(
        (s, r) => s + (r.seatsHeld ?? 1),
        0
      );
      expect(seatSum, `${id} Assembly`).toBe(region.houseDistricts);

      const census = zaRegionCensusData2027[id];
      expect(census, id).toBeDefined();
      for (const [dim, bucket] of Object.entries(census)) {
        const sum = Object.values(bucket as Record<string, number>).reduce((a, b) => a + b, 0);
        expect(sum, `ZA.${id}.${dim}`).toBe(100);
      }
    }
  });

  it("keeps compact opening corp footprints (8 plants), explicit 2027 OOB, and unique sovereign OIDs", () => {
    const slots = [0, 1, 2].map((i) => nppOpeningSlotProfile2027("ZA", i));
    const totalPlants = slots.reduce((s, p) => s + p.sectorCount * p.plantsPerSector, 0);
    expect(totalPlants).toBe(8);

    const oob = resolveOrderOfBattle("ZA", "2027");
    expect(oob).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.ZA);
    const expectedTotal = oob!.reduce((sum, entry) => sum + entry.count, 0);
    const roster = buildCountryRoster("ZA", ["ZA_GAU"], 1, "2027", 2027);
    expect(roster.length).toBe(expectedTotal);

    const oids = [ZA_PUBLIC_CORPORATION_OID, ZA_PUBLIC_CEO_OID, ZA_PUBLIC_USER_OID];
    expect(new Set(oids).size).toBe(3);
    expect(ZA_PUBLIC_SEQUENTIAL_ID).toBe(900_040);
  });
});

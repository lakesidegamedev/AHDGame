import { describe, expect, it } from "vitest";
import { AR } from "./index";
import { arParties } from "./data/arParties";
import { arRegions2027 } from "./data/arRegions2027";
import {
  AR_2027_SEATS,
  AR_DEPUTIES_2027,
  AR_EXECUTIVE_2027,
  AR_SENATE_2027,
} from "./data/historicalSeats2027";
import { arRegionCensusData2027 } from "./data/arRegionCensusData2027";
import { AR_NATIONAL_BUDGET_2027 } from "./data/nationalBudget2027";
import {
  AR_PUBLIC_CORPORATION_OID,
  AR_PUBLIC_CEO_OID,
  AR_PUBLIC_USER_OID,
  AR_PUBLIC_SEQUENTIAL_ID,
} from "./data/arCorporations";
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
import { chooseNppCorporationName } from "@/lib/corporations/names/rules";

describe("Argentina (AR) 2027-default full-sim NPP country", () => {
  it("satisfies the CountryFolder contract for every shipping preset", () => {
    expect(AR.id).toBe("AR");
    expect(AR.identity.displayName).toBe("Argentina");
    expect(AR.economy.currencyCode).toBe("ARS");
    expect(INITIAL_RATES_2027.AR).toBe(1150);
    expect(COUNTRY_TO_ISO_NUMERIC.AR).toBe("032");
    expect(ISO_NUMERIC_TO_COUNTRY["032"]).toBe("AR");
    expect(chooseNppCorporationName("AR", "agriculture", [], () => 0)).toBe(
      "Pampa Harvest Cooperative"
    );
    for (const preset of SHIPPING_PRESETS) {
      expect(AR.eras[preset]?.preset).toBe(preset);
    }
  });

  it("is npp in 2027-default and absent in all pre-2027 eras", () => {
    expect(tierFor("2027-default", "AR")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "AR")).toBe(false);
    for (const preset of SHIPPING_PRESETS) {
      if (preset === "2027-default") continue;
      expect(tierFor(preset, "AR"), preset).toBe("absent");
    }
    const entity = getWorldEntityOrThrow("2027-default", "AR");
    expect(entity.simulationTier).toBe("full-autonomous");
    expect(entity.countryId).toBe("AR");
  });

  it("matches bicameral Congress (257 Deputies, 72 Senators), population (47M), and party mappings", () => {
    const cfg = getCountryConfig("AR", "2027-default");
    expect(cfg.governmentType).toBe("presidential");
    expect(cfg.legislature.bicameral).toBe(true);
    expect(cfg.legislature.lowerChamber.seats).toBe(257);
    expect(cfg.legislature.upperChamber?.seats).toBe(72);
    expect(AR_EXECUTIVE_2027.length).toBe(1);

    const deputiesTotal = AR_DEPUTIES_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
    const senateTotal = AR_SENATE_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
    expect(deputiesTotal).toBe(257);
    expect(senateTotal).toBe(72);

    const pop = arRegions2027.reduce((s, r) => s + (r.population ?? 0), 0);
    expect(pop).toBe(47_000_000);
    expect(AR_NATIONAL_BUDGET_2027.population).toBe(pop);
    expect(AR_NATIONAL_BUDGET_2027.gdp).toBe(750_000_000_000_000);

    const weightSum = Object.values(AR.economy.sectorWeights.base).reduce(
      (sum, v) => sum + (v ?? 0),
      0
    );
    expect(weightSum).toBe(100);

    const partyNames = new Set(arParties.map((p) => p.name));
    for (const seat of AR_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }

    for (const region of arRegions2027) {
      const id = String(region._id);
      const depSum = AR_DEPUTIES_2027.filter((r) => r.state === id).reduce(
        (s, r) => s + (r.seatsHeld ?? 1),
        0
      );
      const senSum = AR_SENATE_2027.filter((r) => r.state === id).reduce(
        (s, r) => s + (r.seatsHeld ?? 1),
        0
      );
      expect(depSum, `${id} Deputies`).toBe(region.houseDistricts);
      expect(senSum, `${id} Senate`).toBe(region.stateSenateSeats);

      const census = arRegionCensusData2027[id];
      expect(census, id).toBeDefined();
      for (const [dim, bucket] of Object.entries(census)) {
        const sum = Object.values(bucket as Record<string, number>).reduce((a, b) => a + b, 0);
        expect(sum, `AR.${id}.${dim}`).toBe(100);
      }
    }
  });

  it("keeps compact opening corp footprints (8 plants), explicit 2027 OOB, and unique sovereign OIDs", () => {
    const slots = [0, 1, 2].map((i) => nppOpeningSlotProfile2027("AR", i));
    const totalPlants = slots.reduce((s, p) => s + p.sectorCount * p.plantsPerSector, 0);
    expect(totalPlants).toBe(8);

    const oob = resolveOrderOfBattle("AR", "2027");
    expect(oob).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.AR);
    const expectedTotal = oob!.reduce((sum, entry) => sum + entry.count, 0);
    const roster = buildCountryRoster("AR", ["AR_BA"], 1, "2027", 2027);
    expect(roster.length).toBe(expectedTotal);

    const oids = [AR_PUBLIC_CORPORATION_OID, AR_PUBLIC_CEO_OID, AR_PUBLIC_USER_OID];
    expect(new Set(oids).size).toBe(3);
    expect(AR_PUBLIC_SEQUENTIAL_ID).toBe(900_041);
  });
});

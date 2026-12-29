import { describe, expect, it } from "vitest";
import { MX } from "./index";
import { mxParties } from "./data/mxParties";
import { mxRegions2027 } from "./data/mxRegions2027";
import {
  MX_2027_SEATS,
  MX_DEPUTIES_2027,
  MX_EXECUTIVE_2027,
  MX_SENATE_2027,
} from "./data/historicalSeats2027";
import { mxRegionCensusData2027 } from "./data/mxRegionCensusData2027";
import { MX_NATIONAL_BUDGET_2027 } from "./data/nationalBudget2027";
import {
  MX_PUBLIC_CORPORATION_OID,
  MX_PUBLIC_CEO_OID,
  MX_PUBLIC_USER_OID,
  MX_PUBLIC_SEQUENTIAL_ID,
} from "./data/mxCorporations";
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

describe("Mexico (MX) 2027-default full-sim NPP country", () => {
  it("satisfies the CountryFolder contract for every shipping preset", () => {
    expect(MX.id).toBe("MX");
    expect(MX.identity.displayName).toBe("Mexico");
    expect(MX.economy.currencyCode).toBe("MXN");
    expect(INITIAL_RATES_2027.MX).toBe(20.0);
    expect(COUNTRY_TO_ISO_NUMERIC.MX).toBe("484");
    expect(ISO_NUMERIC_TO_COUNTRY["484"]).toBe("MX");
    for (const preset of SHIPPING_PRESETS) {
      expect(MX.eras[preset]?.preset).toBe(preset);
    }
  });

  it("is npp in 2027-default, player in 1979-default and absent in other pre-2027 eras", () => {
    expect(tierFor("2027-default", "MX")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "MX")).toBe(false);
    expect(tierFor("1979-default", "MX")).toBe("player");
    for (const preset of SHIPPING_PRESETS) {
      if (preset === "2027-default" || preset === "1979-default") continue;
      expect(tierFor(preset, "MX"), preset).toBe("absent");
    }
    const entity = getWorldEntityOrThrow("2027-default", "MX");
    expect(entity.simulationTier).toBe("full-autonomous");
    expect(entity.countryId).toBe("MX");
  });

  it("matches Congress (500/128), population (131.5M), and party mappings", () => {
    const cfg = getCountryConfig("MX", "2027-default");
    expect(cfg.governmentType).toBe("presidential");
    expect(cfg.legislature.bicameral).toBe(true);
    expect(cfg.legislature.lowerChamber.seats).toBe(500);
    expect(cfg.legislature.upperChamber?.seats).toBe(128);
    expect(MX_EXECUTIVE_2027.length).toBe(1);

    const deputiesTotal = MX_DEPUTIES_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
    const senateTotal = MX_SENATE_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
    expect(deputiesTotal).toBe(500);
    expect(senateTotal).toBe(128);

    const pop = mxRegions2027.reduce((s, r) => s + (r.population ?? 0), 0);
    expect(pop).toBe(131_500_000);
    expect(MX_NATIONAL_BUDGET_2027.population).toBe(pop);
    expect(MX_NATIONAL_BUDGET_2027.gdp).toBe(46_290_360_000_000);

    const partyNames = new Set(mxParties.map((p) => p.name));
    for (const seat of MX_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }

    for (const region of mxRegions2027) {
      const id = String(region._id);
      const depSum = MX_DEPUTIES_2027.filter((r) => r.state === id).reduce(
        (s, r) => s + (r.seatsHeld ?? 1),
        0
      );
      const senSum = MX_SENATE_2027.filter((r) => r.state === id).reduce(
        (s, r) => s + (r.seatsHeld ?? 1),
        0
      );
      expect(depSum, `${id} Deputies`).toBe(region.houseDistricts);
      expect(senSum, `${id} Senate`).toBe(region.stateSenateSeats);

      const census = mxRegionCensusData2027[id];
      expect(census, id).toBeDefined();
      for (const [dim, bucket] of Object.entries(census)) {
        const sum = Object.values(bucket as Record<string, number>).reduce((a, b) => a + b, 0);
        expect(sum, `MX.${id}.${dim}`).toBe(100);
      }
    }
  });

  it("keeps compact opening corp footprints (8 plants), explicit 2027 OOB, and unique sovereign OIDs", () => {
    const slots = [0, 1, 2].map((i) => nppOpeningSlotProfile2027("MX", i));
    const totalPlants = slots.reduce((s, p) => s + p.sectorCount * p.plantsPerSector, 0);
    expect(totalPlants).toBe(8);

    const oob = resolveOrderOfBattle("MX", "2027");
    expect(oob).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.MX);
    const expectedTotal = oob!.reduce((sum, entry) => sum + entry.count, 0);
    const roster = buildCountryRoster("MX", ["MX_CEN"], 1, "2027", 2027);
    expect(roster.length).toBe(expectedTotal);

    const oids = [MX_PUBLIC_CORPORATION_OID, MX_PUBLIC_CEO_OID, MX_PUBLIC_USER_OID];
    expect(new Set(oids).size).toBe(3);
    expect(MX_PUBLIC_SEQUENTIAL_ID).toBe(900_039);
  });
});

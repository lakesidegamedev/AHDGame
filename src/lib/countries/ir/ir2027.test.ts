import { describe, expect, it } from "vitest";
import { IR } from "./index";
import { irParties } from "./data/irParties";
import { irRegions2027 } from "./data/irRegions2027";
import { IR_2027_SEATS, IR_EXECUTIVE_2027, IR_MAJLIS_2027 } from "./data/historicalSeats2027";
import { irRegionCensusData2027 } from "./data/irRegionCensusData2027";
import { IR_NATIONAL_BUDGET_2027 } from "./data/nationalBudget2027";
import {
  IR_PUBLIC_CORPORATION_OID,
  IR_PUBLIC_CEO_OID,
  IR_PUBLIC_USER_OID,
  IR_PUBLIC_SEQUENTIAL_ID,
} from "./data/irCorporations";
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
import { budgetUsdEquivalentFromRate } from "@/lib/currency/budgetUsdEquivalentFromRate";

describe("Iran (IR) 2027-default full-sim NPP country", () => {
  it("satisfies the CountryFolder contract for every shipping preset", () => {
    expect(IR.id).toBe("IR");
    expect(IR.identity.displayName).toBe("Iran");
    expect(IR.economy.currencyCode).toBe("IRR");
    expect(INITIAL_RATES_2027.IR).toBe(42_000);
    expect(COUNTRY_TO_ISO_NUMERIC.IR).toBe("364");
    expect(ISO_NUMERIC_TO_COUNTRY["364"]).toBe("IR");
    for (const preset of SHIPPING_PRESETS) {
      expect(IR.eras[preset]?.preset).toBe(preset);
    }
  });

  it("handles large IRR FX rate conversion cleanly", () => {
    const cfg = getCountryConfig("IR", "2027-default");
    expect(cfg.usdExchangeRate).toBeCloseTo(1 / 42_000, 12);
    const usdEq = budgetUsdEquivalentFromRate(IR_NATIONAL_BUDGET_2027.gdp, cfg.usdExchangeRate);
    expect(usdEq).toBeCloseTo(420_000_000_000, -3);
  });

  it("is npp in 2027-default, player in 1979-default and absent in other pre-2027 eras", () => {
    expect(tierFor("2027-default", "IR")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "IR")).toBe(false);
    expect(tierFor("1979-default", "IR")).toBe("player");
    for (const preset of SHIPPING_PRESETS) {
      if (preset === "2027-default" || preset === "1979-default") continue;
      expect(tierFor(preset, "IR"), preset).toBe("absent");
    }
    const entity = getWorldEntityOrThrow("2027-default", "IR");
    expect(entity.simulationTier).toBe("full-autonomous");
    expect(entity.countryId).toBe("IR");
  });

  it("matches Majlis (290), population (90M), and party mappings", () => {
    const cfg = getCountryConfig("IR", "2027-default");
    expect(cfg.governmentType).toBe("presidential");
    expect(cfg.legislature.bicameral).toBe(false);
    expect(cfg.legislature.lowerChamber.seats).toBe(290);
    expect(cfg.headOfStateTitle).toBe("Supreme Leader");
    expect(cfg.officeTypes.some((o) => o.key === "supremeLeader" && o.isHeadOfState)).toBe(true);
    expect(cfg.officeTypes.some((o) => o.key === "guardianCouncil")).toBe(true);
    expect(IR_EXECUTIVE_2027.length).toBe(2);
    expect(IR_EXECUTIVE_2027.some((s) => s.officeType === "supremeLeader")).toBe(true);
    expect(IR_EXECUTIVE_2027.some((s) => s.officeType === "president")).toBe(true);

    const majlisTotal = IR_MAJLIS_2027.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
    expect(majlisTotal).toBe(290);

    const pop = irRegions2027.reduce((s, r) => s + (r.population ?? 0), 0);
    expect(pop).toBe(90_000_000);
    expect(IR_NATIONAL_BUDGET_2027.population).toBe(pop);
    expect(IR_NATIONAL_BUDGET_2027.gdp).toBe(17_640_000_000_000_000);

    const partyNames = new Set(irParties.map((p) => p.name));
    for (const seat of IR_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }

    for (const region of irRegions2027) {
      const id = String(region._id);
      const seatSum = IR_MAJLIS_2027.filter((r) => r.state === id).reduce(
        (s, r) => s + (r.seatsHeld ?? 1),
        0
      );
      expect(seatSum, `${id} Majlis`).toBe(region.houseDistricts);

      const census = irRegionCensusData2027[id];
      expect(census, id).toBeDefined();
      for (const [dim, bucket] of Object.entries(census)) {
        const sum = Object.values(bucket as Record<string, number>).reduce((a, b) => a + b, 0);
        expect(sum, `IR.${id}.${dim}`).toBe(100);
      }
    }
  });

  it("keeps compact opening corp footprints (8 plants), explicit 2027 OOB, and unique sovereign OIDs", () => {
    const slots = [0, 1, 2].map((i) => nppOpeningSlotProfile2027("IR", i));
    const totalPlants = slots.reduce((s, p) => s + p.sectorCount * p.plantsPerSector, 0);
    expect(totalPlants).toBe(8);

    const oob = resolveOrderOfBattle("IR", "2027");
    expect(oob).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.IR);
    const expectedTotal = oob!.reduce((sum, entry) => sum + entry.count, 0);
    const roster = buildCountryRoster("IR", ["IR_TEH"], 1, "2027", 2027);
    expect(roster.length).toBe(expectedTotal);

    const oids = [IR_PUBLIC_CORPORATION_OID, IR_PUBLIC_CEO_OID, IR_PUBLIC_USER_OID];
    expect(new Set(oids).size).toBe(3);
    expect(IR_PUBLIC_SEQUENTIAL_ID).toBe(900_038);
  });
});

import { describe, expect, it } from "vitest";
import { checkSeedContract } from "@/lib/seeds/contract/checkSeedContract";
import { isBackgroundInPreset, tierFor } from "@/lib/world/eraRoster";
import { getCycleAnchors } from "@/lib/elections/cycleAnchorContext";
import { canonicalTurnsForCycle } from "@/lib/elections/canonicalCycle";
import {
  ORDERS_OF_BATTLE_BY_ERA,
  resolveOrderOfBattle,
} from "@/lib/seeds/reference/ordersOfBattle";
import { buildCountryRoster } from "@/lib/admin/seed/seedMilitaryUnits";
import { getCountryConfig } from "@/lib/constants/countries";
import { nppOpeningSlotProfile2027 } from "@/lib/admin/seed/rules/nppOpeningProfile";
import { SLUG_TO_NAME } from "@/lib/npp/seedHistorical";
import { plRegions2027 } from "@/lib/countries/pl/data/plRegions2027";
import { plParties } from "@/lib/countries/pl/data/plParties";
import {
  PL_2027_SEATS,
  PL_DEPUTIES_2027,
  PL_EXECUTIVE_2027,
  PL_SENATORS_2027,
} from "@/lib/countries/pl/data/historicalSeats2027";
import { trRegionsModern } from "@/lib/countries/tr/data/trRegionsModern";
import { trParties } from "@/lib/countries/tr/data/trParties";
import {
  TR_2027_SEATS,
  TR_DEPUTIES_2027,
  TR_EXECUTIVE_2027,
} from "@/lib/countries/tr/data/historicalSeats2027";
import { itRegions2027 } from "@/lib/countries/it/data/itRegions2027";
import { itParties } from "@/lib/countries/it/data/itParties";
import {
  IT_2027_SEATS,
  IT_DEPUTIES_2027,
  IT_EXECUTIVE_2027,
  IT_SENATORS_2027,
} from "@/lib/countries/it/data/historicalSeats2027";
import { seRegions } from "@/lib/countries/se/data/seRegions";
import { seParties } from "@/lib/countries/se/data/seParties";
import {
  SE_2027_SEATS,
  SE_EXECUTIVE_2027,
  SE_MEMBERS_2027,
} from "@/lib/countries/se/data/historicalSeats2027";
import { ngRegions2023 } from "@/lib/countries/ng/data/ngRegions2023";
import { ngParties } from "@/lib/countries/ng/data/ngParties";
import { ngRegionCensusData2027 } from "@/lib/countries/ng/data/ngRegionCensusData2027";
import { ngMetricPresets2019 } from "@/lib/countries/ng/data/ngMetricPresets";
import { ngMetricPresets2027 } from "@/lib/countries/ng/data/ngMetricPresets2027";
import {
  NG_2027_SEATS,
  NG_EXECUTIVE_2027,
  NG_HOUSE_2027,
  NG_SENATE_2027,
} from "@/lib/countries/ng/data/historicalSeats2027";
import { NATIONAL_FIGURES_2027 } from "@/lib/seeds/reference/nationalFigures2027";

const PROMOTED = ["PL", "TR", "IT", "SE", "NG"] as const;

describe("PR 2C: PL/TR/IT/SE/NG 2027 NPP promotion contract", () => {
  it("promotes all five countries to npp in 2027-default and passes checkSeedContract", () => {
    for (const id of PROMOTED) {
      expect(tierFor("2027-default", id), id).toBe("npp");
      expect(isBackgroundInPreset("2027-default", id), id).toBe(false);
    }
    expect(checkSeedContract("2027-default")).toEqual([]);
  });

  it("keeps compact opening corp footprints (8–10 plants across 3 slots)", () => {
    for (const id of PROMOTED) {
      const slots = [0, 1, 2].map((i) => nppOpeningSlotProfile2027(id, i));
      const totalPlants = slots.reduce((s, p) => s + p.sectorCount * p.plantsPerSector, 0);
      expect(totalPlants, `${id} plants`).toBeGreaterThanOrEqual(8);
      expect(totalPlants, `${id} plants`).toBeLessThanOrEqual(10);
    }
  });

  it("resolves explicit 2027 orders of battle with zero dropped unit types", () => {
    const sampleState = {
      PL: "PL_MAZ",
      TR: "TR_IST",
      IT: "IT_LAZ",
      SE: "SE_STH",
      NG: "SOUTH_WEST",
    } as const;
    for (const id of PROMOTED) {
      const oob2027 = resolveOrderOfBattle(id, "2027");
      expect(oob2027, id).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.[id]);
      const expectedTotal = oob2027!.reduce((sum, entry) => sum + entry.count, 0);
      const roster = buildCountryRoster(id, [sampleState[id]], 1, "2027", 2027);
      expect(roster.length, id).toBe(expectedTotal);
    }
  });

  it("matches regional seats and party names for PL, TR, IT, SE, and NG", () => {
    const checks = [
      {
        id: "PL" as const,
        regions: plRegions2027,
        parties: plParties,
        allSeats: PL_2027_SEATS,
        lower: PL_DEPUTIES_2027,
        upper: PL_SENATORS_2027,
        exec: PL_EXECUTIVE_2027,
      },
      {
        id: "TR" as const,
        regions: trRegionsModern,
        parties: trParties,
        allSeats: TR_2027_SEATS,
        lower: TR_DEPUTIES_2027,
        upper: null,
        exec: TR_EXECUTIVE_2027,
      },
      {
        id: "IT" as const,
        regions: itRegions2027,
        parties: itParties,
        allSeats: IT_2027_SEATS,
        lower: IT_DEPUTIES_2027,
        upper: IT_SENATORS_2027,
        exec: IT_EXECUTIVE_2027,
      },
      {
        id: "SE" as const,
        regions: seRegions,
        parties: seParties,
        allSeats: SE_2027_SEATS,
        lower: SE_MEMBERS_2027,
        upper: null,
        exec: SE_EXECUTIVE_2027,
      },
      {
        id: "NG" as const,
        regions: ngRegions2023,
        parties: ngParties,
        allSeats: NG_2027_SEATS,
        lower: NG_HOUSE_2027,
        upper: NG_SENATE_2027,
        exec: NG_EXECUTIVE_2027,
      },
    ];

    for (const c of checks) {
      const cfg = getCountryConfig(c.id, "2027-default");
      expect(c.exec.length, `${c.id} exec`).toBeGreaterThan(0);
      const lowerTotal = c.lower.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
      expect(lowerTotal, `${c.id} lower total`).toBe(cfg.legislature.lowerChamber.seats);
      if (c.upper) {
        const upperTotal = c.upper.reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
        expect(upperTotal, `${c.id} upper total`).toBe(cfg.legislature.upperChamber!.seats);
      }

      const partyNames = new Set(
        c.parties.filter((p) => p.validForPresets?.includes("2027-default")).map((p) => p.name)
      );
      for (const seat of c.allSeats) {
        const resolved = SLUG_TO_NAME[seat.party];
        expect(resolved, `${c.id}:${seat.party}`).toBeDefined();
        expect(partyNames.has(resolved!), `${c.id}:${resolved}`).toBe(true);
      }

      for (const region of c.regions) {
        const rid = String(region._id);
        const lowSum = c.lower
          .filter((r) => r.state === rid)
          .reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
        expect(lowSum, `${c.id}:${rid} lower`).toBe(region.houseDistricts);
        if (c.upper) {
          const upSum = c.upper
            .filter((r) => r.state === rid)
            .reduce((s, r) => s + (r.seatsHeld ?? 1), 0);
          expect(upSum, `${c.id}:${rid} upper`).toBe(region.stateSenateSeats);
        }
      }
    }
  });

  it("authors distinct 2027 NG census and metric presets aligned to 2027 debt", () => {
    for (const region of ngRegions2023) {
      const id = String(region._id);
      const census = ngRegionCensusData2027[id];
      expect(census, id).toBeDefined();
      for (const [dim, bucket] of Object.entries(census)) {
        const sum = Object.values(bucket as Record<string, number>).reduce((a, b) => a + b, 0);
        expect(sum, `NG.${id}.${dim}`).toBe(100);
      }
      expect(ngMetricPresets2027[id]).toBeDefined();
      expect(ngMetricPresets2027[id]).not.toEqual(ngMetricPresets2019[id]);
      expect(ngMetricPresets2027[id]!["governance.debtToGdp"]).toBeCloseTo(
        NATIONAL_FIGURES_2027.NG.grossDebt,
        1
      );
    }
  });

  it("activates the PL presidential anchor only in 2027 with a 5-year cycle", () => {
    const ctx2027 = { startingYear: 2027, preset: "2027-default" };
    expect(getCycleAnchors(ctx2027).plPresident).not.toBeNull();
    const c1 = canonicalTurnsForCycle({
      electionType: "president",
      countryId: "PL",
      cycle: 1,
      ctx: ctx2027,
    });
    const c2 = canonicalTurnsForCycle({
      electionType: "president",
      countryId: "PL",
      cycle: 2,
      ctx: ctx2027,
    });
    expect(c1).not.toBeNull();
    expect(c2?.endTurn).toBe(c1!.endTurn + 240);

    for (const [preset, startingYear] of [
      ["1953-default", 1953],
      ["1979-default", 1979],
      ["1991-default", 1991],
    ] as const) {
      const ctx = { startingYear, preset };
      expect(getCycleAnchors(ctx).plPresident, preset).toBeNull();
      expect(
        canonicalTurnsForCycle({ electionType: "president", countryId: "PL", cycle: 1, ctx }),
        preset
      ).toBeNull();
    }
  });
});

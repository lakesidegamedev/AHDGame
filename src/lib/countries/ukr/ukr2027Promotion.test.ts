import { describe, expect, it } from "vitest";
import { checkSeedContract } from "@/lib/seeds/contract/checkSeedContract";
import { isBackgroundInPreset, tierFor } from "@/lib/world/eraRoster";
import { getCountryConfig } from "@/lib/constants/countries";
import { getSeedCurrencyCode } from "@/lib/currency/rules/seedCurrencyCode";
import { getCycleAnchors } from "@/lib/elections/cycleAnchorContext";
import { canonicalTurnsForCycle } from "@/lib/elections/canonicalCycle";
import { resolveOrderOfBattle } from "@/lib/seeds/reference/ordersOfBattle";
import { buildCountryRoster } from "@/lib/admin/seed/seedMilitaryUnits";
import { ukrRegions2027 } from "./data/ukrRegions2027";
import { UKR_2027_SEATS, UKR_EXECUTIVE_2027, UKR_RADA_2027 } from "./data/historicalSeats2027";
import { SLUG_TO_NAME } from "@/lib/npp/seedHistorical";
import { PARTY_ROSTERS_2027 } from "@/lib/seeds/partyRosters2027";
import { nppOpeningSlotProfile2027 } from "@/lib/admin/seed/rules/nppOpeningProfile";
import { uaParties } from "./data/uaParties";

describe("UKR 2027 independent NPP promotion contract", () => {
  it("promotes UKR to npp in 2027-default and passes checkSeedContract", () => {
    expect(tierFor("2027-default", "UKR")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "UKR")).toBe(false);
    expect(checkSeedContract("2027-default")).toEqual([]);
  });

  it("uses independent semi-presidential UAH config in 2027 while keeping Cold-War Soviet SSR intact", () => {
    const cfg2027 = getCountryConfig("UKR", "2027-default");
    expect(cfg2027.currencyCode).toBe("UAH");
    expect(getSeedCurrencyCode("UKR", "2027-default")).toBe("UAH");
    expect(cfg2027.governmentType).toBe("presidential");
    expect(cfg2027.governmentTypeLabel).toBe("Semi-Presidential Republic");
    expect(cfg2027.legislature.name).toBe("Verkhovna Rada");
    expect(cfg2027.legislature.lowerChamber.seats).toBe(450);
    expect(cfg2027.legislature.bicameral).toBe(false);
    expect(cfg2027.centralBank.abbreviation).toBe("NBU");

    for (const coldWarPreset of ["1953-default", "1979-default"] as const) {
      const cfg = getCountryConfig("UKR", coldWarPreset);
      expect(cfg.currencyCode).toBe("SUR");
      expect(getSeedCurrencyCode("UKR", coldWarPreset)).toBe("SUR");
      expect(cfg.governmentType).toBe("onePartyState");
      expect(cfg.legislature.name).toBe("Supreme Soviet");
    }
    expect(uaParties.map((p) => p.abbreviation)).toEqual(["KPU"]);
    expect(uaParties[0].validForPresets).toEqual(["1953-default", "1979-default"]);
  });

  it("seats UKR President, PM, and 450 Verkhovna Rada deputies matching 2027 regions", () => {
    expect(UKR_EXECUTIVE_2027.map((s) => s.officeType)).toEqual(["president", "primeMinister"]);
    const radaTotal = UKR_RADA_2027.reduce((sum, row) => sum + (row.seatsHeld ?? 1), 0);
    expect(radaTotal).toBe(450);

    const popTotal = ukrRegions2027.reduce((sum, r) => sum + (r.population ?? 0), 0);
    expect(popTotal).toBe(37_500_000);

    const partyNames = new Set((PARTY_ROSTERS_2027.UKR ?? []).map((p) => p.name));
    for (const seat of UKR_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }

    for (const region of ukrRegions2027) {
      const id = String(region._id);
      const radaSeats = UKR_RADA_2027.filter((r) => r.state === id).reduce(
        (sum, r) => sum + (r.seatsHeld ?? 1),
        0
      );
      expect(radaSeats, `${id} Rada`).toBe(region.houseDistricts);
    }
  });

  it("activates ukrRada/ukrPresident anchors only in 2027", () => {
    const ctx2027 = { startingYear: 2027, preset: "2027-default" };
    const a2027 = getCycleAnchors(ctx2027);
    expect(a2027.ukrRada).not.toBeNull();
    expect(a2027.ukrPresident).not.toBeNull();
    expect(
      canonicalTurnsForCycle({
        electionType: "radaDeputy",
        countryId: "UKR",
        cycle: 1,
        ctx: ctx2027,
      })
    ).not.toBeNull();
    expect(
      canonicalTurnsForCycle({
        electionType: "president",
        countryId: "UKR",
        cycle: 1,
        ctx: ctx2027,
      })
    ).not.toBeNull();

    const a1979 = getCycleAnchors({ startingYear: 1979, preset: "1979-default" });
    expect(a1979.ukrRada).toBeNull();
    expect(a1979.ukrPresident).toBeNull();
    expect(a1979.ruRepublicSoviet).not.toBeNull();
  });

  it("uses a compact NPP opening footprint (smaller than RU) and builds 2027 OoB units", () => {
    const ukrTotal = [0, 1, 2].reduce((sum, i) => {
      const p = nppOpeningSlotProfile2027("UKR", i);
      return sum + p.sectorCount * p.plantsPerSector;
    }, 0);
    const ruTotal = [0, 1, 2].reduce((sum, i) => {
      const p = nppOpeningSlotProfile2027("RU", i);
      return sum + p.sectorCount * p.plantsPerSector;
    }, 0);
    expect(ukrTotal).toBeLessThan(ruTotal);

    const oob = resolveOrderOfBattle("UKR", "2027");
    expect(oob && oob.length).toBeGreaterThanOrEqual(8);
    const roster = buildCountryRoster(
      "UKR",
      ukrRegions2027.map((r) => String(r._id)),
      1,
      "2027",
      2027
    );
    expect(roster.length).toBeGreaterThanOrEqual(15);
  });
});

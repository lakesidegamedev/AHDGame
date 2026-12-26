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
import { ruRegions2027 } from "./data/ruRegions2027";
import {
  RU_2027_SEATS,
  RU_COUNCIL_2027,
  RU_DUMA_2027,
  RU_EXECUTIVE_2027,
} from "./data/historicalSeats2027";
import { SLUG_TO_NAME } from "@/lib/npp/seedHistorical";
import { PARTY_ROSTERS_2027 } from "@/lib/seeds/partyRosters2027";

describe("RU 2027 NPP promotion contract", () => {
  it("promotes RU to npp in 2027-default and passes checkSeedContract", () => {
    expect(tierFor("2027-default", "RU")).toBe("npp");
    expect(isBackgroundInPreset("2027-default", "RU")).toBe(false);
    expect(checkSeedContract("2027-default")).toEqual([]);
  });

  it("seats RU President, PM, 450 Duma deputies and 178 Council members matching regions", () => {
    expect(RU_EXECUTIVE_2027.map((s) => s.officeType)).toEqual(["president", "primeMinister"]);
    const dumaTotal = RU_DUMA_2027.reduce((sum, row) => sum + (row.seatsHeld ?? 1), 0);
    const councilTotal = RU_COUNCIL_2027.reduce((sum, row) => sum + (row.seatsHeld ?? 1), 0);
    expect(dumaTotal).toBe(450);
    expect(councilTotal).toBe(178);

    const partyNames = new Set((PARTY_ROSTERS_2027.RU ?? []).map((p) => p.name));
    for (const seat of RU_2027_SEATS) {
      const resolved = SLUG_TO_NAME[seat.party];
      expect(resolved, seat.party).toBeDefined();
      expect(partyNames.has(resolved!), resolved).toBe(true);
    }

    for (const region of ruRegions2027) {
      const id = String(region._id);
      const dumaSeats = RU_DUMA_2027.filter((r) => r.state === id).reduce(
        (sum, r) => sum + (r.seatsHeld ?? 1),
        0
      );
      const councilSeats = RU_COUNCIL_2027.filter((r) => r.state === id).reduce(
        (sum, r) => sum + (r.seatsHeld ?? 1),
        0
      );
      expect(dumaSeats, `${id} Duma`).toBe(region.houseDistricts);
      expect(councilSeats, `${id} Council`).toBe(region.stateSenateSeats);
    }
  });

  it("activates modern Duma/Presidential anchors only in 2027 while keeping Soviet paths intact", () => {
    const ctx2027 = { startingYear: 2027, preset: "2027-default" };
    const a2027 = getCycleAnchors(ctx2027);
    expect(a2027.ruSupremeSoviet).toBeNull();
    expect(a2027.ruRepublicSoviet).toBeNull();
    expect(a2027.ruUnionCongress).toBeNull();
    expect(a2027.ruDuma).not.toBeNull();
    expect(a2027.ruPresident).not.toBeNull();

    expect(
      canonicalTurnsForCycle({
        electionType: "dumaDeputy",
        countryId: "RU",
        cycle: 1,
        ctx: ctx2027,
      })
    ).not.toBeNull();
    expect(
      canonicalTurnsForCycle({ electionType: "president", countryId: "RU", cycle: 1, ctx: ctx2027 })
    ).not.toBeNull();
    expect(
      canonicalTurnsForCycle({
        electionType: "president",
        countryId: "RU",
        cycle: 2,
        ctx: ctx2027,
      })?.endTurn
    ).toBe(
      canonicalTurnsForCycle({
        electionType: "president",
        countryId: "RU",
        cycle: 1,
        ctx: ctx2027,
      })!.endTurn + 288
    );

    for (const SovietType of [
      "supremeSovietDeputy",
      "nationalitiesDeputy",
      "republicSupremeSoviet",
      "unionCongressDeputy",
    ]) {
      expect(
        canonicalTurnsForCycle({
          electionType: SovietType,
          countryId: "RU",
          cycle: 1,
          ctx: ctx2027,
        }),
        SovietType
      ).toBeNull();
    }

    for (const [preset, startingYear] of [
      ["1953-default", 1953],
      ["1979-default", 1979],
      ["1991-default", 1991],
    ] as const) {
      const ctx = { startingYear, preset };
      const anchors = getCycleAnchors(ctx);
      expect(anchors.ruDuma, preset).toBeNull();
      expect(anchors.ruPresident, preset).toBeNull();
      expect(
        canonicalTurnsForCycle({ electionType: "dumaDeputy", countryId: "RU", cycle: 1, ctx }),
        preset
      ).toBeNull();
      expect(
        canonicalTurnsForCycle({ electionType: "president", countryId: "RU", cycle: 1, ctx }),
        preset
      ).toBeNull();
    }
  });

  it("resolves explicit 2027 orders of battle for RU and CN with zero dropped archetypes", () => {
    for (const countryId of ["RU", "CN"] as const) {
      const oob2027 = resolveOrderOfBattle(countryId, "2027");
      const oob2023 = resolveOrderOfBattle(countryId, "2023");
      expect(oob2027).toBe(ORDERS_OF_BATTLE_BY_ERA["2027"]?.[countryId]);
      expect(oob2027).not.toBe(oob2023);
      const expectedTotal = oob2027!.reduce((sum, entry) => sum + entry.count, 0);
      const roster = buildCountryRoster(countryId, ["R1"], 1, "2027", 2027);
      expect(roster.length, `${countryId} unit count`).toBe(expectedTotal);
    }
  });
});

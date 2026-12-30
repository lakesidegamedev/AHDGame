import { describe, expect, it } from "vitest";
import { RP_ACTIVE_COUNTRIES } from "@/lib/world/rp/rpModeManifest";
import { COUNTRY_ELECTION_PHASES } from "@/lib/turn/countryPhases";
import { DEFAULT_DURATIONS } from "@/lib/constants/electionDurations";
import { getCycleAnchors } from "@/lib/elections/cycleAnchorContext";
import { canonicalTurnsForCycle } from "@/lib/elections/canonicalCycle";
import { MULTI_SEAT_TYPES, officeKeyForElectionType } from "@/lib/utils/electionLabels";
import { resolveOfficeKeyForElectionType } from "@/lib/elections/officeResolution";
import { positionForElectionType } from "@/lib/elections/electionMethod";
import { seatsForRegion } from "../chamberSpec";
import {
  AR_DEPUTIES_SPEC,
  AR_SENATE_SPEC,
  AU_HOUSE_SPEC,
  AU_SENATE_SPEC,
  IN_LOK_SABHA_SPEC,
  IN_RAJYA_SABHA_SPEC,
  IR_MAJLIS_SPEC,
  KR_NATIONAL_ASSEMBLY_SPEC,
  MX_DEPUTIES_SPEC,
  MX_SENATE_SPEC,
  RP_2027_EXPANDED_CHAMBER_SPECS,
  SA_MAJLIS_AL_SHURA_SPEC,
  TW_LEGISLATIVE_YUAN_SPEC,
  ZA_NATIONAL_ASSEMBLY_SPEC,
} from "./rp2027ExpandedSpecs";

const CTX_2027 = { startingYear: 2027, preset: "2027-default" };

const EXPECTED_OFFICE_TYPES = [
  [MX_DEPUTIES_SPEC, "deputy", "lowerChamber", 144],
  [MX_SENATE_SPEC, "mxSenate", "upperChamber", 288],
  [ZA_NATIONAL_ASSEMBLY_SPEC, "nationalAssemblyMp", "lowerChamber", 240],
  [AR_DEPUTIES_SPEC, "arDeputy", "lowerChamber", 192],
  [AR_SENATE_SPEC, "arSenate", "upperChamber", 288],
  [IN_LOK_SABHA_SPEC, "lokSabhaMp", "lowerChamber", 240],
  [IN_RAJYA_SABHA_SPEC, "rajyaSabhaMp", "upperChamber", 288],
  [AU_HOUSE_SPEC, "mp", "lowerChamber", 144],
  [AU_SENATE_SPEC, "senator", "upperChamber", 288],
  [KR_NATIONAL_ASSEMBLY_SPEC, "nationalAssemblyMp", "lowerChamber", 192],
  [TW_LEGISLATIVE_YUAN_SPEC, "legislativeYuanMp", "lowerChamber", 192],
  [SA_MAJLIS_AL_SHURA_SPEC, "majlisAlShuraMember", "lowerChamber", 192],
  [IR_MAJLIS_SPEC, "majlisMp", "lowerChamber", 192],
] as const;

describe("2027 RP expanded election spawners", () => {
  it("covers every country in RP_ACTIVE_COUNTRIES (US uses the perpetual engine)", () => {
    for (const countryId of RP_ACTIVE_COUNTRIES) {
      if (countryId === "US") continue;
      const phases = COUNTRY_ELECTION_PHASES[countryId];
      expect(phases?.length ?? 0, countryId).toBeGreaterThan(0);
    }
  });

  it("registers durations, 2027 anchors, multi-seat flags, and office mappings for every spec", () => {
    const anchors2027 = getCycleAnchors(CTX_2027);
    expect(RP_2027_EXPANDED_CHAMBER_SPECS).toHaveLength(EXPECTED_OFFICE_TYPES.length);

    for (const [spec, expectedOffice, expectedPosition, expectedPeriod] of EXPECTED_OFFICE_TYPES) {
      expect(DEFAULT_DURATIONS[spec.electionType], spec.electionType).toEqual({
        durationHours: 48,
        primaryDurationHours: 24,
        generalDurationHours: 24,
      });
      expect(anchors2027[spec.cycle.anchor], spec.cycle.anchor).toBeGreaterThan(0);
      expect(MULTI_SEAT_TYPES.has(spec.electionType), spec.electionType).toBe(true);
      expect(positionForElectionType(spec.electionType), spec.electionType).toBe(expectedPosition);
      expect(
        officeKeyForElectionType(spec.electionType, spec.countryId),
        `${spec.countryId}/${spec.electionType}`
      ).toBe(expectedOffice);
      expect(
        resolveOfficeKeyForElectionType(spec.countryId, spec.electionType),
        `${spec.countryId}/${spec.electionType}`
      ).toBe(expectedOffice);

      const c1 = canonicalTurnsForCycle({
        electionType: spec.electionType,
        countryId: spec.countryId,
        cycle: 1,
        ctx: CTX_2027,
      });
      const c2 = canonicalTurnsForCycle({
        electionType: spec.electionType,
        countryId: spec.countryId,
        cycle: 2,
        ctx: CTX_2027,
      });
      expect(c1?.endTurn, spec.electionType).toBeGreaterThan(0);
      expect((c2?.endTurn ?? 0) - (c1?.endTurn ?? 0), spec.electionType).toBe(expectedPeriod);
    }
  });

  it("resolves seats cleanly on *_ALL RP regions via seatsForRegion", () => {
    for (const spec of RP_2027_EXPANDED_CHAMBER_SPECS) {
      const rpRegionId = `${spec.countryId}_ALL`;
      const state = { houseDistricts: 150, stateSenateSeats: 60 };
      const seats = seatsForRegion(spec, rpRegionId, state, "2027-default");
      const expected =
        spec.seats.kind === "stateField" && spec.seats.field === "stateSenateSeats" ? 60 : 150;
      expect(seats, `${spec.countryId}/${spec.chamberId}`).toBe(expected);
    }
  });

  it("era-gates the new legislative cycles off in 2019-default", () => {
    const ctx2019 = { startingYear: 2019, preset: "2019-default" };
    for (const spec of RP_2027_EXPANDED_CHAMBER_SPECS) {
      expect(
        canonicalTurnsForCycle({
          electionType: spec.electionType,
          countryId: spec.countryId,
          cycle: 1,
          ctx: ctx2019,
        }),
        spec.electionType
      ).toBeNull();
    }
  });

  it("schedules MX/KR/TW/IR presidential elections in 2027-default with canonical term lengths", () => {
    const expectedPeriods = [
      ["MX", 288],
      ["KR", 240],
      ["TW", 192],
      ["IR", 192],
      ["AR", 192],
    ] as const;

    for (const [countryId, expectedPeriod] of expectedPeriods) {
      const c1 = canonicalTurnsForCycle({
        electionType: "president",
        countryId,
        cycle: 1,
        ctx: CTX_2027,
      });
      const c2 = canonicalTurnsForCycle({
        electionType: "president",
        countryId,
        cycle: 2,
        ctx: CTX_2027,
      });
      expect(c1?.endTurn, countryId).toBeGreaterThan(0);
      expect((c2?.endTurn ?? 0) - (c1?.endTurn ?? 0), countryId).toBe(expectedPeriod);
      expect(
        canonicalTurnsForCycle({
          electionType: "president",
          countryId,
          cycle: 1,
          ctx: { startingYear: 2019, preset: "2019-default" },
        }),
        `${countryId} 2019-default`
      ).toBeNull();
    }
  });
});

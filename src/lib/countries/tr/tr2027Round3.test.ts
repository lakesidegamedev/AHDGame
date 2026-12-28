import type { Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { getCountryConfig } from "@/lib/constants/countries";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { trParties } from "./data/trParties";
import { TR_EXECUTIVE_2027 } from "./data/historicalSeats2027";
import { buildTrGovernmentFormation } from "./data/trGovernmentFormation";

describe("TR 2027 presidential republic (Round 3)", () => {
  it("removes primeMinister and senato/senator from 2027 config", () => {
    const cfg = getCountryConfig("TR", "2027-default");
    expect(cfg.legislature.bicameral).toBe(false);
    expect(cfg.legislature.upperChamber).toBeUndefined();
    expect(cfg.upperElectionSystem).toBeUndefined();
    expect(cfg.lowerElectionSystem.termYears).toBe(5);
    const officeKeys = cfg.officeTypes.map((o) => o.key);
    expect(officeKeys).toEqual(["president", "deputy", "centralBankChair"]);
    expect(officeKeys).not.toContain("primeMinister");
    expect(officeKeys).not.toContain("senator");
    expect(cfg.officeTypes.find((o) => o.key === "president")?.termYears).toBe(5);
    expect(cfg.officeTypes.find((o) => o.key === "deputy")?.chamberKey).toBe("milletMeclisi");
  });

  it("aligns majorPartyIds with seeded 2027 TR party abbreviations", () => {
    const cfg = getCountryConfig("TR", "2027-default");
    const seededAbbrs = new Set(
      trParties
        .filter((p) => p.validForPresets?.includes("2027-default"))
        .map((p) => p.abbreviation)
    );
    expect(cfg.majorPartyIds).toEqual(["AKP", "CHP", "MHP", "İYİ", "DEM", "YRP"]);
    for (const abbr of cfg.majorPartyIds) {
      expect(seededAbbrs.has(abbr), abbr).toBe(true);
    }
  });

  it("does not seed primeMinister in TR_EXECUTIVE_2027", () => {
    expect(TR_EXECUTIVE_2027.map((s) => s.officeType)).toEqual(["president"]);
  });

  it("seats the President as governing head in 2027 and keeps PM handling for earlier eras", async () => {
    const db = createMockDb();
    db.collection("states").find.mockReturnValue({
      toArray: async () => [{ houseDistricts: 600 }],
    } as never);
    db.collection("electedOfficials").find.mockReturnValue({
      toArray: async () => [{ party: "1", seatsHeld: 268 }],
    } as never);
    db.collection("electedOfficials").findOne.mockImplementation(
      async (query: { officeType?: string }) => {
        if (query.officeType === "president") {
          return { nppId: "pres-1", characterName: "Pres A", party: "1" };
        }
        if (query.officeType === "primeMinister") {
          return { nppId: "pm-1", characterName: "PM B", party: "2" };
        }
        return null;
      }
    );

    const now = new Date("2027-01-01T00:00:00.000Z");
    const formation2027 = await buildTrGovernmentFormation(
      db as unknown as Db,
      now,
      "2027-default"
    );
    expect(formation2027.status).toBe("formed");
    expect(formation2027.governingPartyId).toBe("1");
    expect(formation2027.presidentNppId).toBe("pres-1");
    expect(formation2027.pmNppId).toBeNull();
    expect(formation2027.pmName).toBe("Pres A");
    expect(formation2027.totalSeatsSupporting).toBe(268);

    const formation1979 = await buildTrGovernmentFormation(
      db as unknown as Db,
      now,
      "1979-default"
    );
    expect(formation1979.status).toBe("formed");
    expect(formation1979.governingPartyId).toBe("2");
    expect(formation1979.pmNppId).toBe("pm-1");
  });
});

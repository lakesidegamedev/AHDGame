import { describe, expect, it } from "vitest";
import { getNationalIdentity } from "./nationalIdentity";
import { getTreasuryIdentity } from "./treasuryIdentity";
import { getExecutiveIdentity, getPolicyIdentity } from "./institutionIdentity";
import { getExecutiveSeal } from "./executiveSeals";
import { getExecutiveSurface } from "./executiveSurface";

const FORBIDDEN_SOVIET_TOKENS = [
  "Soviet",
  "SSR",
  "URSR",
  "GOSPLAN",
  "СССР",
  "УРСР",
  "РСФСР",
  "RSFSR",
  "Council of Ministers",
  "Supreme Soviet",
  "Plenum",
];

describe("RU and UKR 2027 modern identities", () => {
  it("strips Soviet leftovers in 2027-default while keeping base Cold War identities intact", () => {
    for (const countryId of ["RU", "UKR"] as const) {
      const serialized = JSON.stringify({
        national: getNationalIdentity(countryId, "2027-default"),
        treasury: getTreasuryIdentity(countryId, "2027-default"),
        executive: getExecutiveIdentity(countryId, "2027-default"),
        policy: getPolicyIdentity(countryId, "2027-default"),
        seal: getExecutiveSeal(countryId, "2027-default"),
        surface: getExecutiveSurface(countryId, "2027-default"),
      });
      for (const token of FORBIDDEN_SOVIET_TOKENS) {
        expect(serialized, `${countryId} 2027 contains ${token}`).not.toContain(token);
      }
      expect(getExecutiveSurface(countryId, "2027-default").clock.kind).toBe("election");
    }

    expect(getNationalIdentity("RU").ministry).toBe("GOSPLAN");
    expect(getNationalIdentity("UKR").registry).toContain("Ukrainian SSR");
    expect(getExecutiveSurface("RU").clock.kind).toBe("plenum");
    expect(getExecutiveSurface("UKR").clock.kind).toBe("plenum");
  });
});

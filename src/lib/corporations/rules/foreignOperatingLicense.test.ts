import { describe, expect, it } from "vitest";
import {
  computeCompanyBanInfamyDelta,
  evaluateLicenseBreaches,
  isLicenseBlockingEntry,
  LICENSE_REVOCATION_FREEZE_TURNS,
  LICENSE_REVOCATION_REENTRY_BAN_TURNS,
  revokeOperatingLicense,
  suspendOperatingLicense,
} from "./foreignOperatingLicense";

describe("foreignOperatingLicense", () => {
  it("clamps suspensions to 12-24 turns and sets 12/48 revocation windows", () => {
    const active = { status: "active" as const, conditions: {} };
    const suspended = suspendOperatingLicense(active, 100, 6);
    expect(suspended.suspendedUntilTurn).toBe(112);
    expect(isLicenseBlockingEntry(suspended, 111)).toBe(true);
    expect(isLicenseBlockingEntry(suspended, 112)).toBe(false);

    const revoked = revokeOperatingLicense(active, 100);
    expect(revoked.freezeEndsTurn).toBe(100 + LICENSE_REVOCATION_FREEZE_TURNS);
    expect(revoked.reentryBanUntilTurn).toBe(100 + LICENSE_REVOCATION_REENTRY_BAN_TURNS);
    expect(isLicenseBlockingEntry(revoked, 147)).toBe(true);
    expect(isLicenseBlockingEntry(revoked, 148)).toBe(false);
  });

  it("reports breaches across market share, reinvestment, wage floor, and disclosure", () => {
    expect(
      evaluateLicenseBreaches(
        {
          marketShareCapPct: 30,
          reinvestmentFloorPct: 15,
          minimumWageFloor: 20,
          requireFinancialDisclosure: true,
        },
        {
          marketSharePct: 35,
          reinvestmentPct: 10,
          sectorWage: 18,
          disclosesFinancials: false,
        }
      )
    ).toEqual([
      "market_share_cap",
      "reinvestment_floor",
      "minimum_wage_floor",
      "financial_disclosure",
    ]);
  });

  it("prices infamy differently for national-security vs commercial company bans", () => {
    const natSecForeign = computeCompanyBanInfamyDelta({
      justification: "national_security",
      targetIsForeign: true,
      targetEthicsScore: 30,
    });
    const commercialClean = computeCompanyBanInfamyDelta({
      justification: "commercial",
      targetIsForeign: false,
      targetEthicsScore: 85,
      enactedByStateLevel: true,
    });
    expect(natSecForeign).toBe(0);
    expect(commercialClean).toBe(9);
  });
});

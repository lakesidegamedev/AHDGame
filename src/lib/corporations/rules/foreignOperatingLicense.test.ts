import { describe, expect, it } from "vitest";
import {
  computeCompanyBanInfamyDelta,
  licenceCapacityPhases,
  licenceExpiryTurn,
  supportedJustification,
} from "./foreignOperatingLicense";

const none = { atWar: false, embargoed: false, antitrustRecord: false };

describe("licence actions", () => {
  it("leaves running sites alone under a plain restriction", () => {
    expect(licenceCapacityPhases("restrict", 100)).toEqual([]);
    expect(licenceExpiryTurn("restrict", 100)).toBeUndefined();
  });

  it("halves capacity for 24 turns when suspended", () => {
    expect(licenceCapacityPhases("suspend", 100)).toEqual([
      { capacityPercent: 50, startsTurn: 101, expiresTurn: 125 },
    ]);
  });

  it("gives a revoked company 12 turns of notice before its sites go idle", () => {
    expect(licenceCapacityPhases("revoke", 100)).toEqual([
      { capacityPercent: 50, startsTurn: 101, expiresTurn: 113 },
      { capacityPercent: 0, startsTurn: 113, expiresTurn: 149 },
    ]);
    expect(licenceExpiryTurn("revoke", 100)).toBe(149);
  });
});

describe("ban justification", () => {
  it("treats a claim with nothing behind it as commercial", () => {
    expect(supportedJustification("national_security", none)).toBe("commercial");
    expect(supportedJustification("sanctions", { ...none, atWar: true })).toBe("commercial");
    expect(supportedJustification("national_security", { ...none, atWar: true })).toBe(
      "national_security"
    );
    expect(supportedJustification("sanctions", { ...none, embargoed: true })).toBe("sanctions");
    expect(supportedJustification("antitrust", { ...none, antitrustRecord: true })).toBe(
      "antitrust"
    );
  });

  it("charges more for banning a clean company than a predatory one", () => {
    const at = (targetEthicsScore: number) =>
      computeCompanyBanInfamyDelta({ justification: "commercial", targetEthicsScore });
    expect([at(30), at(60), at(90)]).toEqual([5, 6, 8]);
    expect(
      computeCompanyBanInfamyDelta({ justification: "antitrust", targetEthicsScore: 20 })
    ).toBe(0);
  });
});

import { describe, expect, it } from "vitest";
import { computePartySwitchBacklash, ideologicalDistance } from "./partySwitchBacklash";

describe("partySwitchBacklash", () => {
  it("exempts independents, post-reset free moves, and staff overrides", () => {
    expect(
      computePartySwitchBacklash({
        oldPartyId: "independent",
        newPartyId: "1",
        holdsOffice: true,
      }).reason
    ).toBe("exempt");
    expect(
      computePartySwitchBacklash({
        oldPartyId: "1",
        newPartyId: "2",
        holdsOffice: true,
        consumeFreePartyMove: true,
      }).favorabilityDelta
    ).toBe(0);
    expect(
      computePartySwitchBacklash({
        oldPartyId: "1",
        newPartyId: "2",
        holdsOffice: false,
        isStaffOverride: true,
      }).infamyDelta
    ).toBe(0);
  });

  it("scales penalties by ideological distance and officeholder defection", () => {
    expect(
      ideologicalDistance(
        { economicPosition: -3, socialPosition: -2 },
        { economicPosition: 3, socialPosition: 2 }
      )
    ).toBeCloseTo(7.21, 2);

    const adjacent = computePartySwitchBacklash({
      oldPartyId: "1",
      newPartyId: "2",
      oldPartyPos: { economicPosition: -2, socialPosition: -1 },
      newPartyPos: { economicPosition: -1, socialPosition: -1 },
      holdsOffice: false,
    });
    const crossing = computePartySwitchBacklash({
      oldPartyId: "1",
      newPartyId: "2",
      oldPartyPos: { economicPosition: -4, socialPosition: -3 },
      newPartyPos: { economicPosition: 4, socialPosition: 3 },
      holdsOffice: false,
    });
    const defection = computePartySwitchBacklash({
      oldPartyId: "1",
      newPartyId: "2",
      oldPartyPos: { economicPosition: -4, socialPosition: -3 },
      newPartyPos: { economicPosition: 4, socialPosition: 3 },
      holdsOffice: true,
    });

    expect(adjacent.reason).toBe("adjacent_switch");
    expect(crossing.reason).toBe("crossing_aisle");
    expect(defection.reason).toBe("officeholder_defection");
    expect(crossing.favorabilityDelta).toBeLessThan(adjacent.favorabilityDelta);
    expect(defection.favorabilityDelta).toBeLessThan(crossing.favorabilityDelta);
    expect(defection.infamyDelta).toBeGreaterThan(crossing.infamyDelta);
    expect(defection.politicalInfluenceDelta).toBeLessThan(0);
  });
});

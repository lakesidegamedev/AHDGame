import { describe, expect, it } from "vitest";
import {
  isInOrganizationEarlyWindow,
  ORGANIZATION_EARLY_CAP_END_TURN,
  ORGANIZATION_EARLY_WINDOW_NATIONAL_CLICK_CAP,
  organizationEarlyNationalCapRefusal,
  organizationOpeningRefusal,
} from "./organizationOpening";

describe("common party organization opening", () => {
  it("opens immediately from turn 1 with no 48-turn wait", () => {
    expect(organizationOpeningRefusal(1)).toBeUndefined();
    expect(organizationOpeningRefusal(48)).toBeUndefined();
    expect(organizationOpeningRefusal(49)).toBeUndefined();
  });

  it("does not block party organization during founding elections", () => {
    expect(organizationOpeningRefusal(1, true)).toBeUndefined();
    expect(organizationOpeningRefusal(100, true)).toBeUndefined();
    expect(organizationOpeningRefusal(100, false)).toBeUndefined();
  });

  it("disables the early-iteration waiting window when cap end turn is 0", () => {
    expect(isInOrganizationEarlyWindow(1)).toBe(false);
    expect(isInOrganizationEarlyWindow(49)).toBe(false);
    expect(isInOrganizationEarlyWindow(72)).toBe(false);
    expect(
      organizationEarlyNationalCapRefusal({
        currentTurn: 1,
        scope: "national-targeted",
        pendingDefaultChairElection: true,
        nationalBuildsThisTurn: 10,
      })
    ).toBeUndefined();
  });
});

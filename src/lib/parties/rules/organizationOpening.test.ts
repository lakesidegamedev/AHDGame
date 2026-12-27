import { describe, expect, it } from "vitest";
import {
  isInOrganizationEarlyWindow,
  ORGANIZATION_EARLY_CAP_END_TURN,
  ORGANIZATION_EARLY_WINDOW_NATIONAL_CLICK_CAP,
  organizationEarlyNationalCapRefusal,
  organizationOpeningRefusal,
} from "./organizationOpening";

describe("common party organization opening", () => {
  it("opens on the same initial turn in worlds without founding elections", () => {
    expect(organizationOpeningRefusal(1)).toMatch(/turn 49/);
    expect(organizationOpeningRefusal(48)).toMatch(/turn 49/);
    expect(organizationOpeningRefusal(49)).toBeUndefined();
  });

  it("waits for founding elections when they run beyond the initial delay", () => {
    expect(organizationOpeningRefusal(100, true)).toMatch(/founding elections/);
    expect(organizationOpeningRefusal(100, false)).toBeUndefined();
  });

  it("tracks the early-iteration fairness window from turn 49 through turn 72", () => {
    expect(isInOrganizationEarlyWindow(48)).toBe(false);
    expect(isInOrganizationEarlyWindow(49)).toBe(true);
    expect(isInOrganizationEarlyWindow(ORGANIZATION_EARLY_CAP_END_TURN)).toBe(true);
    expect(isInOrganizationEarlyWindow(ORGANIZATION_EARLY_CAP_END_TURN + 1)).toBe(false);
  });

  it("pauses national org building during turns 49-72 while default parties finish founding chair elections", () => {
    const refusal = organizationEarlyNationalCapRefusal({
      currentTurn: 50,
      scope: "national-targeted",
      pendingDefaultChairElection: true,
      nationalBuildsThisTurn: 0,
    });
    expect(refusal).toContain("founding national chair elections");

    expect(
      organizationEarlyNationalCapRefusal({
        currentTurn: 50,
        scope: "state",
        pendingDefaultChairElection: true,
        nationalBuildsThisTurn: 10,
      })
    ).toBeUndefined();
  });

  it("caps national-pool org builds per turn during the early-iteration window and lifts after turn 72", () => {
    expect(
      organizationEarlyNationalCapRefusal({
        currentTurn: 60,
        scope: "national-targeted",
        pendingDefaultChairElection: false,
        nationalBuildsThisTurn: ORGANIZATION_EARLY_WINDOW_NATIONAL_CLICK_CAP - 1,
      })
    ).toBeUndefined();

    const capped = organizationEarlyNationalCapRefusal({
      currentTurn: 60,
      scope: "national-targeted",
      pendingDefaultChairElection: false,
      nationalBuildsThisTurn: ORGANIZATION_EARLY_WINDOW_NATIONAL_CLICK_CAP,
    });
    expect(capped).toContain("Early-iteration fairness cap");
    expect(capped).toContain("turn 72");

    expect(
      organizationEarlyNationalCapRefusal({
        currentTurn: 73,
        scope: "national-targeted",
        pendingDefaultChairElection: true,
        nationalBuildsThisTurn: 10,
      })
    ).toBeUndefined();
  });
});

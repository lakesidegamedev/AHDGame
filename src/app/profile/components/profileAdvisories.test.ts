import { describe, expect, it } from "vitest";
import { buildProfileAdvisories } from "./profileAdvisories";

const healthy = {
  actions: 24,
  actionHoarding: false,
  infamy: 8.5,
  favorability: 58.2,
  hasParty: true,
  partiesHref: "/country/us/parties",
};

describe("buildProfileAdvisories", () => {
  it("returns no advisories in a healthy state", () => {
    expect(buildProfileAdvisories(healthy)).toEqual([]);
  });

  it("emits AP hoarding advisory when actionHoarding is true", () => {
    const items = buildProfileAdvisories({ ...healthy, actions: 120, actionHoarding: true });
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("action-hoarding");
    expect(items[0].summary).toContain("120 AP");
    expect(items[0].detail).toContain("Optional:");
    expect(items[0].href).toBe("/actions");
  });

  it("emits infamy advisory at 25.0 or above", () => {
    expect(buildProfileAdvisories({ ...healthy, infamy: 24.9 })).toEqual([]);
    const items = buildProfileAdvisories({ ...healthy, infamy: 25.0 });
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("elevated-infamy");
    expect(items[0].summary).toContain("25.0");
  });

  it("emits low favorability advisory below 40%", () => {
    expect(buildProfileAdvisories({ ...healthy, favorability: 40 })).toEqual([]);
    const items = buildProfileAdvisories({ ...healthy, favorability: 34.6 });
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("low-favorability");
    expect(items[0].summary).toContain("34.6%");
  });

  it("emits all three signals together when all thresholds trigger", () => {
    const items = buildProfileAdvisories({
      ...healthy,
      actions: 145,
      actionHoarding: true,
      infamy: 42.3,
      favorability: 28.4,
    });
    expect(items.map((item) => item.id)).toEqual([
      "action-hoarding",
      "elevated-infamy",
      "low-favorability",
    ]);
  });
});

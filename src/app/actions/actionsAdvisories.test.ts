import { describe, expect, it } from "vitest";
import { buildActionsAdvisories } from "./actionsAdvisories";

const healthy = {
  actions: 20,
  hoardingThreshold: 100,
  infamy: 5,
  campaignFunds: 5000,
  lowestPaidActionCost: 500,
};

describe("buildActionsAdvisories", () => {
  it("returns no advisories when resources are healthy", () => {
    expect(buildActionsAdvisories(healthy)).toEqual([]);
  });

  it("emits AP hoarding advisory only above the threshold", () => {
    expect(buildActionsAdvisories({ ...healthy, actions: 100 })).toEqual([]);
    const items = buildActionsAdvisories({ ...healthy, actions: 118 });
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("actions-hoarding");
    expect(items[0].summary).toContain("118 AP");
  });

  it("emits infamy advisory at 25.0 or above", () => {
    expect(buildActionsAdvisories({ ...healthy, infamy: 24.9 })).toEqual([]);
    const items = buildActionsAdvisories({ ...healthy, infamy: 31.4 });
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("actions-infamy");
    expect(items[0].summary).toContain("31.4");
  });

  it("emits low funds advisory when funds are below the cheapest paid operation and player has AP", () => {
    expect(buildActionsAdvisories({ ...healthy, campaignFunds: 499, actions: 0 })).toEqual([]);
    expect(buildActionsAdvisories({ ...healthy, campaignFunds: 500, actions: 3 })).toEqual([]);
    const items = buildActionsAdvisories({ ...healthy, campaignFunds: 200, actions: 4 });
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("actions-low-funds");
    expect(items[0].tone).toBe("info");
  });
});

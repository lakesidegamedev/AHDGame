import { describe, expect, it, vi } from "vitest";
import { buildGovernorAdvisories } from "./governorAdvisories";

describe("buildGovernorAdvisories", () => {
  it("returns no advisories for public viewers", () => {
    expect(
      buildGovernorAdvisories({
        viewerCanManage: false,
        awaitingAssentCount: 3,
        gubernatorialActions: 10,
        actionCap: 10,
        onOpenLegislation: () => {},
        onOpenOrders: () => {},
      })
    ).toEqual([]);
  });

  it("returns no advisories when office state is clear", () => {
    expect(
      buildGovernorAdvisories({
        viewerCanManage: true,
        awaitingAssentCount: 0,
        gubernatorialActions: 4,
        actionCap: 10,
        onOpenLegislation: () => {},
        onOpenOrders: () => {},
      })
    ).toEqual([]);
  });

  it("emits assent and AP cap signals with working section callbacks", () => {
    const onOpenLegislation = vi.fn();
    const onOpenOrders = vi.fn();
    const items = buildGovernorAdvisories({
      viewerCanManage: true,
      awaitingAssentCount: 2,
      gubernatorialActions: 10,
      actionCap: 10,
      onOpenLegislation,
      onOpenOrders,
    });
    expect(items.map((item) => item.id)).toEqual(["governor-assent", "governor-ap-cap"]);
    expect(items[0].summary).toContain("2 bills await");
    expect(items[1].summary).toContain("10/10");
    items[0].onAction?.();
    items[1].onAction?.();
    expect(onOpenLegislation).toHaveBeenCalledTimes(1);
    expect(onOpenOrders).toHaveBeenCalledTimes(1);
  });
});

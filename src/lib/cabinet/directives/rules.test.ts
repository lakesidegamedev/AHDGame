import { describe, expect, it } from "vitest";
import type { CabinetPositionMechanics } from "@/lib/constants/cabinetMechanicsTypes";
import { directiveActionChanged, isDirectiveActionEffective, validDirectiveAction } from "./rules";

const option = (id: string) => ({ id, label: id, description: "", effects: {} });
const tier = {
  name: "Policy",
  description: "",
  options: [option("low"), option("high")],
  defaultTier: "low",
};
const mechanics: CabinetPositionMechanics = {
  positionId: "minister",
  department: "Ministry",
  nationalMetrics: [],
  regionalMetrics: [],
  tierSetting: tier,
  tierSettings: [{ ...tier, key: "other" }],
  regionalTarget: { name: "Focus", description: "", effects: {} },
};

describe("cabinet directive actions", () => {
  it("only accepts portfolio levers and local regions", () => {
    expect(validDirectiveAction({ kind: "tier", value: "high" }, mechanics, ["A"])).toBe(true);
    expect(
      validDirectiveAction({ kind: "keyedTier", key: "missing", value: "high" }, mechanics, ["A"])
    ).toBe(false);
    expect(validDirectiveAction({ kind: "region", value: "B" }, mechanics, ["A"])).toBe(false);
  });
  it("completes only for a matching actual change including configured defaults", () => {
    expect(
      directiveActionChanged(
        { kind: "tier", value: "low" },
        null,
        { tierSetting: "low" },
        mechanics
      )
    ).toBe(false);
    expect(
      directiveActionChanged(
        { kind: "tier", value: "high" },
        null,
        { tierSetting: "high" },
        mechanics
      )
    ).toBe(true);
    expect(
      directiveActionChanged(
        { kind: "keyedTier", key: "other", value: "high" },
        null,
        { tierSettings: { other: "high" } },
        mechanics
      )
    ).toBe(true);
    expect(
      directiveActionChanged(
        { kind: "region", value: "A" },
        { targetRegionId: "A" },
        { targetRegionId: "A" },
        mechanics
      )
    ).toBe(false);
    expect(
      directiveActionChanged(
        { kind: "region", value: "A" },
        null,
        { targetRegionId: "B" },
        mechanics
      )
    ).toBe(false);
  });
  it("recognizes effective defaults and an unset regional focus", () => {
    expect(isDirectiveActionEffective({ kind: "tier", value: "low" }, null, mechanics)).toBe(true);
    expect(
      isDirectiveActionEffective({ kind: "keyedTier", key: "other", value: "low" }, null, mechanics)
    ).toBe(true);
    expect(isDirectiveActionEffective({ kind: "region", value: null }, null, mechanics)).toBe(true);
  });
});

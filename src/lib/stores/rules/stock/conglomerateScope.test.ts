import { describe, expect, it } from "vitest";
import {
  conglomerateScopeByCorp,
  conglomerateScopeEffect,
  isConglomerateScopeEnabled,
  MAX_SCOPE_SURCHARGE,
} from "./conglomerateScope";

describe("isConglomerateScopeEnabled", () => {
  it("honors the explicit stage independently of stock-holding retail", () => {
    expect(isConglomerateScopeEnabled({ conglomerateScopeStage: 0, retailV2Enabled: true })).toBe(
      false
    );
    expect(isConglomerateScopeEnabled({ conglomerateScopeStage: 1, retailV2Enabled: false })).toBe(
      true
    );
  });

  it("preserves the retail switch for worlds without a configured stage", () => {
    expect(isConglomerateScopeEnabled({ retailV2Enabled: true })).toBe(true);
    expect(isConglomerateScopeEnabled({ retailV2Enabled: false })).toBe(false);
    expect(isConglomerateScopeEnabled(undefined)).toBe(false);
  });
});

describe("conglomerateScopeEffect", () => {
  it("rewards a pure single-sector specialist and leaves a 2-sector focus neutral", () => {
    const single = conglomerateScopeEffect(1);
    const pair = conglomerateScopeEffect(2);
    expect(single.runningCostDelta).toBeLessThan(0);
    expect(single.runningCostMultiplier).toBeLessThan(1);
    expect(pair.offFocusSectorTypes).toBe(0);
    expect(pair.runningCostDelta).toBe(0);
    expect(pair.runningCostMultiplier).toBe(1);
  });

  it("charges a rising scope surcharge for each distinct off-focus sector up to the ceiling", () => {
    const four = conglomerateScopeEffect(4);
    const ten = conglomerateScopeEffect(10);
    const twenty = conglomerateScopeEffect(20);
    expect(four.offFocusSectorTypes).toBe(2);
    expect(four.runningCostDelta).toBeGreaterThan(0);
    expect(ten.runningCostDelta).toBeGreaterThan(four.runningCostDelta);
    expect(twenty.runningCostDelta).toBeCloseTo(MAX_SCOPE_SURCHARGE);
  });

  it("counts distinct active sector types per corporation and ignores mothballed sites", () => {
    const map = conglomerateScopeByCorp(
      new Map([
        [
          "c1",
          [
            { sectorType: "retail" },
            { sectorType: "retail" },
            { sectorType: "manufacturing", mothballed: true },
          ],
        ],
        [
          "c2",
          [
            { sectorType: "retail" },
            { sectorType: "logistics" },
            { sectorType: "manufacturing" },
            { sectorType: "agriculture" },
          ],
        ],
      ])
    );
    expect(map.get("c1")?.distinctSectorTypes).toBe(1);
    expect(map.get("c1")?.runningCostMultiplier).toBeCloseTo(0.88);
    expect(map.get("c2")?.distinctSectorTypes).toBe(4);
    expect(map.get("c2")?.runningCostMultiplier).toBeCloseTo(1.09);
  });
});

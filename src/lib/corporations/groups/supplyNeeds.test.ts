import { describe, expect, it } from "vitest";
import { buildGroupSupplyNeedsByRoot, groupNeedForLane, groupNeedForSector } from "./supplyNeeds";

const membership = {
  membersByRootId: new Map([["root", ["member-a", "member-b"]]]),
};

describe("group supply needs", () => {
  it("sums member input receipts by commodity and ignores outside sectors", () => {
    const needs = buildGroupSupplyNeedsByRoot(membership, [
      {
        corporationId: "member-a",
        producerSettlement: {
          inputReceipts: [
            { commodity: "steel", neededUnits: 100, missingUnits: 40 },
            { commodity: "energy", neededUnits: 50, missingUnits: 0 },
          ],
        },
      },
      {
        corporationId: { toString: () => "member-b" },
        producerSettlement: {
          inputReceipts: [
            { commodity: "steel", neededUnits: 30, missingUnits: 10 },
            { commodity: "software", neededUnits: 0, missingUnits: 5 },
          ],
        },
      },
      {
        corporationId: "outsider",
        producerSettlement: {
          inputReceipts: [{ commodity: "steel", neededUnits: 999, missingUnits: 999 }],
        },
      },
    ]);
    expect(needs.get("root")?.get("steel")).toEqual({ neededUnits: 130, missingUnits: 50 });
    expect(needs.get("root")?.get("energy")).toEqual({ neededUnits: 50, missingUnits: 0 });
    expect(needs.get("root")?.has("software")).toBe(false);
    expect(needs.get("other")).toBeUndefined();
  });

  it("reads the need from a sector's outputs and from a standard lane", () => {
    const needs = new Map([["steel", { neededUnits: 130, missingUnits: 50 }]]);
    const sector = {
      sectorType: "manufacturing" as const,
      strategyId: null,
      transitionFromStrategyId: null,
      transitionStartTurn: null,
    };
    expect(groupNeedForSector(sector, needs, 12)).toEqual({ neededUnits: 130, missingUnits: 50 });
    expect(groupNeedForLane("manufacturing", needs, 12).missingUnits).toBeGreaterThan(0);
    expect(groupNeedForLane("healthcare", needs, 12)).toEqual({ neededUnits: 0, missingUnits: 0 });
  });
});

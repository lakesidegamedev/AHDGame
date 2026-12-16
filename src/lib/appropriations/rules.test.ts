import { describe, expect, it } from "vitest";
import {
  fiscalPeriod,
  grantSupply,
  renewalPercent,
  supplyPercent,
  supplyStatus,
  validateSupplyPlan,
  type SupplyPlan,
} from "./rules";
import { automaticSupply } from "./rules/automaticSupply";
const fiscal = 40;
const annual = (periodStart: number, percent = 100): SupplyPlan => ({
  periodStart,
  kind: "annual",
  lines: [{ programId: "clinic", percent }],
});
const temporary = (periodStart: number): SupplyPlan => ({
  periodStart,
  kind: "continuation",
  lines: [],
});
const programs = [
  { programId: "clinic", protected: false },
  { programId: "pension", protected: true },
];
describe("legislative supply by fiscal period", () => {
  it("protects the first vote and carries enacted cuts, zeroes and increases across late votes", () => {
    const opening = { revision: 0, grants: [], carryForwardOnLapse: true };
    expect(supplyStatus(opening, 40, 3, fiscal)).toMatchObject({
      status: "continuation",
      fundedThrough: null,
    });
    expect(supplyPercent(opening, 40, 3, fiscal, "clinic", false)).toBe(100);
    for (const percent of [0, 60, 125]) {
      const voted = grantSupply(opening, annual(40, percent), 48, fiscal, "vote");
      expect(voted.carryForwardOnLapse).toBe(true);
      expect(supplyPercent(voted, 47, 3, fiscal, "clinic", false)).toBe(100);
      expect(supplyPercent(voted, 88, 3, fiscal, "clinic", false)).toBe(percent);
      expect(supplyPercent(voted, 188, 3, fiscal, "clinic", false)).toBe(percent);
      expect(supplyPercent(voted, 188, 3, fiscal, "pension", true)).toBe(100);
    }
  });
  it("keeps the first partial year funded and expires exactly on its deadline", () => {
    expect(fiscalPeriod(1, 40)).toEqual({ periodStart: 1, nextPeriodStart: 40 });
    expect(fiscalPeriod(40, 40)).toEqual({ periodStart: 40, nextPeriodStart: 88 });
    expect(supplyStatus(undefined, 39, 3, fiscal).status).toBe("opening");
    expect(supplyStatus(undefined, 40, 3, fiscal).status).toBe("shutdown");
    expect(supplyPercent(undefined, 400, null, fiscal, "clinic", false)).toBe(100);
    expect(supplyPercent(undefined, 40, 3, fiscal, "pension", true)).toBe(100);
    expect(supplyPercent(undefined, 40, 3, fiscal, "clinic", false)).toBe(0);
  });
  it("limits a continuing resolution to four prospective turns and the fiscal boundary", () => {
    const bridge = grantSupply(undefined, temporary(40), 45, fiscal, "cr");
    expect([44, 45, 48, 49].map((t) => supplyStatus(bridge, t, 1, fiscal).status)).toEqual([
      "shutdown",
      "continuation",
      "continuation",
      "shutdown",
    ]);
    const late = grantSupply(bridge, temporary(40), 87, fiscal, "second-cr");
    expect(supplyStatus(late, 87, 1, fiscal).fundedThrough).toBe(87);
    expect(supplyStatus(late, 88, 1, fiscal).status).toBe("shutdown");
  });
  it("renews the enacted settings after a lapse and preserves a pre-enacted next year", () => {
    const before = grantSupply(undefined, annual(40, 125), 39, fiscal, "a");
    expect(supplyPercent(before, 39, 1, fiscal, "clinic", false)).toBe(100);
    const future = grantSupply(before, annual(88, 60), 50, fiscal, "b");
    const midyear = grantSupply(future, annual(40, 0), 52, fiscal, "c");
    expect(
      [51, 52, 87, 88, 136].map((t) => supplyPercent(midyear, t, 1, fiscal, "clinic", false))
    ).toEqual([125, 0, 0, 60, 0]);
    expect(renewalPercent(midyear, 136, 138, "clinic", false)).toBe(60);
    const reopened = grantSupply(
      midyear,
      { periodStart: 136, kind: "annual", lines: [] },
      140,
      fiscal,
      "d"
    );
    expect(supplyPercent(reopened, 139, 1, fiscal, "clinic", false)).toBe(0);
    expect(supplyPercent(reopened, 140, 1, fiscal, "clinic", false)).toBe(60);
    expect(
      grantSupply(reopened, { periodStart: 136, kind: "annual", lines: [] }, 140, fiscal, "d")
    ).toBe(reopened);
  });
  it("preserves a full appropriation if a short bridge is signed after it", () => {
    const state = grantSupply(
      grantSupply(undefined, annual(40, 175), 39, fiscal, "a"),
      temporary(40),
      55,
      fiscal,
      "b"
    );
    expect(supplyStatus(state, 86, 1, fiscal)).toMatchObject({
      status: "funded",
      fundedThrough: 87,
    });
    expect(supplyPercent(state, 86, 1, fiscal, "clinic", false)).toBe(175);
  });
  it("rejects past/far-future periods, invalid amounts, duplicates, foreign or protected and CR edits", () => {
    const invalid: SupplyPlan[] = [
      annual(1),
      annual(136),
      annual(40, -1),
      annual(40, 201),
      annual(40, 0.5),
      { ...annual(40), lines: [...annual(40).lines, ...annual(40).lines] },
      { ...annual(40), lines: [{ programId: "pension", percent: 100 }] },
      { ...annual(40), lines: [{ programId: "elsewhere", percent: 150 }] },
      { ...annual(40), kind: "continuation" },
    ];
    for (const plan of invalid)
      expect(validateSupplyPlan(plan, 40, 1, fiscal, programs)).toBeTruthy();
    for (const plan of [annual(40, 0), annual(88, 200), temporary(40)])
      expect(validateSupplyPlan(plan, 40, 1, fiscal, programs)).toBeNull();
  });
  it("keeps autonomous governments operational over hundreds of turns without renewing a human government", () => {
    let state;
    const base = {
      activation: 1,
      fiscalStart: fiscal,
      humanGovernment: false,
      eligible: true,
      jurisdiction: "one",
      pendingPeriods: new Set<number>(),
    };
    for (let turn = 1; turn <= 500; turn++) {
      state = automaticSupply({ ...base, turn, state });
      expect(supplyPercent(state, turn, 1, fiscal, "clinic", false)).toBe(100);
      expect(automaticSupply({ ...base, turn, state })).toBe(state);
    }
    expect(state!.grants.length).toBeLessThan(5);
    expect(automaticSupply({ ...base, turn: 39, humanGovernment: true })).toBeUndefined();
    expect(automaticSupply({ ...base, turn: 39, pendingPeriods: new Set([40]) })).toBeUndefined();
  });
});

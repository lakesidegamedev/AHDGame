import { describe, expect, it } from "vitest";
import { TABLE_NAMES } from "../gameTables";
import { flatten } from "./flattenRules";
import { casesOf, compareReactions, reactionOf } from "./ruleTestRules";
import { CHECKS } from "./scanChecks";

describe("the scanner's checks", () => {
  it("have their own names and only ever read", () => {
    expect(new Set(CHECKS.map((check) => check.id)).size).toBe(CHECKS.length);
    for (const check of CHECKS) {
      const start = check.sql.trimStart();
      expect(start.startsWith("SELECT") || start.startsWith("WITH"), check.id).toBe(true);
    }
  });
});

describe("the loaded tables", () => {
  it("never include accounts, messages or how anyone voted", () => {
    for (const name of ["users", "accounts", "messages", "ballots", "votes", "directMessages"])
      expect(TABLE_NAMES).not.toContain(name);
  });
});

describe("flatten", () => {
  it("lists figures that are not numbers", () => {
    const { broken } = flatten({ _id: "a", money: { cash: NaN, debt: 4 } });
    expect(broken).toHaveLength(1);
  });
});

describe("rule shocks", () => {
  it("halves, doubles and multiplies by ten every input that is not carried", () => {
    const cases = casesOf({ calm: { prices: 4, before: 2, calmName: "x" }, carry: { before: "" } });
    expect(cases.map((row) => row.value)).toEqual([2, 8, 40]);
  });
  it("warns when one version reacts far more than the other", () => {
    const calm = [2, 2, 2, 2];
    const mild = reactionOf(calm, [2, 3, 2, 2], 1);
    const wild = reactionOf(calm, [2, 50, 2, 2], 1);
    expect(compareReactions(wild, mild).length).toBeGreaterThan(0);
    expect(compareReactions(mild, mild)).toEqual([]);
  });
});

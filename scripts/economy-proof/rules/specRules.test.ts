import { describe, expect, it } from "vitest";
import { DEFAULT_GUARDS, judgeProof } from "./proofRules";
import { renderReport } from "./reportRules";
import { withDerived } from "./derivedRules";
import { laneCount, parseWorld, planArms, proofSpecSchema, worldDatabase } from "./specRules";

const base = {
  question: "Does the new price rule cut losing plants?",
  proposedRef: "feature",
  claims: [{ metric: "share.losing", direction: "down", atLeast: 0.02 }],
};

describe("proofSpecSchema", () => {
  it("covers the live world and a fresh seed unless told otherwise", () => {
    const spec = proofSpecSchema.parse(base);
    expect(spec.worlds).toEqual(["live", "2027-default"]);
    expect(spec.repeats).toBeGreaterThanOrEqual(2);
  });

  it("needs a change, a claim and a known kind of figure", () => {
    expect(proofSpecSchema.safeParse({ ...base, proposedRef: undefined }).success).toBe(false);
    expect(proofSpecSchema.safeParse({ ...base, claims: [] }).success).toBe(false);
    expect(
      proofSpecSchema.safeParse({ ...base, claims: [{ ...base.claims[0], metric: "gdp" }] }).success
    ).toBe(false);
  });

  it("refuses a single run, which could not measure its own noise", () => {
    expect(proofSpecSchema.safeParse({ ...base, repeats: 1 }).success).toBe(false);
  });
});

describe("planArms", () => {
  it("treats both sides alike", () => {
    const arms = planArms(proofSpecSchema.parse(base));
    const nudges = (side: string) => arms.filter((a) => a.side === side).map((a) => a.nudge);
    expect(nudges("current")).toEqual(nudges("proposed"));
    expect(arms).toHaveLength(12);
  });
});

describe("laneCount", () => {
  it("is held back by memory first, then by cores, and never exceeds four", () => {
    expect(laneCount(12, 12, 0)).toBe(1);
    expect(laneCount(26, 12, 14)).toBe(2);
    expect(laneCount(200, 64, 0)).toBe(4);
  });
});

describe("parseWorld", () => {
  it("reads live, fresh, condensed and aged worlds", () => {
    expect(parseWorld("live")).toMatchObject({ preset: null, age: 0 });
    expect(parseWorld("2027-default")).toMatchObject({ preset: "2027-default", age: 0 });
    expect(parseWorld("2027-default-rp@24")).toEqual({
      base: "2027-default-rp",
      preset: "2027-default",
      regionMode: "rp",
      age: 24,
    });
  });
  it.each([
    "live@3",
    "2027",
    "1991-default-rp",
    "2027-default@0",
    "2027-default@1.5",
    "2027-default@",
  ])("refuses %s", (name) => expect(parseWorld(name)).toBeNull());
});

describe("withDerived", () => {
  it("counts goods in shortage and averages their fill", () => {
    const { metrics } = withDerived({
      turn: 1,
      metrics: { "share.fill:food": 1, "share.fill:steel": 0.5 },
      residuals: {},
    });
    expect(metrics["share.goodsShort"]).toBe(0.5);
    expect(metrics["share.averageFill"]).toBe(0.75);
  });
});

describe("worldDatabase", () => {
  it("keeps an aged world apart from the fresh one it grew from", () => {
    const names = ["2027-default", "2027-default@24", "2027-default-rp", "2027-default-rp@24"];
    expect(new Set(names.map((name) => worldDatabase(name, "a"))).size).toBe(4);
  });

  it("keeps a changed seed apart from the old one", () => {
    expect(worldDatabase("2027-default", "a")).not.toBe(worldDatabase("2027-default", "b"));
  });
});

describe("renderReport", () => {
  it("says plainly that missing evidence is not a pass", () => {
    const spec = proofSpecSchema.parse(base);
    const verdict = judgeProof(
      [{ world: "live", current: [], proposed: [] }],
      spec.claims,
      DEFAULT_GUARDS
    );
    const report = renderReport(spec, verdict, {
      currentCommit: "a".repeat(40),
      proposedCommit: "b".repeat(40),
      worlds: [{ world: "live", turn: 5, capturedAt: "2027-01-01" }],
      failedPhases: { current: [], proposed: ["bondTurn"] },
      minutes: 9,
    });
    expect(report).toContain("NOT SHOWN");
    expect(report).toContain("not a pass");
    expect(report).toContain("bondTurn (proposed)");
  });
});

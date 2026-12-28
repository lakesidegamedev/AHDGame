import { describe, expect, it } from "vitest";
import type { MetricLawProgram } from "@/lib/resetMetrics/rules/lawDelivery";
import { withJobsLaw } from "./jobsLawEmployment";
import { advanceEmployment } from "./rules/employment";
import { jobsLawNote, jobsLawSupport } from "./rules/jobsLaw";

const regions = [
  { _id: "A", countryId: "US" as const, population: 750 },
  { _id: "B", countryId: "US" as const, population: 250 },
  { _id: "C", countryId: "UK" as const, population: 500 },
];
const program = (extra: Partial<MetricLawProgram> = {}): MetricLawProgram => ({
  _id: "p",
  country: "US",
  scope: "national",
  familyId: "L06",
  fundingAccountId: "acct",
  effectiveTurn: 1,
  choice: "far_left",
  annualAgencyAllocation: 1000,
  primaryMetricEffects: [],
  ...extra,
});
const paid = (implementationFactor: number) =>
  new Map([["p", { implementationFactor, lastSettledTurn: 100 }]]);
const support = (choice: string, extra = {}) =>
  jobsLawSupport({
    choice,
    openingChoice: undefined,
    annualAllocation: 1000,
    delivery: 1,
    effectiveTurn: 1,
    turn: 100,
    ...extra,
  });

describe("jobs law employment", () => {
  it("splits a national program by population and stays inside the country", () => {
    const out = withJobsLaw(
      new Map(),
      { programs: [program()], opening: [], settlements: paid(1) },
      regions,
      100
    );
    expect(out.get("A")?.publicEmploymentAnnual).toBeCloseTo(450);
    expect(out.get("B")?.publicEmploymentAnnual).toBeCloseTo(150);
    expect(out.get("C")?.publicEmploymentAnnual).toBe(0);
  });

  it("creates nothing while the program is unfunded", () => {
    const out = withJobsLaw(
      new Map(),
      { programs: [program()], opening: [], settlements: paid(0) },
      regions,
      100
    );
    expect(out.get("A")).toMatchObject({ matching: 0, publicEmploymentAnnual: 0 });
  });

  it("does not pay twice for the law the world opened with", () => {
    expect(support("center", { openingChoice: "center" })).toEqual({
      matching: 0,
      publicEmploymentAnnual: 0,
    });
    expect(support("far_left", { openingChoice: "center" }).publicEmploymentAnnual).toBeLessThan(
      support("far_left").publicEmploymentAnnual
    );
  });

  it("rolls a guarantee out over a year and enterprise zones in a quarter", () => {
    const full = support("far_left").publicEmploymentAnnual;
    expect(support("far_left", { turn: 24 }).publicEmploymentAnnual).toBeCloseTo(full / 2);
    expect(support("far_right", { turn: 12 })).toEqual(support("far_right"));
  });

  it("lowers unemployment for every option, the guarantee most", () => {
    const run = (choice: string | null) => {
      let previous;
      let unemployment = 8;
      for (let turn = 1; turn <= 96; turn += 1) {
        const result = advanceEmployment({
          turn,
          turnsPerYear: 48,
          laborForce: 1000,
          unemployment,
          matchingFriction: 6,
          outputGap: 0,
          medianIncome: 1,
          policy: {
            matching: 0,
            transport: 0,
            childcare: 0,
            participationBonus: 0,
            publicEmploymentAnnual: 0,
            ...(choice ? support(choice, { annualAllocation: 20, turn }) : {}),
          },
          previous,
        });
        previous = result.state;
        unemployment = result.unemployment;
      }
      return unemployment;
    };
    const none = run(null);
    expect(run("far_left")).toBeLessThan(run("far_right"));
    expect(run("far_right")).toBeLessThan(none);
  });

  it("explains each option on the law screen", () => {
    expect(jobsLawNote("far_left")).toContain("full year");
    expect(jobsLawNote("leave_to_states")).toBeNull();
  });
});

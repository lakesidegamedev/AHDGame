import { describe, expect, it } from "vitest";
import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import {
  OMNIBUS_QUICK_SET_PERCENTS,
  OMNIBUS_YEARS,
  activeSupplyGrant,
  grantSupply,
  postElectionTransitionThrough,
  recordRealizedEconomicRate,
  renewalPercent,
  staggeredOmnibusDeadline,
  supplyPercent,
  supplyStatus,
  validateSupplyPlan,
  type SupplyPlan,
} from "../rules";
import { appropriationEffectStrength } from "./effectStrength";
import { buildSupplyStatement, projectSupplyStatement } from "./statement";
import { treasuryProgramEffects } from "./treasuryProgramEffects";

const FISCAL_START = 40; // October in US calendar (turns 40, 88, 136, 184, 232, 280, 328, 376...)
const PRESIDENT_ANCHOR = 96; // End of 2028 in 2027-default; next election turn 288

describe("four-year federal omnibus rules", () => {
  it("spans four full fiscal years (192 turns) and supports early replacement", () => {
    const omnibusA: SupplyPlan = {
      kind: "omnibus",
      durationYears: OMNIBUS_YEARS,
      periodStart: 40,
      escalation: { mode: "none" },
      lines: [{ programId: "us.education.universalSchooling.primary", percent: 125 }],
    };
    const stateA = grantSupply(undefined, omnibusA, 35, FISCAL_START, "omnibus-a", {
      presidentialAnchorTurn: PRESIDENT_ANCHOR,
    });
    expect(supplyStatus(stateA, 40, 1, FISCAL_START)).toMatchObject({
      status: "funded",
      fundedThrough: 40 + 4 * TURNS_PER_YEAR - 1, // 231
    });
    expect(
      supplyPercent(stateA, 231, 1, FISCAL_START, "us.education.universalSchooling.primary", false)
    ).toBe(125);

    // New President inaugurated on turn 97 can pass an early replacement omnibus effective immediately.
    const omnibusB: SupplyPlan = {
      kind: "omnibus",
      durationYears: OMNIBUS_YEARS,
      periodStart: 88,
      escalation: { mode: "none" },
      lines: [{ programId: "us.education.universalSchooling.primary", percent: 75 }],
    };
    const stateB = grantSupply(stateA, omnibusB, 110, FISCAL_START, "omnibus-b", {
      presidentialAnchorTurn: PRESIDENT_ANCHOR,
    });
    expect(
      supplyPercent(stateB, 109, 1, FISCAL_START, "us.education.universalSchooling.primary", false)
    ).toBe(125);
    expect(
      supplyPercent(stateB, 110, 1, FISCAL_START, "us.education.universalSchooling.primary", false)
    ).toBe(75);
    expect(activeSupplyGrant(stateB, 110)?.billId).toBe("omnibus-b");
    expect(supplyStatus(stateB, 110, 1, FISCAL_START)).toMatchObject({
      status: "funded",
      fundedThrough: 88 + 4 * TURNS_PER_YEAR - 1, // 279
    });
  });

  it("bridges across presidential elections without an immediate government shutdown", () => {
    // Election 1 = turn 96; staggered Year 2 FY deadline = turn 184 (87 turns of runway).
    expect(postElectionTransitionThrough(95, FISCAL_START, PRESIDENT_ANCHOR)).toBeNull();
    expect(postElectionTransitionThrough(96, FISCAL_START, PRESIDENT_ANCHOR)).toBe(183);
    expect(postElectionTransitionThrough(183, FISCAL_START, PRESIDENT_ANCHOR)).toBe(183);
    expect(postElectionTransitionThrough(184, FISCAL_START, PRESIDENT_ANCHOR)).toBeNull();
    expect(staggeredOmnibusDeadline(97, FISCAL_START, PRESIDENT_ANCHOR)).toBe(184);

    // Case 1: Standard staggered 4-year omnibus enacted for FY starting turn 184 runs through 375,
    // which naturally spans across the next presidential election (turn 288) with 87 turns left.
    const staggered: SupplyPlan = {
      kind: "omnibus",
      durationYears: 4,
      periodStart: 184,
      escalation: { mode: "none" },
      lines: [{ programId: "parks", percent: 150 }],
    };
    const stateStaggered = grantSupply(undefined, staggered, 150, FISCAL_START, "omni-staggered", {
      presidentialAnchorTurn: PRESIDENT_ANCHOR,
    });
    expect(supplyStatus(stateStaggered, 289, 1, FISCAL_START)).toMatchObject({
      status: "funded",
      fundedThrough: 375,
    });
    expect(supplyPercent(stateStaggered, 289, 1, FISCAL_START, "parks", false)).toBe(150);

    // Case 2: Early omnibus starting turn 136 expires on turn 327 (only 39 turns after turn 288 election).
    // Post-election transition funding automatically bridges turns 328..375 at enacted rates.
    const early: SupplyPlan = {
      kind: "omnibus",
      durationYears: 4,
      periodStart: 136,
      escalation: { mode: "preset", annualPercent: 10 },
      lines: [{ programId: "parks", percent: 100 }],
    };
    const stateEarly = grantSupply(undefined, early, 130, FISCAL_START, "omni-early", {
      presidentialAnchorTurn: PRESIDENT_ANCHOR,
    });
    // Year 4 of early omnibus = 100 * 1.1^3 = 133%.
    expect(supplyStatus(stateEarly, 327, 1, FISCAL_START).status).toBe("funded");
    expect(supplyPercent(stateEarly, 327, 1, FISCAL_START, "parks", false)).toBe(133);
    // Turn 328 enters post-election transition through turn 375 (87 turns post-election) at Year 4 rate!
    expect(supplyStatus(stateEarly, 328, 1, FISCAL_START)).toMatchObject({
      status: "transition",
      fundedThrough: 375,
    });
    expect(supplyPercent(stateEarly, 328, 1, FISCAL_START, "parks", false)).toBe(133);
    // If Congress and the new President STILL fail to pass a bill by turn 376, shutdown begins.
    expect(supplyStatus(stateEarly, 376, 1, FISCAL_START)).toMatchObject({
      status: "shutdown",
      fundedThrough: null,
    });
    expect(supplyPercent(stateEarly, 376, 1, FISCAL_START, "parks", false)).toBe(0);
    // Standing/protected entitlements remain 100% even in shutdown.
    expect(supplyPercent(stateEarly, 376, 1, FISCAL_START, "social_security", true)).toBe(100);
  });

  it("applies preset annual auto-increases across Years 2 to 4 and caps at 200%", () => {
    const plan: SupplyPlan = {
      kind: "omnibus",
      durationYears: 4,
      periodStart: 40,
      escalation: { mode: "preset", annualPercent: 10 },
      lines: [
        { programId: "schools", percent: 100 },
        { programId: "transit", percent: 175 },
        { programId: "defunded", percent: 0 },
      ],
    };
    const state = grantSupply(undefined, plan, 39, FISCAL_START, "preset-omni", {
      presidentialAnchorTurn: PRESIDENT_ANCHOR,
    });
    // Year 1 (turn 40): exact slider rates
    expect(supplyPercent(state, 40, 1, FISCAL_START, "schools", false)).toBe(100);
    expect(supplyPercent(state, 40, 1, FISCAL_START, "transit", false)).toBe(175);
    expect(supplyPercent(state, 40, 1, FISCAL_START, "defunded", false)).toBe(0);
    // Year 2 (turn 88): +10%
    expect(supplyPercent(state, 88, 1, FISCAL_START, "schools", false)).toBe(110);
    expect(supplyPercent(state, 88, 1, FISCAL_START, "transit", false)).toBe(193);
    expect(supplyPercent(state, 88, 1, FISCAL_START, "defunded", false)).toBe(0);
    // Year 3 (turn 136): +10% compounded -> 121%, transit capped at 200%
    expect(supplyPercent(state, 136, 1, FISCAL_START, "schools", false)).toBe(121);
    expect(supplyPercent(state, 136, 1, FISCAL_START, "transit", false)).toBe(200);
    // Year 4 (turn 184): +10% compounded -> 133%
    expect(supplyPercent(state, 184, 1, FISCAL_START, "schools", false)).toBe(133);
    expect(renewalPercent(state, 184, 184, "schools", false)).toBe(133);
  });

  it("compounds realized GDP + inflation rates in economic auto-increase mode", () => {
    const plan: SupplyPlan = {
      kind: "omnibus",
      durationYears: 4,
      periodStart: 40,
      escalation: { mode: "economic" },
      lines: [{ programId: "schools", percent: 100 }],
    };
    let state = grantSupply(undefined, plan, 39, FISCAL_START, "econ-omni", {
      presidentialAnchorTurn: PRESIDENT_ANCHOR,
      baselineEconomicRate: 5,
    });
    // Year 1: 100%
    expect(supplyPercent(state, 40, 1, FISCAL_START, "schools", false)).toBe(100);
    // Year 2 rollover stamps realized 6.0% nominal growth (e.g., 2.5% GDP + 3.5% inflation)
    state = recordRealizedEconomicRate(state, 88, 6)!;
    expect(supplyPercent(state, 88, 1, FISCAL_START, "schools", false)).toBe(106);
    // Idempotent retry does not bump revision
    expect(recordRealizedEconomicRate(state, 88, 6)).toBe(state);
    // Year 3 rollover stamps realized 4.0% nominal growth: 100 * 1.06 * 1.04 = 110.24 -> 110%
    state = recordRealizedEconomicRate(state, 136, 4)!;
    expect(supplyPercent(state, 136, 1, FISCAL_START, "schools", false)).toBe(110);
  });

  it("scales statute and national metric effect strength as spending moves across slider presets", () => {
    expect([...OMNIBUS_QUICK_SET_PERCENTS]).toEqual([25, 50, 100, 125, 150, 175, 200]);
    const state = grantSupply(
      undefined,
      {
        kind: "omnibus",
        durationYears: 4,
        periodStart: 40,
        escalation: { mode: "preset", annualPercent: 25 },
        lines: [
          { programId: "low", percent: 25 },
          { programId: "high", percent: 150 },
        ],
      },
      40,
      FISCAL_START,
      "effects-omni"
    );
    const lines = [
      { programId: "low", category: "education", annual: 100, protected: false },
      { programId: "high", category: "healthcare", annual: 200, protected: false },
    ];
    const year1Effects = treasuryProgramEffects(lines, {
      state,
      turn: 40,
      start: 1,
      fiscalStart: FISCAL_START,
      usFederal: true,
    });
    expect(year1Effects).toEqual([
      { programId: "low", multiplier: appropriationEffectStrength(0.25) },
      { programId: "high", multiplier: appropriationEffectStrength(1.5) },
    ]);
    // In Year 2 (+25%/yr), "low" grows to 31% and "high" grows to 188%, raising national metric effect strength.
    const year2Effects = treasuryProgramEffects(lines, {
      state,
      turn: 88,
      start: 1,
      fiscalStart: FISCAL_START,
      usFederal: true,
    });
    expect(year2Effects.find((e) => e.programId === "low")!.multiplier).toBeGreaterThan(
      year1Effects.find((e) => e.programId === "low")!.multiplier
    );
    expect(year2Effects.find((e) => e.programId === "high")!.multiplier).toBeGreaterThan(
      year1Effects.find((e) => e.programId === "high")!.multiplier
    );
  });

  it("reconciles visible rows to Year 1 total and Years 1 to 4 to the four-year omnibus total", () => {
    const baseStatement = buildSupplyStatement({
      book: {
        basis: "national-budget",
        baselineTotal: 1500,
        lines: [
          {
            id: "edu",
            programId: "education",
            title: "Education",
            category: "Education",
            kind: "annual",
            source: "program",
            baselineAnnual: 200,
            fixed: false,
          },
          {
            id: "infra",
            programId: "infrastructure",
            title: "Infrastructure",
            category: "Infrastructure",
            kind: "annual",
            source: "program",
            baselineAnnual: 300,
            fixed: false,
          },
          {
            id: "social",
            programId: "social_security",
            title: "Social Security",
            category: "Benefits",
            kind: "standing",
            source: "program",
            baselineAnnual: 1000,
            fixed: true,
          },
        ],
      },
      currencyCode: "USD",
      fiscalYear: 2028,
      turn: 39,
      startTurn: 1,
      fiscalStart: FISCAL_START,
      economicEscalationRate: 5,
    });

    const projected = projectSupplyStatement(baseStatement, {
      kind: "omnibus",
      durationYears: 4,
      periodStart: 40,
      escalation: { mode: "preset", annualPercent: 10 },
      lines: [
        { programId: "education", percent: 50 },
        { programId: "infrastructure", percent: 150 },
      ],
    });

    const visibleYear1Sum = projected.lines.reduce(
      (sum, line) => sum + (line.proposedAnnual ?? 0),
      0
    );
    expect(projected.proposedTotal).toBe(visibleYear1Sum);
    expect(projected.proposedTotal).toBe(100 + 450 + 1000);
    expect(projected.multiYearSchedule?.years).toHaveLength(4);
    expect(projected.multiYearSchedule?.years[0].annualTotal).toBe(projected.proposedTotal);
    const sumOfYears = projected.multiYearSchedule!.years.reduce(
      (sum, y) => sum + (y.annualTotal ?? 0),
      0
    );
    expect(projected.multiYearSchedule?.fourYearTotal).toBe(sumOfYears);
    // Escalation grows Year 4 above Year 1, while Social Security stays fixed at 1000.
    expect(projected.multiYearSchedule!.years[3].annualTotal!).toBeGreaterThan(
      projected.multiYearSchedule!.years[0].annualTotal!
    );
    expect(projected.lines.find((l) => l.programId === "social_security")?.yearFourAnnual).toBe(
      1000
    );
    expect(projected.lines.find((l) => l.programId === "education")?.yearFourPercent).toBe(67);
    expect(projected.lines.find((l) => l.programId === "infrastructure")?.yearFourPercent).toBe(
      200
    );

    // Fractional-cent baselines must still reconcile the four displayed years to the four-year total to the penny.
    const fractionalStatement = buildSupplyStatement({
      book: {
        basis: "national-budget",
        baselineTotal: 8_969_063_663_082.607,
        lines: [
          {
            id: "base",
            programId: "education",
            title: "Education",
            category: "Education",
            kind: "annual",
            source: "program",
            baselineAnnual: 8_969_063_663_082.607,
            fixed: false,
          },
        ],
      },
      currencyCode: "USD",
      fiscalYear: 2027,
      turn: 4,
      startTurn: 1,
      fiscalStart: FISCAL_START,
    });
    const fractionalProjected = projectSupplyStatement(fractionalStatement, {
      kind: "omnibus",
      durationYears: 4,
      periodStart: 1,
      escalation: { mode: "none" },
      lines: [],
    });
    const displayedYearCents = fractionalProjected.multiYearSchedule!.years.reduce(
      (sum, y) => sum + Math.round((y.annualTotal ?? 0) * 100),
      0
    );
    expect(Math.round((fractionalProjected.multiYearSchedule?.fourYearTotal ?? 0) * 100)).toBe(
      displayedYearCents
    );
    expect(fractionalProjected.multiYearSchedule?.years[0].annualTotal).toBe(8_969_063_663_082.61);
    expect(fractionalProjected.multiYearSchedule?.fourYearTotal).toBe(35_876_254_652_330.44);
  });

  it("rejects packageId and invalid escalation values on omnibus validation", () => {
    const programs = [{ programId: "edu", protected: false }];
    expect(
      validateSupplyPlan(
        {
          kind: "omnibus",
          packageId: "defense",
          periodStart: 40,
          lines: [],
        },
        39,
        1,
        FISCAL_START,
        programs
      )
    ).toContain("single bill");
    expect(
      validateSupplyPlan(
        {
          kind: "omnibus",
          periodStart: 40,
          escalation: { mode: "preset", annualPercent: 0 },
          lines: [],
        },
        39,
        1,
        FISCAL_START,
        programs
      )
    ).toContain("annual increase");
  });
});

import { describe, expect, it } from "vitest";
import { WAGE_LEVEL_MAX } from "@/lib/labour/laborCost";
import type { EmploymentState } from "@/lib/labour/rules/employment";
import {
  JOBS_LED_RELOCATION_RATE_ANNUAL,
  JOBS_LED_SOURCE_TAP_ANNUAL,
  goingRateExSelf,
  joblessHeadcount,
  planJobsLedMigration,
  wageEdge,
  type JobsLedRegionInput,
} from "./jobsLedMigration";

const TPY = 48;

function region(id: string, overrides: Partial<JobsLedRegionInput> = {}): JobsLedRegionInput {
  return {
    id,
    population: 1_000_000,
    laborForce: 500_000,
    labourDemand: 0,
    demandWageIndex: null,
    corporateEmployed: null,
    employment: null,
    unemploymentRate: null,
    ...overrides,
  };
}

function employment(
  laborForce: number,
  corporateEmployed: number,
  backgroundEmployed: number
): EmploymentState {
  return {
    version: 1,
    lastTurn: 0,
    laborForce,
    corporateEmployed,
    backgroundEmployed,
    backgroundDemand: backgroundEmployed,
    referenceCorporateShare: laborForce > 0 ? corporateEmployed / laborForce : 0,
    corporateDemand: corporateEmployed + 50_000,
    corporateDemandKnown: true,
    structuralRate: 0,
    vacancies: 0,
    vacancyToUnemployment: 0,
    hires: 0,
    separations: 0,
  };
}

/** Anchor shape: 12 UK-like regions, one dominant destination bidding `bid`. */
function ukLike(bid: number, peerJoblessPerRegion = 100_000) {
  const peers = Array.from({ length: 11 }, (_, i) =>
    region(`R${i}`, {
      laborForce: 2_500_000,
      labourDemand: 50_000,
      demandWageIndex: 1.45,
      corporateEmployed: 45_000,
      employment: employment(2_500_000, 45_000, 2_500_000 - 45_000 - peerJoblessPerRegion),
    })
  );
  const emi = region("EMI", {
    population: 4_900_000,
    laborForce: 1_812_869,
    labourDemand: 1_075_779,
    demandWageIndex: bid,
    corporateEmployed: 722_982,
    employment: employment(1_812_869, 722_982, 1_009_899),
  });
  return [...peers, emi];
}

describe("planJobsLedMigration", () => {
  it("plans nothing without corporate demand", () => {
    const plan = planJobsLedMigration(
      ukLike(2.5).map((r) => ({ ...r, labourDemand: 0 })),
      TPY,
      0.05
    );
    expect(plan.pairs).toHaveLength(0);
    expect(plan.netByRegion.size).toBe(0);
  });

  it("does not attract to a fully hired region (tightness <= 1)", () => {
    const regions = [
      region("A", { labourDemand: 100_000, demandWageIndex: 2, corporateEmployed: 100_000 }),
      region("B", { laborForce: 900_000, unemploymentRate: 5 }),
    ];
    expect(planJobsLedMigration(regions, TPY, 0.05).pairs).toHaveLength(0);
  });

  it("does not move anyone when every region pays the same", () => {
    expect(planJobsLedMigration(ukLike(1.45), TPY, 0.05).pairs).toHaveLength(0);
  });

  it("a below-market bid loses its own jobless to better-paying regions", () => {
    const plan = planJobsLedMigration(ukLike(1.2), TPY, 0.05);
    // EMI pays 1.2 while every peer pays 1.45, so the short-staffed peers
    // draw EMI's jobless; no peer can supply (all are destinations).
    expect(plan.pairs).toHaveLength(11);
    expect(plan.pairs.every((p) => p.originId === "EMI")).toBe(true);
    expect(new Set(plan.pairs.map((p) => p.destinationId)).size).toBe(11);
    const goingPeer = (10 * 50_000 * 1.45 + 1_075_779 * 1.2) / (10 * 50_000 + 1_075_779);
    const edgePeer = (1.45 - goingPeer) / (2.5 - goingPeer);
    const wantPerPeer = (JOBS_LED_RELOCATION_RATE_ANNUAL / TPY) * 5_000 * edgePeer;
    const moved = plan.pairs.reduce((sum, p) => sum + p.people, 0);
    expect(moved).toBeCloseTo(11 * wantPerPeer, -1);
    expect([...plan.netByRegion.values()].reduce((s, v) => s + v, 0)).toBeCloseTo(0, 6);
  });

  it("compares a lone corporate region against the background baseline", () => {
    const peers = [region("B", { laborForce: 900_000, unemploymentRate: 30 })];
    const atBaseline = planJobsLedMigration(
      [
        region("A", {
          laborForce: 800_000,
          labourDemand: 200_000,
          demandWageIndex: 1,
          corporateEmployed: 100_000,
        }),
        ...peers,
      ],
      TPY,
      0.05
    );
    expect(atBaseline.pairs).toHaveLength(0);

    const aboveBaseline = planJobsLedMigration(
      [
        region("A", {
          laborForce: 800_000,
          labourDemand: 200_000,
          demandWageIndex: 2,
          corporateEmployed: 100_000,
        }),
        ...peers,
      ],
      TPY,
      0.05
    );
    // openJobs 100k, edge (2 - 1) / (2.5 - 1) = 2/3.
    const moved = aboveBaseline.pairs.reduce((sum, p) => sum + p.people, 0);
    expect(moved).toBeCloseTo(((JOBS_LED_RELOCATION_RATE_ANNUAL / TPY) * 100_000 * 2) / 3, -2);
  });

  it("anchor case: a 2.5x bid draws about half the open jobs per year, zero-sum", () => {
    const plan = planJobsLedMigration(ukLike(WAGE_LEVEL_MAX), TPY, 0.05);
    const moved = plan.pairs.reduce((sum, p) => sum + p.people, 0);
    // Open jobs 352,797; the peers' 1.45 going rate gives edge 1.0; tap capacity is ample.
    expect(moved).toBeCloseTo((JOBS_LED_RELOCATION_RATE_ANNUAL / TPY) * 352_797, -2);
    // One merged pair per peer, all feeding EMI, split by capacity share.
    expect(plan.pairs).toHaveLength(11);
    expect(new Set(plan.pairs.map((p) => p.destinationId))).toEqual(new Set(["EMI"]));
    for (const pair of plan.pairs) {
      expect(pair.people).toBeCloseTo(moved / 11, -1);
      expect(pair.people).toBeLessThanOrEqual((JOBS_LED_SOURCE_TAP_ANNUAL / TPY) * 100_000 + 1e-9);
    }
    expect(plan.netByRegion.get("EMI")).toBeCloseTo(moved, 6);
    expect([...plan.netByRegion.values()].reduce((s, v) => s + v, 0)).toBeCloseTo(0, 6);
  });

  it("caps the draw at the yearly source tap when jobless run short", () => {
    const plan = planJobsLedMigration(ukLike(2.5, 5_000), TPY, 0.05);
    const moved = plan.pairs.reduce((sum, p) => sum + p.people, 0);
    expect(moved).toBeCloseTo((JOBS_LED_SOURCE_TAP_ANNUAL / TPY) * 55_000, -1);
    expect([...plan.netByRegion.values()].reduce((s, v) => s + v, 0)).toBeCloseTo(0, 6);
  });

  it("serves the bigger destination first and fills both when the tap allows", () => {
    const regions = [
      region("BIG", {
        population: 5_000_000,
        laborForce: 2_000_000,
        labourDemand: 1_000_000,
        demandWageIndex: 2.5,
        corporateEmployed: 200_000,
      }),
      region("SMALL", {
        population: 5_000_000,
        laborForce: 2_000_000,
        labourDemand: 400_000,
        demandWageIndex: 2.5,
        corporateEmployed: 200_000,
      }),
      region("SRC", {
        population: 10_000_000,
        laborForce: 5_000_000,
        labourDemand: 50_000,
        demandWageIndex: 1,
        corporateEmployed: 100_000,
        employment: employment(5_000_000, 100_000, 2_500_000),
      }),
    ];
    const plan = planJobsLedMigration(regions, TPY, 0.05);
    const byDestination = new Map<string, number>();
    for (const pair of plan.pairs)
      byDestination.set(
        pair.destinationId,
        (byDestination.get(pair.destinationId) ?? 0) + pair.people
      );
    expect(byDestination.get("BIG") ?? 0).toBeGreaterThan(byDestination.get("SMALL") ?? 0);
    expect(byDestination.has("SMALL")).toBe(true);
    expect([...plan.netByRegion.values()].reduce((s, v) => s + v, 0)).toBeCloseTo(0, 6);
  });

  it("doubles the draw on a catch-up step covering two turns", () => {
    const oneTurn = planJobsLedMigration(ukLike(2.5), TPY, 0.05);
    const catchUp = planJobsLedMigration(ukLike(2.5), TPY / 2, 0.05);
    const movedOne = oneTurn.pairs.reduce((s, p) => s + p.people, 0);
    const movedTwo = catchUp.pairs.reduce((s, p) => s + p.people, 0);
    expect(movedTwo).toBeCloseTo(movedOne * 2, -2);
  });

  it("scales the draw with the size of the pay premium", () => {
    const atMax = planJobsLedMigration(ukLike(2.5), TPY, 0.05);
    const mid = planJobsLedMigration(ukLike(2.0), TPY, 0.05);
    const movedMax = atMax.pairs.reduce((s, p) => s + p.people, 0);
    const movedMid = mid.pairs.reduce((s, p) => s + p.people, 0);
    expect(movedMid).toBeGreaterThan(0);
    expect(movedMid).toBeLessThan(movedMax);
  });

  it("treats a region with demand but no hires as fully open", () => {
    const regions = [
      region("A", {
        laborForce: 800_000,
        labourDemand: 200_000,
        demandWageIndex: 2,
        corporateEmployed: 0,
      }),
      region("B", { laborForce: 900_000, unemploymentRate: 30 }),
    ];
    const plan = planJobsLedMigration(regions, TPY, 0.05);
    const moved = plan.pairs.reduce((s, p) => s + p.people, 0);
    expect(moved).toBeCloseTo((JOBS_LED_RELOCATION_RATE_ANNUAL / TPY) * 200_000 * (2 / 3), -2);
  });

  it("stays inert, not broken, when labour readings are missing or non-finite", () => {
    const regions = [
      region("A", {
        laborForce: null,
        labourDemand: Number.NaN,
        demandWageIndex: Number.POSITIVE_INFINITY,
        corporateEmployed: null,
      }),
      region("B", { laborForce: Number.NaN, unemploymentRate: Number.NaN }),
      region("C", { laborForce: 900_000, unemploymentRate: 5 }),
    ];
    expect(() => planJobsLedMigration(regions, TPY, 0.05)).not.toThrow();
    expect(planJobsLedMigration(regions, TPY, 0.05).pairs).toHaveLength(0);
  });

  it("returns an empty plan for a single-region country", () => {
    expect(
      planJobsLedMigration([region("A", { labourDemand: 1, demandWageIndex: 2 })], TPY, 0.05).pairs
    ).toHaveLength(0);
  });
});

describe("joblessHeadcount", () => {
  it("uses the exact allocation record when present", () => {
    expect(
      joblessHeadcount(region("A", { employment: employment(1_000_000, 200_000, 700_000) }))
    ).toBe(100_000);
  });

  it("falls back to unemployment rate x labour force", () => {
    expect(joblessHeadcount(region("A", { laborForce: 1_000_000, unemploymentRate: 4.5 }))).toBe(
      45_000
    );
  });

  it("returns 0 with nothing to go on", () => {
    expect(joblessHeadcount(region("A"))).toBe(0);
  });
});

describe("goingRateExSelf / wageEdge", () => {
  const all = [
    region("A", { labourDemand: 900_000, demandWageIndex: 2 }),
    region("B", { labourDemand: 100_000, demandWageIndex: 1 }),
    region("C", { labourDemand: 0, demandWageIndex: 1.8 }),
  ];

  it("excludes the destination and weights peers by demand", () => {
    expect(goingRateExSelf(all[0], all)).toBeCloseTo(1, 6);
    expect(goingRateExSelf(all[1], all)).toBeCloseTo(2, 6);
    // Zero-demand regions never move the average.
    expect(goingRateExSelf(all[2], all)).toBeCloseTo((900_000 * 2 + 100_000 * 1) / 1_000_000, 6);
  });

  it("falls back to the background baseline with no other corporate demand", () => {
    const lone = [region("A", { labourDemand: 100_000, demandWageIndex: 2 }), region("B")];
    expect(goingRateExSelf(lone[0], lone)).toBe(1);
  });

  it("maps the premium onto [0, 1] between going rate and ceiling", () => {
    expect(wageEdge(1.45, 1.45)).toBe(0);
    expect(wageEdge(1.45, 1.4)).toBeCloseTo(0.05 / (WAGE_LEVEL_MAX - 1.4), 12);
    expect(wageEdge(WAGE_LEVEL_MAX, 1.4)).toBe(1);
    expect(wageEdge(1.2, 1.4)).toBe(0);
  });
});

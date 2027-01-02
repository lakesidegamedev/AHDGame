import { describe, expect, it } from "vitest";
import { planJobsLedMigration, type JobsLedRegionInput } from "./jobsLedMigration";
import { migrantAgeSexProfile } from "./internationalMigration";
import type { EmploymentState } from "@/lib/labour/rules/employment";
import { transferBilateralCohorts } from "./rules/bilateralMigration";
import { synthesizeAgeSexVector } from "../seedSynthesis";
import { totalPopulation, type AgeSexVector } from "../cohortVector";

/**
 * Jobs-led relocation (`__sim__`): over one game year at the East Midlands
 * anchor shape (12 UK-like regions, one dominant destination bidding the
 * 2.5x ceiling), the national total is conserved exactly, no cohort cell
 * ever goes negative, and the destination draws roughly half its open jobs.
 */
const TPY = 48;
const profile = migrantAgeSexProfile(0.5);
const seed = (pop: number) =>
  synthesizeAgeSexVector({
    adultShares: { young: 25, mid: 27, mature: 30, senior: 18 },
    medianAge: 38,
    birthRate: 50,
    population: pop,
  });

const OPEN_JOBS = 352_797;

function employmentRecord(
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

function anchorRegions(bid: number) {
  const vectors = new Map<string, AgeSexVector>();
  const peers = Array.from({ length: 11 }, (_, i) => `R${i}`).map((id) => ({
    id,
    vector: seed(2_500_000),
    reading: {
      laborForce: 2_500_000,
      labourDemand: 50_000,
      demandWageIndex: 1.45,
      corporateEmployed: 45_000,
      employment: employmentRecord(2_500_000, 45_000, 2_355_000),
      unemploymentRate: null as number | null,
    },
  }));
  const emi = {
    id: "EMI",
    vector: seed(4_900_000),
    reading: {
      laborForce: 1_812_869,
      labourDemand: 1_075_779,
      demandWageIndex: bid,
      corporateEmployed: 722_982,
      employment: employmentRecord(1_812_869, 722_982, 1_009_899),
      unemploymentRate: null as number | null,
    },
  };
  for (const r of [...peers, emi]) vectors.set(r.id, r.vector);
  return { peers, emi, vectors };
}

function runYear(bid: number) {
  const { peers, emi, vectors } = anchorRegions(bid);
  const regions = [...peers, emi];
  const national0 = [...vectors.values()].reduce((s, v) => s + totalPopulation(v), 0);
  let emiGained = 0;
  for (let step = 0; step < TPY; step += 1) {
    const inputs: JobsLedRegionInput[] = regions.map((r) => ({
      id: r.id,
      population: totalPopulation(vectors.get(r.id)!),
      ...r.reading,
    }));
    const plan = planJobsLedMigration(inputs, TPY, 0.05);
    for (const pair of plan.pairs) {
      const moved = transferBilateralCohorts(
        vectors.get(pair.originId)!,
        vectors.get(pair.destinationId)!,
        pair.people,
        profile
      );
      vectors.set(pair.originId, moved.origin);
      vectors.set(pair.destinationId, moved.destination);
      if (pair.destinationId === "EMI") emiGained += moved.moved;
    }
    const national = [...vectors.values()].reduce((s, v) => s + totalPopulation(v), 0);
    expect(national).toBeCloseTo(national0, 3);
  }
  for (const vector of vectors.values())
    for (let age = 0; age <= 100; age++) {
      expect(vector.male[age] ?? 0).toBeGreaterThanOrEqual(0);
      expect(vector.female[age] ?? 0).toBeGreaterThanOrEqual(0);
    }
  return { emiGained, emiPop: totalPopulation(vectors.get("EMI")!), national0 };
}

describe("jobs-led relocation __sim__", () => {
  it("a sustained ceiling bid draws about half the open jobs in a year, conserving the country", () => {
    const { emiGained, emiPop } = runYear(2.5);
    expect(emiGained).toBeGreaterThan(0.4 * OPEN_JOBS);
    expect(emiGained).toBeLessThan(0.6 * OPEN_JOBS);
    expect(emiPop).toBeGreaterThan(4_900_000);
  });

  it("a mid bid draws strictly less than the ceiling bid", () => {
    const ceiling = runYear(2.5).emiGained;
    const mid = runYear(2.0).emiGained;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(ceiling);
  });
});

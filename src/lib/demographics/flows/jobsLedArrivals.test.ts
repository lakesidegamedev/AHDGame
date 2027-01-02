import { describe, expect, it } from "vitest";
import {
  JOBS_LED_ARRIVAL_SHARE_BOOST,
  tiltInternationalArrivals,
  type ArrivalPlacementInput,
} from "./jobsLedArrivals";
import type { JobsLedRegionInput } from "./jobsLedMigration";

function region(id: string, overrides: Partial<JobsLedRegionInput> = {}): JobsLedRegionInput {
  return {
    id,
    population: 1_000_000,
    laborForce: 500_000,
    labourDemand: 100_000,
    demandWageIndex: 1,
    corporateEmployed: 100_000,
    employment: null,
    unemploymentRate: 5,
    ...overrides,
  };
}

/** Short-staffed (400k wanted vs 100k hired) and bidding 2.0 against peers at 1.0. */
function gatedRegion(id: string): JobsLedRegionInput {
  return region(id, { labourDemand: 400_000, demandWageIndex: 2 });
}

function placement(
  id: string,
  netMigrants: number,
  inflowCap = Number.POSITIVE_INFINITY
): ArrivalPlacementInput {
  return { id, netMigrants, inflowCap };
}

/** Pay edge of the 2.0 bid against a 1.0 going rate with the ceiling at 2.5. */
const FULL_EDGE = (2 - 1) / (2.5 - 1);
const BOOSTED_WEIGHT = 1 + JOBS_LED_ARRIVAL_SHARE_BOOST * FULL_EDGE;

describe("tiltInternationalArrivals", () => {
  it("returns the policy-sized nets unchanged when no region is gated", () => {
    const regions = [region("A"), region("B")];
    const tilted = tiltInternationalArrivals(regions, [placement("A", 100), placement("B", 100)]);
    expect(tilted.get("A")).toBe(100);
    expect(tilted.get("B")).toBe(100);
  });

  it("keeps a lone intake region's whole intake", () => {
    const tilted = tiltInternationalArrivals(
      [gatedRegion("A"), region("B")],
      [placement("A", 200), placement("B", -50)]
    );
    expect(tilted.get("A")).toBe(200);
    expect(tilted.get("B")).toBe(-50);
  });

  it("tilts the national intake toward the gated region and conserves the total", () => {
    const regions = [gatedRegion("A"), region("B")];
    const tilted = tiltInternationalArrivals(regions, [placement("A", 100), placement("B", 100)]);
    const total = 200;
    const aShare = (total * 100 * BOOSTED_WEIGHT) / (100 * BOOSTED_WEIGHT + 100);
    expect(tilted.get("A")).toBeCloseTo(aShare, 6);
    expect(tilted.get("B")).toBeCloseTo(total - aShare, 6);
    expect((tilted.get("A") ?? 0) + (tilted.get("B") ?? 0)).toBeCloseTo(total, 6);
  });

  it("never touches emigrating or closed regions", () => {
    const regions = [gatedRegion("A"), region("B"), region("C"), gatedRegion("D")];
    const tilted = tiltInternationalArrivals(regions, [
      placement("A", 100),
      placement("B", 100),
      placement("C", -50),
      placement("D", 0),
    ]);
    expect(tilted.get("C")).toBe(-50); // emigration is not a placement input
    expect(tilted.get("D")).toBe(0); // a closed region stays closed even when gated
    // D's own 400k-demand bid at pay 2 lifts the going rate A must beat to
    // (100*1 + 100*1 + 400*2)/600 = 5/3, so A's edge is (2 - 5/3)/(2.5 - 5/3)
    // = 0.4 and its share weight is 1 + 2*0.4 = 1.8, not the lone-bidder 7/3.
    const dContestedWeight = 1 + JOBS_LED_ARRIVAL_SHARE_BOOST * ((2 - 5 / 3) / (2.5 - 5 / 3));
    const aShare = (200 * 100 * dContestedWeight) / (100 * dContestedWeight + 100);
    expect(tilted.get("A")).toBeCloseTo(aShare, 6);
    expect(tilted.get("B")).toBeCloseTo(200 - aShare, 6);
  });

  it("respects a gated region's inflow cap and still conserves the total", () => {
    const regions = [gatedRegion("A"), region("B")];
    const tilted = tiltInternationalArrivals(regions, [
      placement("A", 100, 110),
      placement("B", 100),
    ]);
    expect(tilted.get("A")).toBeCloseTo(110, 6);
    expect(tilted.get("B")).toBeCloseTo(90, 6);
    expect((tilted.get("A") ?? 0) + (tilted.get("B") ?? 0)).toBeCloseTo(200, 6);
  });

  it("leaves the split untouched when every region is already at its cap", () => {
    const regions = [gatedRegion("A"), region("B")];
    const tilted = tiltInternationalArrivals(regions, [
      placement("A", 100, 100),
      placement("B", 100, 100),
    ]);
    expect(tilted.get("A")).toBe(100);
    expect(tilted.get("B")).toBe(100);
  });

  it("keeps dust baselines from exploding into big intakes", () => {
    const regions = [gatedRegion("A"), region("B")];
    const tilted = tiltInternationalArrivals(regions, [
      placement("A", 1e-3),
      placement("B", 100_000),
    ]);
    expect(tilted.get("A")).toBeGreaterThan(1e-3); // boosted, but still dust
    expect(tilted.get("A")).toBeLessThan(1);
    expect(tilted.get("B")).toBeGreaterThan(99_999);
    expect(tilted.get("B")).toBeLessThan(100_000);
  });

  it("mutual high bids cancel: nobody stands out, split untouched", () => {
    const regions = [gatedRegion("A"), gatedRegion("B")];
    const tilted = tiltInternationalArrivals(regions, [placement("A", 100), placement("B", 100)]);
    expect(tilted.get("A")).toBe(100);
    expect(tilted.get("B")).toBe(100);
  });

  it("missing labour data leaves the split untouched", () => {
    const regions = [region("A", { labourDemand: null, demandWageIndex: null }), region("B")];
    const tilted = tiltInternationalArrivals(regions, [placement("A", 100), placement("B", 100)]);
    expect(tilted.get("A")).toBe(100);
    expect(tilted.get("B")).toBe(100);
  });
});

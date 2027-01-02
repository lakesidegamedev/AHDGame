/**
 * Jobs-led tilt on where a country's international arrivals settle.
 *
 * Pass 1a sizes each region's net international migration from policy, laws
 * and the regional economy; this module only chooses where the country's
 * POSITIVE intake settles. A region whose employers are short-staffed and
 * pay above the going rate offered elsewhere in the country (the same gate
 * as the internal jobs-led flow) takes a larger share of the arrivals, up to
 * its own inflow cap. The national intake is conserved exactly: the other
 * intake regions give up the matching share, no new people are admitted,
 * regions taking no migrants keep taking none (policy stays the master
 * gate), and net-emigrating regions are untouched. Nothing here moves
 * residents between regions.
 */
import { jobsLedDestinationSignal, type JobsLedRegionInput } from "./jobsLedMigration";

/** Extra national-intake share a full-pay-edge region draws on top of its baseline share. */
export const JOBS_LED_ARRIVAL_SHARE_BOOST = 2;

/** Shares within this many people of a region's cap are treated as fitting. */
const CAP_EPSILON = 1e-9;

/** A region's policy-sized international net plus the ceiling the tilt must respect. */
export interface ArrivalPlacementInput {
  id: string;
  /** Net international migrants this step (people, signed) as policy sized it. */
  netMigrants: number;
  /** Per-turn inflow ceiling (people), the same bound `capNetMigrants` enforces. */
  inflowCap: number;
}

/**
 * Redistribute one country's positive international intake across its
 * regions, tilting each region's share toward jobs-led destination regions.
 * Pure: returns the adjusted net for every input id, identical to the input
 * nets when no region is gated, when nothing can move, or when a capped
 * split could not conserve the total.
 */
export function tiltInternationalArrivals(
  regions: JobsLedRegionInput[],
  placement: ArrivalPlacementInput[]
): Map<string, number> {
  const adjusted = new Map(placement.map((p) => [p.id, p.netMigrants]));
  const participants = placement.filter((p) => p.netMigrants > 0);
  if (participants.length < 2) return adjusted;

  const regionById = new Map(regions.map((region) => [region.id, region]));
  let anyBoosted = false;
  const weights = new Map<string, number>();
  for (const p of participants) {
    const region = regionById.get(p.id);
    const signal = region ? jobsLedDestinationSignal(region, regions) : null;
    const weight = signal?.eligible ? 1 + JOBS_LED_ARRIVAL_SHARE_BOOST * signal.edge : 1;
    if (weight > 1) anyBoosted = true;
    weights.set(p.id, weight);
  }
  if (!anyBoosted) return adjusted;

  const total = participants.reduce((sum, p) => sum + p.netMigrants, 0);
  if (!(total > 0)) return adjusted;

  // Baseline-weighted apportionment under per-region inflow caps: a region
  // whose boosted share would pass its cap is fixed at the cap and the rest
  // re-spread over the remaining regions, so the total is conserved exactly.
  const assigned = new Map<string, number>();
  let remaining = total;
  let unfixed = [...participants];
  while (unfixed.length > 0) {
    const weightSum = unfixed.reduce((sum, p) => sum + (weights.get(p.id) ?? 1) * p.netMigrants, 0);
    if (!(weightSum > 0)) break;
    const shareOf = (p: ArrivalPlacementInput) =>
      (remaining * (weights.get(p.id) ?? 1) * p.netMigrants) / weightSum;
    const overflowing = unfixed.filter((p) => shareOf(p) > p.inflowCap + CAP_EPSILON);
    if (overflowing.length === 0) {
      for (const p of unfixed) assigned.set(p.id, shareOf(p));
      break;
    }
    for (const p of overflowing) {
      assigned.set(p.id, p.inflowCap);
      remaining -= p.inflowCap;
    }
    unfixed = unfixed.filter((p) => !overflowing.includes(p));
  }

  const accounted = [...assigned.values()].reduce((sum, value) => sum + value, 0);
  if (Math.abs(accounted - total) > CAP_EPSILON * Math.max(1, total)) {
    return adjusted; // safety net: never write a split that lost or created people
  }
  for (const [id, net] of assigned) adjusted.set(id, net);
  return adjusted;
}

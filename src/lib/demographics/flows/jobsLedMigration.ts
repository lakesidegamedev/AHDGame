/**
 * Fast jobs-led internal migration: wage-led relocation.
 *
 * A region whose employers together want more workers than they have hired,
 * and pay above the going rate offered elsewhere in the country, draws
 * unemployed people from the other regions of the same country. Every move
 * is a bilateral pair, subtracted from one origin and added to one
 * destination, so the flow is exactly zero-sum per country. The slow
 * census-shaped internal flow (internalMigration.ts) keeps running beneath
 * it and is untouched by this module.
 */
import { WAGE_LEVEL_MAX } from "@/lib/labour/laborCost";
import type { EmploymentState } from "@/lib/labour/rules/employment";

/** Share of a region's open corporate jobs that relocate per year at a full-ceiling pay premium. */
export const JOBS_LED_RELOCATION_RATE_ANNUAL = 0.5;
/** Upper bound on the share of a source region's jobless that may leave per year. */
export const JOBS_LED_SOURCE_TAP_ANNUAL = 0.3;
/** Pay the non-corporate background economy offers: the going rate with no corporate peers. */
const BASELINE_WAGE_INDEX = 1;
/** Keeps the wage-edge denominator finite when the whole country bids at the ceiling. */
const MIN_EDGE_DENOMINATOR = 0.05;
/** Pairs below this many people are dropped rather than written as dust. */
const MIN_MOVE_PEOPLE = 1e-6;

export interface JobsLedRegionInput {
  id: string;
  /** Current region population (people); bounds a step's net change. */
  population: number;
  /** Civilian labour force (people); null when never measured. */
  laborForce: number | null;
  /** Workers every corporate sector in the region wants (people). */
  labourDemand: number | null;
  /** Demand-weighted pay index across the region's employers (1 = baseline). */
  demandWageIndex: number | null;
  /** Corporate workers actually hired (people); null when no allocation exists. */
  corporateEmployed: number | null;
  /** Employment allocation record; gives the exact jobless count when present. */
  employment?: EmploymentState | null;
  /** Unemployment rate (%); fallback jobless estimate when no record exists. */
  unemploymentRate: number | null;
}

export interface JobsLedMovePair {
  originId: string;
  destinationId: string;
  people: number;
}

export interface JobsLedPlan {
  pairs: JobsLedMovePair[];
  /** Signed net movers per region (inflow positive); sums to 0 across the country. */
  netByRegion: Map<string, number>;
}

const finite = (x: number | null | undefined): number | null =>
  typeof x === "number" && Number.isFinite(x) ? x : null;

/** Jobless headcount: exact from the employment allocation, else unemployment rate x labour force. */
export function joblessHeadcount(region: JobsLedRegionInput): number {
  const record = region.employment;
  if (
    record &&
    [record.laborForce, record.corporateEmployed, record.backgroundEmployed].every((v) =>
      Number.isFinite(v)
    )
  ) {
    return Math.max(0, record.laborForce - record.corporateEmployed - record.backgroundEmployed);
  }
  const force = finite(region.laborForce);
  const rate = finite(region.unemploymentRate);
  if (force === null || rate === null) return 0;
  return Math.max(0, (force * rate) / 100);
}

/** Staffing tightness: max of coverage (demand / labour force) and allocation (demand / hired). */
function staffingTightness(region: JobsLedRegionInput): number | null {
  const demand = finite(region.labourDemand);
  if (demand === null || demand <= 0) return null;
  const force = finite(region.laborForce);
  const employed = finite(region.corporateEmployed);
  const coverage = force !== null && force > 0 ? demand / force : null;
  const allocation = employed !== null ? (employed > 0 ? demand / employed : Infinity) : null;
  const known = [coverage, allocation].filter((x): x is number => x !== null);
  return known.length > 0 ? Math.max(...known) : null;
}

/** Open corporate jobs (people): demand minus hired, else the tightness-implied gap. */
function openCorporateJobs(region: JobsLedRegionInput, tightness: number | null): number | null {
  const demand = finite(region.labourDemand);
  if (demand === null || demand <= 0) return null;
  const employed = finite(region.corporateEmployed);
  if (employed !== null) return Math.max(0, demand - employed);
  return tightness !== null && tightness > 1 ? demand * (1 - 1 / tightness) : null;
}

/**
 * The going rate a job seeker compares against: demand-weighted pay offered
 * by the country's OTHER corporate regions. The destination's own bid is
 * excluded so one dominant employer region cannot cancel its own signal;
 * with no other corporate demand the background baseline applies.
 */
export function goingRateExSelf(region: JobsLedRegionInput, all: JobsLedRegionInput[]): number {
  let weighted = 0;
  let demand = 0;
  for (const other of all) {
    if (other.id === region.id) continue;
    const otherDemand = finite(other.labourDemand);
    const pay = finite(other.demandWageIndex);
    if (otherDemand === null || otherDemand <= 0 || pay === null) continue;
    weighted += otherDemand * pay;
    demand += otherDemand;
  }
  return demand > 0 ? weighted / demand : BASELINE_WAGE_INDEX;
}

/** 0-to-1 strength of the pay signal: how far the bid sits between the going rate and the ceiling. */
export function wageEdge(demandWageIndex: number, goingRate: number): number {
  const denominator = Math.max(WAGE_LEVEL_MAX - goingRate, MIN_EDGE_DENOMINATOR);
  return Math.max(0, Math.min(1, (demandWageIndex - goingRate) / denominator));
}

/** A region's standing as a jobs-led destination, shared by every jobs-led pass. */
export interface JobsLedDestinationSignal {
  eligible: boolean;
  /** 0-to-1 pay edge above the country's going rate; meaningful only when eligible. */
  edge: number;
  /** Open corporate jobs (people) once the gate is otherwise satisfied. */
  openJobs: number | null;
}

/**
 * The jobs-led destination gate, shared by the internal relocation flow and
 * the international arrival tilt so the two never disagree about which
 * regions pull workers: employers want more workers than they have hired
 * (tightness above 1 with open jobs) and pay strictly above the going rate
 * offered elsewhere in the country.
 */
export function jobsLedDestinationSignal(
  region: JobsLedRegionInput,
  all: JobsLedRegionInput[]
): JobsLedDestinationSignal {
  const demand = finite(region.labourDemand);
  const pay = finite(region.demandWageIndex);
  if (demand === null || demand <= 0 || pay === null) {
    return { eligible: false, edge: 0, openJobs: null };
  }
  const tightness = staffingTightness(region);
  if (tightness === null || tightness <= 1) return { eligible: false, edge: 0, openJobs: null };
  const openJobs = openCorporateJobs(region, tightness);
  if (openJobs === null || openJobs <= 0) return { eligible: false, edge: 0, openJobs: null };
  const going = goingRateExSelf(region, all);
  if (!(pay > going)) return { eligible: false, edge: 0, openJobs };
  return { eligible: true, edge: wageEdge(pay, going), openJobs };
}

/**
 * Plan one step of jobs-led relocation for one country. Pure: the caller
 * applies the returned pairs with the shared bilateral cohort transfer.
 * Destinations need staffing tightness above 1 and pay strictly above the
 * going rate elsewhere; origins are the country's other jobless regions,
 * each tappable only up to a fixed yearly share of its jobless pool.
 */
export function planJobsLedMigration(
  regions: JobsLedRegionInput[],
  turnsPerStep: number,
  maxChangeFraction: number
): JobsLedPlan {
  const pairs: JobsLedMovePair[] = [];
  const netByRegion = new Map<string, number>();
  const steps = Number.isFinite(turnsPerStep) && turnsPerStep > 0 ? turnsPerStep : 48;
  if (regions.length < 2) return { pairs, netByRegion };

  const ratePerStep = JOBS_LED_RELOCATION_RATE_ANNUAL / steps;
  const tapPerStep = JOBS_LED_SOURCE_TAP_ANNUAL / steps;

  const destinations: Array<{ id: string; want: number }> = [];
  const destinationIds = new Set<string>();
  for (const region of regions) {
    const signal = jobsLedDestinationSignal(region, regions);
    if (!signal.eligible) continue;
    const openJobs = signal.openJobs ?? 0;
    const edge = signal.edge;
    const changeCap =
      Number.isFinite(maxChangeFraction) && maxChangeFraction > 0
        ? maxChangeFraction * region.population
        : Infinity;
    const want = Math.min(ratePerStep * openJobs * edge, changeCap);
    if (want < MIN_MOVE_PEOPLE) continue;
    destinations.push({ id: region.id, want });
    destinationIds.add(region.id);
  }

  const sources: Array<{ id: string; capacity: number }> = [];
  for (const region of regions) {
    if (destinationIds.has(region.id)) continue;
    const capacity = tapPerStep * joblessHeadcount(region);
    if (capacity < MIN_MOVE_PEOPLE) continue;
    sources.push({ id: region.id, capacity });
  }
  if (destinations.length === 0 || sources.length === 0) return { pairs, netByRegion };

  destinations.sort((a, b) => b.want - a.want);
  const draws: JobsLedMovePair[] = [];
  for (const destination of destinations) {
    let remaining = destination.want;
    // Proportional water-filling: pass one splits the want across sources by
    // capacity share; later passes spread whatever per-source caps left
    // behind, so a destination is filled to min(want, capacity) exactly.
    for (let pass = 0; pass < 8 && remaining >= MIN_MOVE_PEOPLE; pass += 1) {
      const capacityNow = sources.reduce((sum, source) => sum + source.capacity, 0);
      if (capacityNow < MIN_MOVE_PEOPLE) break;
      const passWant = remaining;
      let gave = 0;
      for (const source of sources) {
        if (source.capacity < MIN_MOVE_PEOPLE) continue;
        const give = Math.min(passWant * (source.capacity / capacityNow), source.capacity);
        if (give < MIN_MOVE_PEOPLE) continue;
        source.capacity -= give;
        gave += give;
        draws.push({ originId: source.id, destinationId: destination.id, people: give });
      }
      remaining -= gave;
      if (gave < MIN_MOVE_PEOPLE) break;
    }
  }

  // One pair per origin-destination, so the caller transfers each route once.
  const pairByKey = new Map<string, JobsLedMovePair>();
  for (const draw of draws) {
    const key = `${draw.originId}->${draw.destinationId}`;
    const pair = pairByKey.get(key);
    if (pair) {
      pair.people += draw.people;
    } else {
      const fresh = { ...draw };
      pairByKey.set(key, fresh);
      pairs.push(fresh);
    }
  }

  for (const pair of pairs) {
    netByRegion.set(pair.originId, (netByRegion.get(pair.originId) ?? 0) - pair.people);
    netByRegion.set(pair.destinationId, (netByRegion.get(pair.destinationId) ?? 0) + pair.people);
  }
  return { pairs, netByRegion };
}

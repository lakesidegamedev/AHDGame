import { UPPER_CHAMBER_RATIFICATION_MODELS } from "@/lib/countries/upperChamberRatificationModels";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";

/**
 * Rules for the upper-chamber constitutional amendment provided by the
 * `upper_chamber_reform` bill provision.
 *
 * Pure functions only: validation of the amendment settings, apportionment of
 * seats, the regional-ratification formulas, and the World (RP) mode guard.
 * Database work lives in `upperChamberAmendmentRatification.ts`.
 */

export const UPPER_CHAMBER_ELECTORAL_SYSTEMS = ["fptp", "proportional"] as const;
export type UpperChamberElectoralSystem = (typeof UPPER_CHAMBER_ELECTORAL_SYSTEMS)[number];

export const UPPER_CHAMBER_ELECTORAL_SYSTEM_LABELS: Record<UpperChamberElectoralSystem, string> = {
  fptp: "First-past-the-post",
  proportional: "Proportional representation",
};

export const UPPER_CHAMBER_SEAT_ALLOCATIONS = ["equal_per_region", "population"] as const;
export type UpperChamberSeatAllocation = (typeof UPPER_CHAMBER_SEAT_ALLOCATIONS)[number];

export const UPPER_CHAMBER_SEAT_ALLOCATION_LABELS: Record<UpperChamberSeatAllocation, string> = {
  equal_per_region: "Equal seats per province/state",
  population: "Seats by population",
};

export const UPPER_CHAMBER_TERM_YEARS_MIN = 2;
export const UPPER_CHAMBER_TERM_YEARS_MAX = 8;

export const UPPER_CHAMBER_CLASS_COUNTS = [1, 2, 3] as const;
export type UpperChamberClassCount = (typeof UPPER_CHAMBER_CLASS_COUNTS)[number];

export const UPPER_CHAMBER_CLASS_GROUPINGS = ["by_region", "by_region_group"] as const;
export type UpperChamberClassGrouping = (typeof UPPER_CHAMBER_CLASS_GROUPINGS)[number];

export const UPPER_CHAMBER_CLASS_GROUPING_LABELS: Record<UpperChamberClassGrouping, string> = {
  by_region: "Split within each province/state",
  by_region_group: "Grouped by region",
};

/** Turns between consecutive class elections (4 turns per game year). */
export const UPPER_CHAMBER_CLASS_INTERVAL_MIN_TURNS = 12;
export const UPPER_CHAMBER_CLASS_INTERVAL_MAX_TURNS = 96;
export const UPPER_CHAMBER_CLASS_INTERVAL_STEP_TURNS = 12;

export const UPPER_CHAMBER_DEADLOCK_MODES = ["lower_house_override", "suspensive_veto"] as const;
export type UpperChamberDeadlockMode = (typeof UPPER_CHAMBER_DEADLOCK_MODES)[number];

export const UPPER_CHAMBER_DEADLOCK_MODE_LABELS: Record<UpperChamberDeadlockMode, string> = {
  lower_house_override: "Two-thirds lower-house override on a second pass",
  suspensive_veto: "Suspensive veto: lower house may pass the bill after a delay",
};

export const SUSPENSIVE_VETO_TURNS_MIN = 4;
export const SUSPENSIVE_VETO_TURNS_MAX = 48;
export const SUSPENSIVE_VETO_TURNS_DEFAULT = 12;

/** Share of lower-house votes cast needed to override an upper-chamber rejection. */
export const LOWER_HOUSE_OVERRIDE_HELD_FOR = 2;
export const LOWER_HOUSE_OVERRIDE_OUT_OF = 3;

export interface UpperChamberReformConfig {
  electoralSystem: UpperChamberElectoralSystem;
  seatAllocation: UpperChamberSeatAllocation;
  termYears: number;
  classCount: UpperChamberClassCount;
  classGrouping: UpperChamberClassGrouping;
  classElectionIntervalTurns: number;
  deadlockMode: UpperChamberDeadlockMode;
  suspensiveVetoTurns: number;
}

export const DEFAULT_UPPER_CHAMBER_REFORM_CONFIG: UpperChamberReformConfig = {
  electoralSystem: "fptp",
  seatAllocation: "equal_per_region",
  termYears: 6,
  classCount: 2,
  classGrouping: "by_region",
  classElectionIntervalTurns: 48,
  deadlockMode: "lower_house_override",
  suspensiveVetoTurns: SUSPENSIVE_VETO_TURNS_DEFAULT,
};

export type UpperChamberReformConfigResult =
  { ok: true; config: UpperChamberReformConfig } | { ok: false; error: string };

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

/** Validate and normalise raw amendment settings from a proposal request. */
export function validateUpperChamberReformConfig(raw: unknown): UpperChamberReformConfigResult {
  if (typeof raw !== "object" || raw === null) {
    return { ok: false, error: "Upper-chamber reform settings are required." };
  }
  const input = raw as Record<string, unknown>;
  if (
    typeof input.electoralSystem !== "string" ||
    !UPPER_CHAMBER_ELECTORAL_SYSTEMS.includes(input.electoralSystem as UpperChamberElectoralSystem)
  ) {
    return { ok: false, error: 'Electoral system must be "fptp" or "proportional".' };
  }
  if (
    typeof input.seatAllocation !== "string" ||
    !UPPER_CHAMBER_SEAT_ALLOCATIONS.includes(input.seatAllocation as UpperChamberSeatAllocation)
  ) {
    return {
      ok: false,
      error: 'Seat allocation must be "equal_per_region" or "population".',
    };
  }
  if (
    !isIntegerInRange(input.termYears, UPPER_CHAMBER_TERM_YEARS_MIN, UPPER_CHAMBER_TERM_YEARS_MAX)
  ) {
    return {
      ok: false,
      error: `Term length must be a whole number of years from ${UPPER_CHAMBER_TERM_YEARS_MIN} to ${UPPER_CHAMBER_TERM_YEARS_MAX}.`,
    };
  }
  if (
    !isIntegerInRange(input.classCount, 1, 3) ||
    !UPPER_CHAMBER_CLASS_COUNTS.includes(input.classCount as UpperChamberClassCount)
  ) {
    return { ok: false, error: "Class count must be 1, 2 or 3." };
  }
  if (
    typeof input.classGrouping !== "string" ||
    !UPPER_CHAMBER_CLASS_GROUPINGS.includes(input.classGrouping as UpperChamberClassGrouping)
  ) {
    return {
      ok: false,
      error: 'Class grouping must be "by_region" or "by_region_group".',
    };
  }
  if (
    !isIntegerInRange(
      input.classElectionIntervalTurns,
      UPPER_CHAMBER_CLASS_INTERVAL_MIN_TURNS,
      UPPER_CHAMBER_CLASS_INTERVAL_MAX_TURNS
    )
  ) {
    return {
      ok: false,
      error: `Class election interval must be between ${UPPER_CHAMBER_CLASS_INTERVAL_MIN_TURNS} and ${UPPER_CHAMBER_CLASS_INTERVAL_MAX_TURNS} turns.`,
    };
  }
  if (
    typeof input.deadlockMode !== "string" ||
    !UPPER_CHAMBER_DEADLOCK_MODES.includes(input.deadlockMode as UpperChamberDeadlockMode)
  ) {
    return {
      ok: false,
      error: 'Deadlock mode must be "lower_house_override" or "suspensive_veto".',
    };
  }
  if (
    !isIntegerInRange(
      input.suspensiveVetoTurns,
      SUSPENSIVE_VETO_TURNS_MIN,
      SUSPENSIVE_VETO_TURNS_MAX
    )
  ) {
    return {
      ok: false,
      error: `Suspensive veto delay must be between ${SUSPENSIVE_VETO_TURNS_MIN} and ${SUSPENSIVE_VETO_TURNS_MAX} turns.`,
    };
  }
  return {
    ok: true,
    config: {
      electoralSystem: input.electoralSystem as UpperChamberElectoralSystem,
      seatAllocation: input.seatAllocation as UpperChamberSeatAllocation,
      termYears: input.termYears,
      classCount: input.classCount as UpperChamberClassCount,
      classGrouping: input.classGrouping as UpperChamberClassGrouping,
      classElectionIntervalTurns: input.classElectionIntervalTurns,
      deadlockMode: input.deadlockMode as UpperChamberDeadlockMode,
      suspensiveVetoTurns: input.suspensiveVetoTurns,
    },
  };
}

/** Plain-English description stored with a drafted amendment. */
export function describeUpperChamberReform(config: UpperChamberReformConfig): string {
  const classes =
    config.classCount === 1
      ? "one class elected together"
      : `${config.classCount} classes, ${config.classGrouping === "by_region" ? "split within each province/state" : "grouped by region"}, with class elections every ${config.classElectionIntervalTurns} turns`;
  const deadlock =
    config.deadlockMode === "lower_house_override"
      ? `the lower house may override a rejection by a two-thirds vote on a second pass`
      : `a rejection triggers a ${config.suspensiveVetoTurns}-turn suspensive veto, after which the lower house may pass the bill`;
  return `Elect the upper chamber by ${UPPER_CHAMBER_ELECTORAL_SYSTEM_LABELS[config.electoralSystem].toLowerCase()}, with ${UPPER_CHAMBER_SEAT_ALLOCATION_LABELS[config.seatAllocation].toLowerCase()}, ${config.termYears}-year terms and ${classes}. For deadlock: ${deadlock}.`;
}

// ---------------------------------------------------------------------------
// Seat apportionment
// ---------------------------------------------------------------------------

export interface ApportionmentRegion {
  id: string;
  population: number;
}

/**
 * Largest-remainder (Hamilton) apportionment. For `equal_per_region` every
 * region starts with the same whole number of seats and the leftover seats go
 * to the most populous regions (ties broken by id).
 */
export function apportionUpperChamberSeats(
  regions: ApportionmentRegion[],
  totalSeats: number,
  allocation: UpperChamberSeatAllocation
): Record<string, number> {
  const seats: Record<string, number> = {};
  if (regions.length === 0 || totalSeats <= 0) return seats;
  const sorted = [...regions].sort(
    (a, b) => a.population - b.population || a.id.localeCompare(b.id)
  );

  if (allocation === "equal_per_region") {
    const base = Math.floor(totalSeats / regions.length);
    let remaining = totalSeats - base * regions.length;
    for (const region of sorted) seats[region.id] = base;
    for (let i = sorted.length - 1; remaining > 0; i = (i - 1 + sorted.length) % sorted.length) {
      seats[sorted[i].id] += 1;
      remaining -= 1;
    }
    return seats;
  }

  const totalPopulation = regions.reduce((sum, region) => sum + Math.max(0, region.population), 0);
  if (totalPopulation <= 0) {
    return apportionUpperChamberSeats(regions, totalSeats, "equal_per_region");
  }
  const remainders: { id: string; remainder: number; population: number }[] = [];
  let assigned = 0;
  for (const region of regions) {
    const quota = (totalSeats * Math.max(0, region.population)) / totalPopulation;
    const base = Math.floor(quota);
    seats[region.id] = base;
    assigned += base;
    remainders.push({ id: region.id, remainder: quota - base, population: region.population });
  }
  remainders.sort(
    (a, b) => b.remainder - a.remainder || b.population - a.population || a.id.localeCompare(b.id)
  );
  let leftover = totalSeats - assigned;
  for (let i = 0; i < remainders.length && leftover > 0; i = (i + 1) % remainders.length) {
    seats[remainders[i].id] += 1;
    leftover -= 1;
  }
  return seats;
}

// ---------------------------------------------------------------------------
// Regional ratification
// ---------------------------------------------------------------------------

export type RegionalRatificationModel = "us_states" | "ca_provinces" | "regions_three_quarters";

/** The ten Canadian provinces; the three territories do not ratify. */
export const CA_PROVINCE_IDS = [
  "CA_ON",
  "CA_QC",
  "CA_BC",
  "CA_AB",
  "CA_MB",
  "CA_SK",
  "CA_NS",
  "CA_NB",
  "CA_NL",
  "CA_PE",
] as const;

export const CA_REQUIRED_PROVINCES = 7;
export const CA_REQUIRED_POPULATION_SHARE = 0.5;

export function ratificationModelForCountry(countryCode: string): RegionalRatificationModel {
  return UPPER_CHAMBER_RATIFICATION_MODELS[countryCode] ?? "regions_three_quarters";
}

export function regionsThreeQuartersRequired(regionCount: number): number {
  return Math.ceil((regionCount * 3) / 4);
}

export function ratificationModelDescription(model: RegionalRatificationModel): string {
  if (model === "us_states") return "three-quarters of the states";
  if (model === "ca_provinces")
    return `at least ${CA_REQUIRED_PROVINCES} of the ${CA_PROVINCE_IDS.length} provinces holding at least ${Math.round(CA_REQUIRED_POPULATION_SHARE * 100)}% of the population`;
  return "three-quarters of the regions";
}

export type RegionalRatificationVote = "approved" | "rejected";

export interface RegionalRatificationAssessment {
  status: "pending" | "ratified" | "failed";
  model: RegionalRatificationModel;
  approved: number;
  rejected: number;
  pending: number;
  requiredRegions: number;
  /** Set for the Canadian population-weighted formula. */
  approvedPopulationShare?: number;
  requiredPopulationShare?: number;
}

/**
 * Assess regional ratification from the votes cast so far. `regions` is the
 * eligible set (US states, Canadian provinces, or all regions for the generic
 * default) with their populations.
 */
export function assessRegionalRatification(
  model: RegionalRatificationModel,
  regions: { id: string; population: number }[],
  votes: Readonly<Record<string, RegionalRatificationVote>>
): RegionalRatificationAssessment {
  const total = regions.length;
  let approved = 0;
  let rejected = 0;
  let approvedPopulation = 0;
  let pendingPopulation = 0;
  let totalPopulation = 0;
  for (const region of regions) {
    const pop = Math.max(0, region.population);
    totalPopulation += pop;
    const vote = votes[region.id];
    if (vote === "approved") {
      approved++;
      approvedPopulation += pop;
    } else if (vote === "rejected") {
      rejected++;
    } else {
      pendingPopulation += pop;
    }
  }
  const pending = total - approved - rejected;

  if (model === "ca_provinces") {
    const approvedPopulationShare = totalPopulation > 0 ? approvedPopulation / totalPopulation : 0;
    const pendingPopulationShare = totalPopulation > 0 ? pendingPopulation / totalPopulation : 0;
    const ratified =
      approved >= CA_REQUIRED_PROVINCES && approvedPopulationShare >= CA_REQUIRED_POPULATION_SHARE;
    const failed =
      approved + pending < CA_REQUIRED_PROVINCES ||
      approvedPopulationShare + pendingPopulationShare < CA_REQUIRED_POPULATION_SHARE;
    return {
      status: ratified ? "ratified" : failed ? "failed" : "pending",
      model,
      approved,
      rejected,
      pending,
      requiredRegions: CA_REQUIRED_PROVINCES,
      approvedPopulationShare,
      requiredPopulationShare: CA_REQUIRED_POPULATION_SHARE,
    };
  }

  const requiredRegions = regionsThreeQuartersRequired(total);
  const ratified = requiredRegions > 0 && approved >= requiredRegions;
  const failed = requiredRegions === 0 || approved + pending < requiredRegions;
  return {
    status: ratified ? "ratified" : failed ? "failed" : "pending",
    model,
    approved,
    rejected,
    pending,
    requiredRegions,
  };
}

// ---------------------------------------------------------------------------
// World (RP) mode guard
// ---------------------------------------------------------------------------

export const UPPER_CHAMBER_AMENDMENT_RP_ERROR =
  "Constitutional amendments that create, activate or add a chamber are not available in World (RP) mode.";

/**
 * Upper-chamber amendments are a constitutional reform that adds a legislature,
 * so World / RP mode forbids them. Existing government-type reforms are not
 * governed by this guard and remain available in both modes.
 */
export function upperChamberAmendmentAllowed(regionMode: string | null | undefined): boolean {
  return regionMode !== "rp";
}

export function isUpperChamberReformProvisionLike(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "upper_chamber_reform"
  );
}

export function billHasUpperChamberReform(provisions: { type?: unknown }[] | undefined): boolean {
  return !!provisions?.some((provision) => provision.type === "upper_chamber_reform");
}

/** True when the country's config declares an upper chamber that can be reformed. */
export function countryHasUpperChamber(countryId: string): boolean {
  const config = (
    COUNTRY_CONFIGS as Record<string, { legislature?: { upperChamber?: unknown } } | undefined>
  )[countryId];
  return Boolean(config?.legislature?.upperChamber);
}

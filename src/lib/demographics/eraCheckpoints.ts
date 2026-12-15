/**
 * Historical realignments that shift how demographic groups vote as the eras pass
 * (Southern realignment, Civil Rights Act, Voting Rights Act, school prayer,
 * reapportionment, privacy, law and order). Each entry in ERA_CHECKPOINTS pulls
 * named census buckets in named states toward a target lean from a start year,
 * paced by Supreme Court outcomes; player legislation can push back
 * (applyCounterPressure).
 */
/**
 * Era Checkpoints: historical realignment gravity on `demographicDefaults.layer1PositionOverrides`.
 * Unlike legislation overlays (capped deviations that decay to 0 on lapse), checkpoints shift
 * Layer-1 bucket resting points permanently before cell leans are derived, while remaining
 * counterable by active legislation via `applyCounterPressure`. Can be gated by SCOTUS
 * `docketCases` (`affirmed` vs `diverged`).
 */
import type { CountryId } from "@/lib/constants/countries";
import { US_STATES } from "@/lib/constants";
import { yearToTurn } from "@/lib/scotus/turnConversion";
import { calendarTurn, type CalendarClock } from "@/lib/utils/gameDate";

/**
 * Layer-1 census `(dim, bucket)` target across `stateIds`: `dim` is in
 * `GRANULAR_DIMENSIONS` (`"race" | "age" | "education" | "wealth"`), `bucket`
 * is a key within `dim`, and `stateIds` scopes regional vs national application.
 */
export interface EraCheckpointTarget {
  /** BUCKET target — the Layer-1 census dimension (e.g. "race", "wealth"). Paired with `bucket`. */
  dim?: string;
  /** BUCKET target — the bucket key within `dim` (e.g. "white", "low"). Paired with `dim`. */
  bucket?: string;
  /** State ids this target applies to — a region's list for REGIONAL scope, `ALL_US_STATES` for NATIONAL. */
  stateIds: readonly string[];
  /**
   * `"economicLean" | "socialLean"` (on -5..+5) or `"turnout"` (durable 0-100 pp shift
   * via `applyDurableBucketTurnoutShift` for enfranchisement/suppression effects).
   */
  axis: "economicLean" | "socialLean" | "turnout";
  /**
   * Total shift accumulated across the FULL window if never contested. For
   * lean axes: signed on the shared -5..+5 axis (positive = rightward /
   * Republican, negative = leftward / Democratic). For `axis: "turnout"`:
   * signed percentage points (positive = enfranchisement/higher turnout,
   * negative = suppression) — see `TURNOUT_OVERLAY_DELTA_MIN/MAX` in
   * `durableRealignment.ts` for the accumulator's own bound.
   */
  totalShift: number;
}

/** All 50 US states — use as `stateIds` for a NATIONAL-scope checkpoint target. */
export const ALL_US_STATES: readonly string[] = US_STATES;

/**
 * US Census Bureau Midwest region, as used by this project's 1953 state seed
 * data (`region: "Midwest"` in `src/lib/countries/us/data/usStates1953.ts`).
 * Reference geography for "midwestern" checkpoint targets.
 */
export const MIDWEST_STATES = [
  "IA",
  "IL",
  "IN",
  "KS",
  "MI",
  "MN",
  "MO",
  "ND",
  "NE",
  "OH",
  "SD",
  "WI",
] as const;

/**
 * A metric condition read from a state's macro metrics each turn. The pull
 * lands in a state only on turns its gate is open, so a realignment tied to a
 * labour shock or a migration surge fires where and when the trigger metric
 * crosses its threshold, not on a calendar alone.
 */
export interface EraCheckpointGate {
  /** Dotted path into the macro metrics document, e.g. "economic.unemploymentRate". */
  metric: string;
  op: "gte" | "lte";
  threshold: number;
}

export interface EraCheckpoint {
  id: string;
  countryId: CountryId;
  title: string;
  /**
   * Optional SCOTUS docket case that gates/paces this checkpoint. When the
   * case is decided in `triggerDirection` (i.e. `outcome === "affirmed"`),
   * the checkpoint starts at the case's `decidedAtTurn` — a real ruling
   * kicking off a real shift. When the case decides the OPPOSITE way
   * (`outcome === "diverged"`), the checkpoint does not start early: it
   * falls back to `fallbackStartTurn`, modeling a differently-composed Court
   * measurably slowing history's pace rather than erasing it outright.
   */
  triggerCaseKey?: string;
  /** Turn to start on if there is no trigger case, the case hasn't decided yet, or it diverged. */
  fallbackStartTurn: number;
  /** Turns over which every target's `totalShift` is fully applied once started. */
  durationTurns: number;
  /**
   * Historical calendar years this checkpoint occupies (used by `checkpointBakedShifts.ts`
   * to deduplicate against interpolated era anchors, distinct from in-world `fallbackStartTurn`).
   */
  historicalWindow?: { startYear: number; endYear: number };
  targets: readonly EraCheckpointTarget[];
  /** `startingYear` of the worlds this checkpoint runs in. Defaults to 1953. */
  worldStartingYear?: number;
  /** When set, a state only receives the pull on turns this gate is open. */
  gate?: EraCheckpointGate;
}

/** Minimal shape this module needs from a `docketCases` document. */
export interface DocketCaseLookupEntry {
  status: "pending" | "decided";
  outcome?: "affirmed" | "diverged";
  decidedAtTurn?: number;
}

const STARTING_YEAR_1953 = 1953;

/** Deep South states carried Solid-South Democratic registration into 1953 (see
 * `STATE_POSITION_OVERRIDES["1953"]` in demographicCategories.ts) and were the
 * core of the post-Brown/Civil-Rights-Act white defection (Goldwater carried
 * five of these six in 1964). */
const DEEP_SOUTH_STATES = ["AL", "MS", "SC", "LA", "GA", "AR"] as const;

/**
 * The Southern realignment (1954-on): Brown v Board begins the fracture of
 * the Democratic Solid South; the 1964 Civil Rights Act / 1965 Voting Rights
 * Act complete the decisive break (Goldwater carries the Deep South in '64 —
 * the first Republican sweep of the region since Reconstruction). Modeled as
 * two coupled pulls: white Southern conservatives (race:white,
 * education:no_college, age:mature) drift Republican; Black and low-income
 * Southern voters (race:black, wealth:low) consolidate further Democratic.
 * No named officeholders: the trigger is a docket case key, the targets are
 * census buckets and states, matching this project's seeds-are-structure
 * convention.
 */
export const SOUTHERN_REALIGNMENT_CHECKPOINT: EraCheckpoint = {
  id: "southern-realignment-1954",
  countryId: "US",
  title: "Southern Realignment",
  triggerCaseKey: "brown-v-board-1954",
  // Fallback: Brown v. Board is `historicalOutcomeLocked` (see divergence.ts)
  // so this trigger always fires at its historical date in practice — but the
  // fallback stays authored (rather than removed) as the checkpoint's own
  // documented degrade path if a case is ever missing/undecided for any other
  // reason (e.g. a preset that omits the docket entirely). If it ever did need
  // it, the Civil Rights Act (1964) / Voting Rights Act (1965) era still drags
  // the region there — just later and slower.
  fallbackStartTurn: yearToTurn(1965, STARTING_YEAR_1953),
  // 15 years: 1954 (or the fallback year) through the end of Nixon's first
  // term — the sharpest, best-documented span of the defection.
  durationTurns: 15 * 48,
  historicalWindow: { startYear: 1954, endYear: 1969 },
  // Bucket targets only, with per-axis contributions summed:
  //   economicLean: race:white 6.8, education:no_college 2.8, age:mature 0.8,
  //     wealth:low -0.525, race:black -0.375
  //   socialLean:   race:white 5.85, education:no_college 2.55, age:mature 0.7,
  //     wealth:low -0.35, race:black -0.25, plus a -1.0 race:black countervail
  // Contributions on the same (dim, bucket, axis) are summed into one target;
  // the engine adds either way, one row per bucket just keeps the table readable.
  targets: [
    {
      dim: "race",
      bucket: "white",
      stateIds: DEEP_SOUTH_STATES,
      axis: "economicLean",
      totalShift: 6.8,
    },
    {
      dim: "race",
      bucket: "white",
      stateIds: DEEP_SOUTH_STATES,
      axis: "socialLean",
      totalShift: 5.85,
    },
    {
      dim: "education",
      bucket: "no_college",
      stateIds: DEEP_SOUTH_STATES,
      axis: "economicLean",
      totalShift: 2.8,
    },
    {
      dim: "education",
      bucket: "no_college",
      stateIds: DEEP_SOUTH_STATES,
      axis: "socialLean",
      totalShift: 2.55,
    },
    {
      dim: "age",
      bucket: "mature",
      stateIds: DEEP_SOUTH_STATES,
      axis: "economicLean",
      totalShift: 0.8,
    },
    {
      dim: "age",
      bucket: "mature",
      stateIds: DEEP_SOUTH_STATES,
      axis: "socialLean",
      totalShift: 0.7,
    },
    // Black Southern voters consolidate Democratic: the negative half of the
    // coupled pull.
    {
      dim: "wealth",
      bucket: "low",
      stateIds: DEEP_SOUTH_STATES,
      axis: "economicLean",
      totalShift: -0.525,
    },
    {
      dim: "wealth",
      bucket: "low",
      stateIds: DEEP_SOUTH_STATES,
      axis: "socialLean",
      totalShift: -0.35,
    },
    {
      dim: "race",
      bucket: "black",
      stateIds: DEEP_SOUTH_STATES,
      axis: "economicLean",
      totalShift: -0.375,
    },
    // race:black is the only bucket Black cells read that white cells do not.
    // The shared buckets above net-drag the Black electorate rightward, so
    // this explicit -1.0 consolidates it back on top of the folded -0.25.
    // White cells never read this bucket, so their shift is unchanged.
    {
      dim: "race",
      bucket: "black",
      stateIds: DEEP_SOUTH_STATES,
      axis: "socialLean",
      totalShift: -1.25,
    },
  ],
};

/**
 * Nationwide Black Democratic consolidation, 1964-on: the Civil Rights Act
 * (1964) and Voting Rights Act (1965) are STATUTES, not Court rulings — this
 * checkpoint has no `triggerCaseKey` at all, which is this project's marking
 * convention for "designated" permanent statute effects (see the module doc
 * comment's DESIGNATION note). Distinct from `SOUTHERN_REALIGNMENT_CHECKPOINT`
 * above: that one is regionally Southern; this one is the NATIONAL half of
 * the same historical moment — "Black voters consolidate Democratic
 * nationally" (not just in the states targeted by the Southern defection).
 * Expressed directly in the Layer-1 vocabulary (race:black), at every US state.
 */
/** Great Migration destinations: the northern/western industrial states whose
 * Black electorates were free to register and vote in the late 1950s, unlike
 * the VRA-era South (whose enfranchisement is the 1965 checkpoint's job). */
const NORTHERN_BLACK_ELECTORATE_STATES = [
  "NY",
  "NJ",
  "PA",
  "OH",
  "IL",
  "MI",
  "IN",
  "MO",
  "CA",
  "MD",
  "DE",
  "CT",
  "MA",
  "RI",
  "WI",
  "MN",
] as const;

/** Yankee New England: the old rock-ribbed Republican belt whose slow
 * Democratic drift begins in the late 1950s (the 1958 wave elections). */
const YANKEE_STATES = ["ME", "NH", "VT", "MA", "RI", "CT"] as const;

/**
 * Late-1950s compound drift between the 1953 seed and 1960: Northern Black consolidation,
 * 1958 labor swing, middle-class suburbanization, and Yankee New England shift.
 */
const ROAD_TO_1960_CHECKPOINT: EraCheckpoint = {
  id: "road-to-1960",
  countryId: "US",
  title: "The Road to 1960 — Late-Fifties Realignments",
  fallbackStartTurn: yearToTurn(1957, STARTING_YEAR_1953),
  durationTurns: 4 * 48, // 1957-1960 inclusive: Little Rock to the Kennedy-Nixon election
  historicalWindow: { startYear: 1957, endYear: 1961 },
  // Targets are (dim,bucket)-precise: this checkpoint moves the granular
  // electorate directly.
  targets: [
    // Northern Black consolidation: position and (urban-machine registration)
    // turnout, both modest against the VRA-era shifts that follow.
    {
      dim: "race",
      bucket: "black",
      stateIds: NORTHERN_BLACK_ELECTORATE_STATES,
      axis: "economicLean",
      totalShift: -1.0,
    },
    {
      dim: "race",
      bucket: "black",
      stateIds: NORTHERN_BLACK_ELECTORATE_STATES,
      axis: "socialLean",
      totalShift: -0.5,
    },
    {
      dim: "race",
      bucket: "black",
      stateIds: NORTHERN_BLACK_ELECTORATE_STATES,
      axis: "turnout",
      totalShift: 5,
    },
    // 1958 recession labor swing.
    {
      dim: "education",
      bucket: "no_college",
      stateIds: ALL_US_STATES,
      axis: "economicLean",
      totalShift: -0.75,
    },
    // Suburbanization counterweight: middle-class economics drift right.
    {
      dim: "wealth",
      bucket: "middle",
      stateIds: ALL_US_STATES,
      axis: "economicLean",
      totalShift: 0.6,
    },
    // Yankee New England leaves the Republican column, slowly.
    {
      dim: "race",
      bucket: "white",
      stateIds: YANKEE_STATES,
      axis: "economicLean",
      totalShift: -0.75,
    },
    {
      dim: "race",
      bucket: "white",
      stateIds: YANKEE_STATES,
      axis: "socialLean",
      totalShift: -0.25,
    },
  ],
};

export const NATIONAL_CIVIL_RIGHTS_ACT_CHECKPOINT: EraCheckpoint = {
  id: "national-civil-rights-act-1964",
  countryId: "US",
  title: "Civil Rights Act / Voting Rights Act — National Black Consolidation",
  // No triggerCaseKey: this is a STATUTE's own designated permanent effect,
  // not gated by any Docket case's outcome — see the doc comment above.
  fallbackStartTurn: yearToTurn(1964, STARTING_YEAR_1953),
  durationTurns: 10 * 48, // 1964-1974: the decisive consolidation decade
  historicalWindow: { startYear: 1964, endYear: 1974 },
  targets: [
    {
      dim: "race",
      bucket: "black",
      stateIds: ALL_US_STATES,
      axis: "economicLean",
      totalShift: -2.5,
    },
    { dim: "race", bucket: "black", stateIds: ALL_US_STATES, axis: "socialLean", totalShift: -1.5 },
  ],
};

/**
 * Voting Rights Act of 1965: durable turnout enfranchisement across six Deep South states
 * (modeled in two severity tiers: MS/AL full shift, LA/GA/SC/VA roughly half, separate from
 * national Black lean consolidation). Counterable by sustained `turnout` legislation.
 */
const VOTING_RIGHTS_ACT_ENFRANCHISEMENT_CHECKPOINT: EraCheckpoint = {
  id: "voting-rights-act-enfranchisement-1965",
  countryId: "US",
  title: "Voting Rights Act — Black Voter Enfranchisement",
  fallbackStartTurn: yearToTurn(1965, STARTING_YEAR_1953),
  durationTurns: 3 * 48, // 1965-1968: registration drives moved fast
  historicalWindow: { startYear: 1965, endYear: 1968 },
  targets: [
    // Mississippi, Alabama: the two steepest pre-Act suppression cases.
    {
      dim: "race",
      bucket: "black",
      stateIds: ["MS", "AL"],
      axis: "turnout",
      totalShift: 40,
    },
    // Louisiana, Georgia, South Carolina, Virginia: severe but starting from
    // a higher pre-Act base, so a smaller (but still historic) jump.
    {
      dim: "race",
      bucket: "black",
      stateIds: ["LA", "GA", "SC", "VA"],
      axis: "turnout",
      totalShift: 20,
    },
  ],
};

/**
 * Engel v. Vitale (1962, banned state-composed school prayer): a national
 * religious-conservative reaction, strongest in the South and Midwest.
 * Modeled as a national religious-conservative bucket nudge (race:white,
 * education:no_college) PLUS an additional regional (Deep South + Midwest)
 * top-up on the same buckets and axis: a SCOTUS ruling with BOTH national and
 * regional components. Composition-driven, so a differently-composed Court
 * that upheld school prayer delays this checkpoint to its fallback.
 */
const ENGEL_SCHOOL_PRAYER_CHECKPOINT: EraCheckpoint = {
  id: "engel-school-prayer-1962",
  countryId: "US",
  title: "Engel v. Vitale — Religious-Conservative Reaction",
  triggerCaseKey: "engel-v-vitale-1962",
  fallbackStartTurn: yearToTurn(1963, STARTING_YEAR_1953),
  durationTurns: 8 * 48,
  historicalWindow: { startYear: 1963, endYear: 1971 },
  // National baseline plus a South and Midwest top-up, split across
  // race:white (0.6) and education:no_college (0.4).
  targets: [
    // National baseline (all US states).
    { dim: "race", bucket: "white", stateIds: ALL_US_STATES, axis: "socialLean", totalShift: 0.6 },
    {
      dim: "education",
      bucket: "no_college",
      stateIds: ALL_US_STATES,
      axis: "socialLean",
      totalShift: 0.4,
    },
    // Regional top-up: strongest in the South and Midwest.
    {
      dim: "race",
      bucket: "white",
      stateIds: [...DEEP_SOUTH_STATES, ...MIDWEST_STATES],
      axis: "socialLean",
      totalShift: 0.6,
    },
    {
      dim: "education",
      bucket: "no_college",
      stateIds: [...DEEP_SOUTH_STATES, ...MIDWEST_STATES],
      axis: "socialLean",
      totalShift: 0.4,
    },
  ],
};

/**
 * Reynolds v. Sims (1964, "one person, one vote" for state legislatures).
 * Forced reapportionment shifts weight/representation from rural to
 * urban/suburban voters, which this lean-based mechanism does not model.
 * This checkpoint models only the LEAN-shaped ECHO: newly-empowered urban
 * working-class Midwest voters (proxied by `wealth:low`, since "urban working
 * class" has no single Layer-1 bucket) drift modestly Democratic once their
 * votes carry proportionate weight. An explicit small proxy, not a full model.
 */
export const REYNOLDS_REAPPORTIONMENT_CHECKPOINT: EraCheckpoint = {
  id: "reynolds-reapportionment-1964",
  countryId: "US",
  title: "Reynolds v. Sims — Reapportionment (lean proxy)",
  triggerCaseKey: "reynolds-v-sims-1964",
  fallbackStartTurn: yearToTurn(1966, STARTING_YEAR_1953),
  durationTurns: 8 * 48,
  historicalWindow: { startYear: 1966, endYear: 1974 },
  targets: [
    {
      dim: "wealth",
      bucket: "low",
      stateIds: MIDWEST_STATES,
      axis: "economicLean",
      totalShift: -1.0,
    },
  ],
};

/**
 * Griswold v. Connecticut (1965, marital-privacy right): younger and urban
 * voters nationally (Catholic cross-pressure noted in the historical
 * grounding is not modeled — there is no religion dimension in the Layer-1
 * cell vocabulary, race/age/education/wealth only; see `GRANULAR_DIMENSIONS`).
 * Modeled as a national `age:young` bucket target. Composition-driven.
 */
const GRISWOLD_PRIVACY_CHECKPOINT: EraCheckpoint = {
  id: "griswold-privacy-1965",
  countryId: "US",
  title: "Griswold v. Connecticut — Privacy Realignment",
  triggerCaseKey: "griswold-v-connecticut-1965",
  fallbackStartTurn: yearToTurn(1966, STARTING_YEAR_1953),
  durationTurns: 8 * 48,
  historicalWindow: { startYear: 1966, endYear: 1974 },
  targets: [
    { dim: "age", bucket: "young", stateIds: ALL_US_STATES, axis: "socialLean", totalShift: -1.0 },
  ],
};

/**
 * Miranda v. Arizona (1966, mandated custodial-interrogation warnings):
 * law-and-order salience rising among suburban and working-class voters
 * nationally (per the historical grounding note). `wealth:middle` is the
 * closest single Layer-1 bucket proxy for "suburban"; `education:no_college`
 * for "working class" — both nudged modestly toward order/security. Bundles
 * Mapp v. Ohio's (1961) same criminal-procedure salience rather than
 * authoring a near-duplicate second checkpoint keyed to a different case.
 * Composition-driven.
 */
const MIRANDA_LAW_AND_ORDER_CHECKPOINT: EraCheckpoint = {
  id: "miranda-law-and-order-1966",
  countryId: "US",
  title: "Miranda v. Arizona — Law-and-Order Salience",
  triggerCaseKey: "miranda-v-arizona-1966",
  fallbackStartTurn: yearToTurn(1967, STARTING_YEAR_1953),
  durationTurns: 8 * 48,
  historicalWindow: { startYear: 1967, endYear: 1975 },
  targets: [
    {
      dim: "wealth",
      bucket: "middle",
      stateIds: ALL_US_STATES,
      axis: "socialLean",
      totalShift: 0.75,
    },
    {
      dim: "education",
      bucket: "no_college",
      stateIds: ALL_US_STATES,
      axis: "socialLean",
      totalShift: 0.75,
    },
  ],
};

/** Starting year of the modern worlds the 2027-2050 realignments run in. */
const MODERN_WORLD_STARTING_YEAR = 2027;

interface ModernRealignmentSpec {
  id: string;
  title: string;
  startYear: number;
  durationYears: number;
  gate?: EraCheckpointGate;
  /** Every shift is signed on the shared -5..+5 lean axis, summed over the full window. */
  shifts: readonly {
    dim: string;
    bucket: string;
    axis: "economicLean" | "socialLean";
    totalShift: number;
  }[];
}

/**
 * Every number behind the modern realignments, in one place. Turn-by-turn the
 * pull is `totalShift / (durationYears * 48)`, and a player's own legislation
 * still nets against it like any other checkpoint. All are national pulls on
 * Layer-1 census buckets.
 */
export const MODERN_REALIGNMENT_SPECS: readonly ModernRealignmentSpec[] = [
  {
    // Degree holders drift left and non-degree voters right, wherever enough adults hold degrees
    // for the divide to be visible.
    id: "education-polarisation-2028",
    title: "Education Polarisation",
    startYear: 2028,
    durationYears: 22,
    gate: { metric: "population.tertiaryAttainment", op: "gte", threshold: 30 },
    shifts: [
      { dim: "education", bucket: "graduate", axis: "socialLean", totalShift: -1.0 },
      { dim: "education", bucket: "college", axis: "socialLean", totalShift: -0.8 },
      { dim: "education", bucket: "no_college", axis: "socialLean", totalShift: 1.2 },
      { dim: "education", bucket: "no_college", axis: "economicLean", totalShift: -0.4 },
    ],
  },
  {
    // Younger cohorts replace older ones: more pro-climate and pro-housing-supply, ungated because
    // cohort replacement happens everywhere.
    id: "cohort-replacement-2028",
    title: "Generational Replacement",
    startYear: 2028,
    durationYears: 22,
    shifts: [
      { dim: "age", bucket: "young", axis: "socialLean", totalShift: -1.0 },
      { dim: "age", bucket: "young", axis: "economicLean", totalShift: -0.6 },
      { dim: "age", bucket: "mid", axis: "socialLean", totalShift: -0.3 },
      { dim: "age", bucket: "senior", axis: "socialLean", totalShift: 0.4 },
    ],
  },
  {
    // Places where unemployment runs high after automation swing populist: economically left,
    // socially right.
    id: "automation-populism-2030",
    title: "Automation Populist Swing",
    startYear: 2030,
    durationYears: 12,
    gate: { metric: "economic.unemploymentRate", op: "gte", threshold: 6.5 },
    shifts: [
      { dim: "wealth", bucket: "low", axis: "economicLean", totalShift: -1.0 },
      { dim: "wealth", bucket: "low", axis: "socialLean", totalShift: 0.8 },
      { dim: "education", bucket: "no_college", axis: "economicLean", totalShift: -0.8 },
      { dim: "education", bucket: "no_college", axis: "socialLean", totalShift: 0.8 },
    ],
  },
  {
    // Migration becomes a first-order issue where realized net migration runs well above the
    // typical annual rate.
    id: "migration-salience-2030",
    title: "Migration Salience",
    startYear: 2030,
    durationYears: 8,
    gate: { metric: "population.realizedMigrationRate", op: "gte", threshold: 0.8 },
    shifts: [
      { dim: "education", bucket: "no_college", axis: "socialLean", totalShift: 0.8 },
      { dim: "age", bucket: "mature", axis: "socialLean", totalShift: 0.6 },
      { dim: "age", bucket: "senior", axis: "socialLean", totalShift: 0.6 },
      { dim: "wealth", bucket: "middle", axis: "socialLean", totalShift: 0.3 },
    ],
  },
];

function requireFinite(value: number, label: string): number {
  if (!Number.isFinite(value))
    throw new Error(`Modern realignment ${label} is not a finite number`);
  return value;
}

/** Builds a registered checkpoint from its spec. Throws on any missing or non-finite number. */
export function buildModernRealignment(spec: ModernRealignmentSpec): EraCheckpoint {
  if (spec.shifts.length === 0) throw new Error(`Modern realignment ${spec.id} has no shifts`);
  if (spec.gate) requireFinite(spec.gate.threshold, `${spec.id} gate threshold`);
  return {
    id: spec.id,
    countryId: "US",
    title: spec.title,
    worldStartingYear: MODERN_WORLD_STARTING_YEAR,
    fallbackStartTurn: yearToTurn(
      requireFinite(spec.startYear, `${spec.id} startYear`),
      MODERN_WORLD_STARTING_YEAR
    ),
    durationTurns: requireFinite(spec.durationYears, `${spec.id} durationYears`) * 48,
    ...(spec.gate && { gate: spec.gate }),
    targets: spec.shifts.map((shift) => ({
      dim: shift.dim,
      bucket: shift.bucket,
      stateIds: ALL_US_STATES,
      axis: shift.axis,
      totalShift: requireFinite(shift.totalShift, `${spec.id} ${shift.dim}:${shift.bucket} shift`),
    })),
  };
}

export const MODERN_REALIGNMENT_CHECKPOINTS: readonly EraCheckpoint[] =
  MODERN_REALIGNMENT_SPECS.map(buildModernRealignment);

/** Whether a checkpoint runs in a world that started in `startingYear`. */
export function checkpointRunsInWorld(checkpoint: EraCheckpoint, startingYear: number): boolean {
  return (checkpoint.worldStartingYear ?? STARTING_YEAR_1953) === startingYear;
}

function readMetricPath(doc: unknown, path: string): number | undefined {
  let cursor: unknown = doc;
  for (const key of path.split(".")) {
    if (cursor === null || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[key];
  }
  const value = (cursor as { value?: unknown } | null | undefined)?.value;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Whether a gate is open for a state's macro metrics. An unreadable metric keeps the gate shut. */
export function isCheckpointGateOpen(
  gate: EraCheckpointGate | undefined,
  metrics: unknown
): boolean {
  if (!gate) return true;
  const value = readMetricPath(metrics, gate.metric);
  if (value === undefined) return false;
  return gate.op === "gte" ? value >= gate.threshold : value <= gate.threshold;
}

/**
 * Era-agnostic checkpoint registry. Declaring a new era's checkpoints (a 1979
 * or 1991 world's own realignments) means adding entries here — no new
 * engine code required; `eraCheckpointTurn.ts` reads this list generically.
 */
export const ERA_CHECKPOINTS: readonly EraCheckpoint[] = [
  SOUTHERN_REALIGNMENT_CHECKPOINT,
  ROAD_TO_1960_CHECKPOINT,
  NATIONAL_CIVIL_RIGHTS_ACT_CHECKPOINT,
  VOTING_RIGHTS_ACT_ENFRANCHISEMENT_CHECKPOINT,
  ENGEL_SCHOOL_PRAYER_CHECKPOINT,
  REYNOLDS_REAPPORTIONMENT_CHECKPOINT,
  GRISWOLD_PRIVACY_CHECKPOINT,
  MIRANDA_LAW_AND_ORDER_CHECKPOINT,
  ...MODERN_REALIGNMENT_CHECKPOINTS,
];

/**
 * Resolve the turn a checkpoint actually starts on, given the (optional)
 * decided state of its trigger docket case. Pure — the caller fetches the
 * docket case.
 */
export function resolveCheckpointStartTurn(
  checkpoint: EraCheckpoint,
  docketCase: DocketCaseLookupEntry | undefined,
  /**
   * Pre-iteration clock, so both branches return a turn in the SAME space.
   * `fallbackStartTurn` is a CALENDAR turn but `decidedAtTurn` is a raw game
   * turn; on worlds with a founding phase they differ by a game year. Omitted
   * (or empty) on worlds with no founding phase, where it is identity.
   */
  clock?: CalendarClock
): number {
  if (!checkpoint.triggerCaseKey) return checkpoint.fallbackStartTurn;
  if (!docketCase || docketCase.status !== "decided") return checkpoint.fallbackStartTurn;
  if (docketCase.outcome === "affirmed" && typeof docketCase.decidedAtTurn === "number") {
    return calendarTurn(docketCase.decidedAtTurn, clock);
  }
  // Diverged (or a decided case missing decidedAtTurn, defensively): the
  // Court-driven trigger didn't fire this time — use the slower fallback.
  return checkpoint.fallbackStartTurn;
}

/** Whether a checkpoint is currently inside its active window. */
export function isCheckpointActive(
  checkpoint: EraCheckpoint,
  startTurn: number,
  currentTurn: number
): boolean {
  return currentTurn >= startTurn && currentTurn < startTurn + checkpoint.durationTurns;
}

/** Flat per-turn magnitude a target contributes while its checkpoint is active. */
export function computeCheckpointRawDelta(
  target: EraCheckpointTarget,
  checkpoint: EraCheckpoint
): number {
  if (checkpoint.durationTurns <= 0) return 0;
  return target.totalShift / checkpoint.durationTurns;
}

/**
 * How strongly an opposing per-turn legislative shift (the SAME
 * `calculateDemographicShiftsByTarget` output real laws already produce)
 * cancels a checkpoint's pull. 1.0 = a countervailing law fighting the
 * checkpoint 1-for-1 fully cancels it, and a strong enough sustained law can
 * outright reverse it for that turn — this is the "beatable" half of gravity,
 * not rails: a player campaigning hard enough against the tide can hold a
 * targeted state.
 */
const COUNTER_PRESSURE_MULTIPLIER = 1;

/**
 * Net a checkpoint's raw per-turn delta against an opposing legislative shift
 * already being applied to the SAME group+axis this turn. Same-direction
 * pressure (legislation reinforcing the checkpoint) is not counted — only
 * pressure pushing the OPPOSITE way offsets it, and it can fully cancel or
 * reverse the raw delta.
 */
export function applyCounterPressure(rawDelta: number, counterShiftPerTurn: number): number {
  if (rawDelta === 0 || counterShiftPerTurn === 0) return rawDelta;
  const opposes = Math.sign(rawDelta) !== Math.sign(counterShiftPerTurn);
  if (!opposes) return rawDelta;
  return rawDelta + counterShiftPerTurn * COUNTER_PRESSURE_MULTIPLIER;
}

/**
 * Apply one turn's net delta to a lean value, clamped to the shared axis.
 * Re-exported from `durableRealignment.ts` (kept under this name here for
 * every existing import of the checkpoint engine): checkpoints are one of
 * three durable-relocation channels now (alongside designated legislation and
 * the SCOTUS demographic-signal consumer) sharing this exact clamp step.
 */
export { applyDurableStep as applyCheckpointStep } from "./durableRealignment";

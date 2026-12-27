import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import { states } from "./usStates";
import { isUsPartyOrganizationJurisdiction } from "@/lib/constants/states";
import { ELECTION_2020_MARGIN, marginToLean } from "@/lib/data/2020ElectionResults";
import { ELECTION_1988_MARGIN } from "@/lib/data/1988ElectionResults";
import { ELECTION_1980_MARGIN } from "@/lib/data/1980ElectionResults";
import { ELECTION_2000_MARGIN } from "@/lib/data/2000ElectionResults";
import { ELECTION_2008_MARGIN } from "@/lib/data/2008ElectionResults";
import { ELECTION_2024_MARGIN } from "@/lib/data/2024ElectionResults";
import { OPENING_2027_MARGIN } from "@/lib/data/2027OpeningMargins";
import { ELECTION_1952_MARGIN } from "@/lib/data/1952ElectionResults";

/**
 * Per-preset presidential-margin baseline. Each era anchors its state lean
 * (and initial party Org) to the presidential election nearest the era start.
 * Keep in sync with ELECTION_BASELINES in
 * src/lib/seeds/calibration/electionBaselines.ts, which the seed-readiness
 * audit uses to score derived leans against the same election.
 */
const PRESET_MARGINS: Record<string, Record<string, number>> = {
  // NOTE: for 1953 the initial Org from these margins is subsequently
  // overwritten by `seedRegistrationLanes` (registrationLanes1953 curates
  // per-state lanes), so this entry mainly keeps the lean fallback and the
  // seed-readiness election baseline era-correct instead of 2020-shaped.
  "1953-default": ELECTION_1952_MARGIN,
  "1979-default": ELECTION_1980_MARGIN,
  "1991-default": ELECTION_1988_MARGIN,
  "1999-default": ELECTION_2000_MARGIN,
  "2007-default": ELECTION_2008_MARGIN,
  "2019-default": ELECTION_2020_MARGIN,
  "2023-default": ELECTION_2024_MARGIN,
  "2027-default": OPENING_2027_MARGIN,
};

/**
 * Select the presidential-margin baseline for a given reset preset.
 * Unknown presets fall back to 2020 (the original behavior).
 */
export function marginsForPreset(presetId: string): Record<string, number> {
  return PRESET_MARGINS[presetId] ?? ELECTION_2020_MARGIN;
}

/** Derive lean from a margins table. Positive lean = red, negative = blue. */
function stateLean(stateId: string, margins: Record<string, number>): number {
  const margin = margins[stateId];
  return margin !== undefined ? marginToLean(margin) : 0;
}

// Constants for organization calculations
const BASELINE_ORG = 25;
const ORG_BONUS_PER_LEAN = 7;

// US major party sequentialIds (assigned during seed: democrat=1, republican=2)
const DEMOCRAT_SEQ_ID = "1";
const REPUBLICAN_SEQ_ID = "2";

/**
 * Which seeded party each generated sequentialId stands for.
 *
 * The ids above are only correct in a world whose roster still matches the
 * seed. A live world can retire or rename a seeded party — production has
 * sequentialId 2 as the Farmer-Labor Party with the Republicans at 6 — so any
 * caller writing these rows into a running world must remap them onto the
 * party it actually resolves for each abbreviation. See
 * `seedAdmittedStatePolitics`, where not remapping handed FLP the Republicans'
 * starting organisation in Alaska and Hawaii.
 */
export const MAJOR_PARTY_ABBR_BY_SEQ_ID: Readonly<Record<string, string>> = {
  [DEMOCRAT_SEQ_ID]: "DEM",
  [REPUBLICAN_SEQ_ID]: "REP",
};

/**
 * The seeded ids `buildMajorPartyOrgsForState` emits, derived from the mapping
 * above so the two can never fall out of step: a party added to the mapping is
 * generated, and a generated party always has an abbreviation for callers that
 * must remap it onto a live roster.
 */
const MAJOR_PARTY_SEQ_IDS = Object.keys(MAJOR_PARTY_ABBR_BY_SEQ_ID);

/**
 * Calculate initial party org from state political lean (non-zero-sum).
 * Each party has a baseline presence plus bonus in favorable states.
 *
 * Range: 25 (baseline-only) to 60 (max lean bonus). No per-party cap —
 * the state-wide Org pool sum constraint (Σ party Org + Unaffiliated Org
 * = 100) is the only upper bound, enforced elsewhere.
 *
 * @param politicalLean - State's political lean (-5 to +5)
 * @param partySeqId - Party sequentialId string
 * @returns Initial organization value
 */
function calculateInitialOrg(politicalLean: number, partySeqId: string): number {
  let org = BASELINE_ORG;

  if (partySeqId === DEMOCRAT_SEQ_ID) {
    // Democrats get bonus in blue states (negative lean)
    org += Math.max(0, -politicalLean) * ORG_BONUS_PER_LEAN;
  } else if (partySeqId === REPUBLICAN_SEQ_ID) {
    // Republicans get bonus in red states (positive lean)
    org += Math.max(0, politicalLean) * ORG_BONUS_PER_LEAN;
  } else {
    // Third parties start at 0
    return 0;
  }

  return org;
}

/**
 * Generate StatePartyOrg entries for all states and major parties for a
 * given reset preset. The preset selects the presidential-margin baseline
 * used to compute state lean (and therefore initial Org). After this seed
 * runs, `seedRegistrationLanes` overwrites `organization` (and sets
 * `registration`) per the preset's curated lane templates.
 *
 * Territorial chapters exist before statehood. They elect only party leadership;
 * statehood still gates public offices and legislative elections separately.
 */
export function generateStatePartyOrg(
  presetId: string = "2019-default"
): Omit<StatePartyOrg, "createdAt" | "updatedAt">[] {
  const margins = marginsForPreset(presetId);
  const entries: Omit<StatePartyOrg, "createdAt" | "updatedAt">[] = [];

  for (const state of states) {
    // DC hosts party committees and presidential registration despite having
    // no congressional or gubernatorial seats. Public-office election code
    // applies the narrower `isUsElectoralState` predicate separately.
    if (!isUsPartyOrganizationJurisdiction(state._id)) continue;
    entries.push(...buildMajorPartyOrgsForState(state._id, presetId, margins));
  }

  return entries;
}

/**
 * Dem + Rep `statePartyOrg` rows for one state. Used by the seed sweep and by
 * statehood admission when a territory joins the Union mid-game.
 */
export function buildMajorPartyOrgsForState(
  stateId: string,
  presetId: string = "2019-default",
  margins: Record<string, number> = marginsForPreset(presetId)
): Omit<StatePartyOrg, "createdAt" | "updatedAt">[] {
  if (!isUsPartyOrganizationJurisdiction(stateId)) return [];
  const lean = stateLean(stateId, margins);
  return MAJOR_PARTY_SEQ_IDS.map((partyId) => ({
    _id: `${stateId}_${partyId}`,
    countryId: "US" as const,
    stateId,
    partyId,
    organization: calculateInitialOrg(lean, partyId),
    chairId: null,
    viceChairId: null,
    treasurerId: null,
    treasury: 0,
    stateTaxRate: 0,
    politicalStrength: 0,
    hasPresence: true,
    consecutiveLosses: 0,
  }));
}

/**
 * Default (2019-preset) statePartyOrg array. Preserved for backward
 * compatibility with code paths that import the array directly rather
 * than calling `generateStatePartyOrg(preset)`. Prefer the function form
 * for preset-aware seeding.
 */
export const statePartyOrg = generateStatePartyOrg("2019-default");

export default statePartyOrg;

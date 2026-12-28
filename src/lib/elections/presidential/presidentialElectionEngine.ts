import { tallyPublicationFilter } from "@/lib/elections/tallyPublication";
export { initPresidentVoteTally } from "@/lib/elections/presidential/presidentTallyInitialization";
/**
 * How the presidential election is decided and who is on track to win. Votes
 * accumulate per state (and per Maine and Nebraska district) each turn through
 * accumulatePresidentVoteTurn using the swing-flow model. Frozen legacy
 * rulesets retain the post-distribution lean nudge; current rules rely on the
 * demographic substrate and add bounded local tactical movement. Independents
 * pay INDEPENDENT_VOTE_PENALTY, and the tally started by initPresidentVoteTally
 * resolves the Electoral College.
 */

import { turnoutForElection } from "@/lib/campaignTargeting/rules";

/**
 * Presidential election vote accumulation and tally initialization.
 * Per-state (and ME/NE district) vote accumulation; Electoral College resolution.
 */

import { getDb } from "@/lib/mongodb";
import { ObjectId, type Db } from "mongodb";

import type { State } from "@/lib/db/types/state";
import type { VoteTurnSnapshot } from "@/lib/db/types/voteTally";
import { UNIT_LEAN } from "@/lib/constants/states";
import { loadApportionment } from "@/lib/elections/apportionment";
import { fetchEnrichedCandidates } from "@/lib/elections/engine/candidateEnrichment";
import {
  turnVoteWeight,
  resolveTurnWindow,
  ELECTION_DAY_TURNS,
  RAMP_TURNS,
} from "@/lib/elections/engine/voteCalculations";
import {
  PARTY_STRENGTH_BY_OFFICE,
  PRESIDENTIAL_SPOILER_RATE,
} from "@/lib/elections/engine/constants";
import { distributeVotesBySwingFlow } from "@/lib/elections/engine/voteDistributionSwingFlow";
import {
  createLedgerSink,
  assembleNationalLedger,
  type FactorLedgerSnapshot,
} from "@/lib/elections/engine/factorLedger";
import { withShareMoves } from "@/lib/elections/rules/factorShareMoves";
import { type CountryId } from "@/lib/constants/countries";
import { getCountryState } from "@/lib/countryState";
import {
  getAllStateApprovalsForElection,
  loadStateApprovalsForElection,
} from "@/lib/utils/getStateApprovalForElection";
import { resolvePresidentApproval } from "@/lib/elections/engine/presidentialCoattail";
import {
  democraticHealthPressure,
  type DemocraticHealthElectionSnapshot,
} from "@/lib/elections/engine/democraticHealth";
import { democraticHealthLabel } from "@/lib/governanceStyle/score";
import { loadDemocraticHealth } from "@/lib/governanceStyle/loadDemocraticHealth";
import { loadActivePresidentialHealthReliefPct } from "@/lib/events/substrate/countryModifiers";
import {
  buildAccountabilityModifierByParty,
  CANDIDATE_IMPEACHMENT_DRAG,
  loadCountryAccountability,
} from "@/lib/elections/engine/governingAccountability";
import {
  loadUnionSignalsByCountry,
  unionWorkingClassTurnoutBoostByBucket,
} from "@/lib/elections/engine/unionMobilization";
import {
  applyVotingRecordPositions,
  loadNationalBillVoteRecords,
} from "@/lib/elections/engine/votingRecordPosition";
import {
  applyReferendumShift,
  computeEconomicReferendum,
  type ReferendumResult,
} from "@/lib/elections/engine/economicReferendum";
import { loadReferendumInputs } from "@/lib/elections/referendumInputs";
import { loadResponseCredit } from "@/lib/elections/responseCredit";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { getPresidentialConsecutiveTerms } from "@/lib/elections/resolution/presidentialTenureLedger";

import { BASE_APPROVAL } from "@/lib/utils/governmentApproval";
import { getStateLean } from "@/lib/utils/demographics";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import {
  scalePoolToRegistered,
  capTurnSliceToRemainingElectorate,
  scaleTurnSliceToCeiling,
} from "@/lib/elections/engine/resolvedTurnout";
import { campaignStrengthVoteMultiplier } from "@/lib/campaigns/campaignStrength";
import {
  presidentialRulesetFor,
  type PresidentialRuleset,
} from "@/lib/elections/presidentialRuleset";
import {
  applyTacticalMovement,
  blendIncumbentApproval,
  isClosingVotingTurn,
} from "@/lib/elections/presidentialGeneralRules";
import { getGroundGameSwingBonus, getGroundGameGotvBonus } from "@/lib/campaigns/opsEffects";
import {
  buildFieldOfficeMultiplier,
  loadFieldOfficesForElection,
} from "@/lib/campaigns/fieldOffices/engine";
import { loadPartyGroupFavorability } from "@/lib/governorOffice/address/partyGroupFavorabilityLoader";
import {
  buildGranularElectorateSubstrate,
  campaignContactByBucket,
} from "@/lib/demographics/granularElectorate";
import { loadDemographicsV2Preload } from "@/lib/elections/engine/demographicsV2Preload";
import { summarizeParticipation, type ParticipationSummary } from "@/lib/demographics/v2/rules";
import { demographicsV2CalibrationForCountry } from "@/lib/demographics/v2/calibration";
import { demographicsRegionKey } from "@/lib/demographics/v2/rules/regionKey";
import { eraYearContextFromGameState } from "@/lib/era/context";
import { getEraMonetaryBaseline } from "@/lib/constants/monetaryEra";
import { MONETARY_BASELINES } from "@/lib/constants/currencies";
import { getStartingYearForPreset } from "@/lib/constants/turnTime";
import { planTurnSlice, sameTurnSliceParts } from "@/lib/elections/rules/turnSlice";
import { loadRegionalBonusMapsWithLookup } from "@/lib/primaryRegionalBonusLoader";
import { campaignStrengthLookupKey } from "@/lib/campaigns/suspendEndorseLifecycle";
import { computeSuspendTransferFraction } from "@/lib/campaigns/suspendEndorseAffinity";
import {
  applyEndorsementOrgBoosts,
  endorsementCredibilityMultiplier,
  type EndorsementOrgLink,
} from "@/lib/campaigns/endorsementActivation";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import {
  nationalRegistrationShares,
  nomineeNationalInfluence,
} from "@/lib/elections/presidential/nomineeReachFloor";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { playerEndorsementsCollection } from "@/lib/db/repositories/playerEndorsements";
import { demographicDefaultsCollection } from "@/lib/db/repositories/demographicDefaults";
import { governorEndorsementsCollection } from "@/lib/db/repositories/governorEndorsements";
import { stateRegistrationPoolCollection } from "@/lib/db/repositories/stateRegistrationPool";

/** Vote multiplier applied in a state when its sitting governor has endorsed
 *  the candidate. Half of the VP-home-state effect — a real in-state lift
 *  without overwhelming demographics + lean + ground game contributions.
 *  Multiple co-state endorsements (rare) stack multiplicatively at the same
 *  rate, which is acceptable since governors are single-seat. */
const GOVERNOR_ENDORSEMENT_STATE_BONUS = 1.015;

/** Independent candidate vote penalty (0.3 = 70% reduction). */
export const INDEPENDENT_VOTE_PENALTY = 0.3;

/** Per-point lean coefficient for full states (- was 0.25). */
export const STATE_LEAN_STRENGTH = 0.1;
/** Per-point lean coefficient for ME/NE congressional districts (their
 *  UNIT_LEAN values span only ±0.25, so the effect is already ≤ ±7.5%). */
export const DISTRICT_LEAN_STRENGTH = 0.3;
/** Clamp band for the lean multiplier — at most a 1.5:1 two-party swing. */
export const LEAN_MULT_MIN = 0.8;
export const LEAN_MULT_MAX = 1.2;

/**
 * State/district partisan-lean vote multiplier for the presidential general.
 *
 * State lean is already priced into appeal, so this double-counts partisanship,
 * but winner-take-all geography is real: a deep-red state should not read as a
 * national tossup when a large field fragments the vote. Kept at tiebreaker
 * scale (coefficient 0.10, clamped to [0.8, 1.2]) rather than the old 3:1 shape.
 * House/Senate races apply no such multiplier.
 *
 * @param lean display lean of the unit (≈ −2.5..+2.5 for US states)
 * @param epSign sign of the candidate's economic/social position (+1 right, −1 left)
 * @param isDistrict true for ME/NE congressional-district units (UNIT_LEAN)
 */
export function leanVoteMultiplier(lean: number, epSign: number, isDistrict: boolean): number {
  const strength = isDistrict ? DISTRICT_LEAN_STRENGTH : STATE_LEAN_STRENGTH;
  const leanMult = 1 + lean * epSign * strength;
  return Math.min(LEAN_MULT_MAX, Math.max(LEAN_MULT_MIN, leanMult));
}

const PRESIDENTIAL_FALLBACK_STATES: Record<string, State> = {
  DC: {
    _id: "DC",
    countryId: "US",
    regionType: "state",
    name: "District of Columbia",
    population: 689_545,
    gdp: 0,
    houseDistricts: 0,
    stateSenateSeats: 0,
    region: "Northeast",
  },
};

/**
 * Get the state ID to use for demographics for a given electoral unit.
 * Regular states: use stateId. ME/NE districts: use parent state (ME or NE).
 */
function getDemographicsStateId(unit: { unitId: string; stateId: string }): string {
  return unit.stateId;
}

function resolveElectoralUnitState(
  stateMap: Map<string, State>,
  stateId: string
): State | undefined {
  return stateMap.get(stateId) ?? PRESIDENTIAL_FALLBACK_STATES[stateId];
}

/**
 * Accumulate one turn of presidential votes across all electoral units.
 */
/**
 * Calibration hooks for {@link accumulatePresidentVoteTurn}. Production passes
 * nothing and behaves exactly as before; the replay harness
 * (`scripts/sim/incumbency-approval-replay.ts`) uses these to run the real
 * engine twice over identical inputs and diff the result.
 */
export interface PresidentVoteTurnCalibration {
  /** Compute everything, persist nothing, and return the payload. */
  dryRun?: boolean;
  /**
   * Which approval feeds the directional incumbency driver.
   *   "national" — legacy: one stored national approval, identical in every unit.
   *   "state"    — the approval of the state the votes are being cast in.
   *   "blend"    — ruleset-weighted national/state blend.
   * Defaults to the frozen ruleset behavior.
   */
  incumbentApprovalSource?: "national" | "state" | "blend";
  /** Override `INCUMBENCY_APPROVAL_PIVOT` for this run. */
  incumbencyApprovalPivot?: number;
  /**
   * Force a candidate's favorability to a given value, keyed by candidateId,
   * applied after enrichment. Used to measure what a coordinated
   * support/attack campaign is actually worth in votes, since favorability is
   * a straight multiplier on the whole vote via `approvalScalar`.
   */
  favorabilityOverride?: Record<string, number>;
  /**
   * Force a candidate's national influence (presidential reach), keyed by
   * candidateId, applied after enrichment. Prices name-recognition rules
   * against identical live inputs. No-op in production.
   */
  nationalInfluenceOverride?: Record<string, number>;
  /**
   * Scale on the economic-referendum share shift. 1 = production, 0 disables
   * the channel entirely. Used by `scripts/sim/economic-referendum-replay.ts`
   * to A/B the channel against the identical live inputs.
   */
  referendumScale?: number;
  /**
   * Dry-run-only presidential-general knobs for deterministic A/B simulation.
   * Production calls ignore this field even if it is supplied accidentally.
   */
  rulesetOverride?: Partial<
    Pick<
      PresidentialRuleset,
      | "campaignStrengthMaxBonus"
      | "applyExplicitLeanMultiplier"
      | "tacticalMovementRate"
      | "incumbentApprovalStateWeight"
      | "generalNomineeReachFloorNI"
    >
  >;
}

/** What a dry run hands back: enough to score winners and measure share deltas. */
export interface PresidentVoteTurnDryRun {
  totalVotes: Record<string, number>;
  totalVotesByUnit: Record<string, Record<string, number>>;
  candidateIds: string[];
  /** The referendum reading used this turn, when the channel was active. */
  referendum?: ReferendumResult;
  /** The institutional-health pressure snapshot used by this turn. */
  democraticHealth?: DemocraticHealthElectionSnapshot;
  /** The descriptive factor-ledger snapshot the engine teed this turn. */
  factorLedger?: FactorLedgerSnapshot;
  /** Electorate-weighted Method 4 turnout receipt, when Demographics v2 is active. */
  participation?: ParticipationSummary;
}

export async function accumulatePresidentVoteTurn(
  electionId: ObjectId,
  turnNumber: number,
  now: Date,
  calibration?: PresidentVoteTurnCalibration,
  /** "early": the half-hour results tick banks half of this turn's slice. */
  options?: { slice?: "early"; db?: Db }
): Promise<PresidentVoteTurnDryRun | void> {
  const db = options?.db ?? (await getDb());

  const [tally, candidates, election] = await Promise.all([
    electionVoteTalliesCollection(db).findOne({ electionId }),
    electionCandidatesCollection(db).find({ electionId, status: "active" }).toArray(),
    electionsCollection(db).findOne({ _id: electionId }),
  ]);

  if (!tally || !tally.totalVotesByUnit || candidates.length === 0 || !election?.endTime) return;
  // Per-turn idempotency (see tallyManagement): a re-run of a stalled turn
  // must not bank this turn's slice again, and a split turn banks its early
  // and rest halves once each. Dry runs never persist, so they may recompute
  // a recorded turn, always whole.
  const slicePlan = calibration?.dryRun
    ? { fraction: 1 }
    : planTurnSlice(sameTurnSliceParts(tally.turnSnapshots, turnNumber), options?.slice);
  if (!slicePlan) return;
  const { slicePart, fraction: sliceFraction } = slicePlan;

  // Rules family: legacy races resolve to v1. The active v3 family receives
  // v3 balance corrections prospectively; accumulated ballots are untouched.
  const stampedRuleset = presidentialRulesetFor(election);
  const ruleset =
    calibration?.dryRun && calibration.rulesetOverride
      ? { ...stampedRuleset, ...calibration.rulesetOverride }
      : stampedRuleset;

  // Live (census-updated, era-gated) EV units for per-unit accumulation; must
  // match the unit set initPresidentVoteTally bucketed (P1d-2). The state set
  // is derived from the same live list so an era without DC, or before a
  // state's admission, does not accumulate a unit that cannot cast a vote.
  const gsDoc = await gameStateCollection(db).findOne({ _id: "current" });
  const { electoralVoteUnits } = await loadApportionment(db, gsDoc?.preset, gsDoc?.currentYear);
  const uniqueStateIds = [...new Set(electoralVoteUnits.map((u) => u.stateId))];
  // Live era clock.
  const eraYear = eraYearContextFromGameState(gsDoc);

  const [states, demographics, statePartyOrgs, turnoutDocs, registrationPools, approvalMap] =
    await Promise.all([
      statesCollection(db)
        .find({ _id: { $in: uniqueStateIds } })
        .toArray(),
      stateDemographicsCollection(db)
        .find({ _id: { $in: uniqueStateIds } })
        .toArray(),
      statePartyOrgCollection(db)
        .find({ stateId: { $in: uniqueStateIds } })
        .toArray(),
      stateDemographicTurnoutCollection(db)
        .find({ _id: { $in: uniqueStateIds } })
        .toArray(),
      stateRegistrationPoolCollection(db)
        .find({ stateId: { $in: uniqueStateIds } })
        .toArray(),
      options?.db ? loadStateApprovalsForElection(db) : getAllStateApprovalsForElection(),
    ]);

  // Seeded snapshots for the granular substrate's legislation lean-drift fold.
  const demographicDefaultsByState = new Map(
    (
      await demographicDefaultsCollection(db)
        .find({ _id: { $in: uniqueStateIds } })
        .toArray()
    ).map((d) => [d._id as string, d])
  );

  const stateMap = new Map(states.map((s) => [s._id as string, s]));
  const demographicsMap = new Map(demographics.map((d) => [d._id as string, d]));
  const turnoutMap = new Map(turnoutDocs.map((t) => [t._id as string, t]));
  const registrationPoolMap = new Map(registrationPools.map((pool) => [pool.stateId, pool]));
  const electionCountryId = (election.countryId ?? "US") as CountryId;
  const demographicsV2 = await loadDemographicsV2Preload({
    db,
    countries: [electionCountryId],
    regionFilter: { _id: { $in: uniqueStateIds } },
    states,
    nationwideCountries: [],
    gameState: gsDoc,
  });
  const statePartyOrgsByState = new Map<string, StatePartyOrg[]>();
  for (const po of statePartyOrgs) {
    const list = statePartyOrgsByState.get(po.stateId) ?? [];
    list.push(po);
    statePartyOrgsByState.set(po.stateId, list);
  }

  // Turn-first surge window (drift-immune) with a Date fallback for legacy docs.
  // Anchor at the GENERAL-election start (`primaryEndTurn`), NOT the overall
  // `startTurn`: presidential general votes only accrue after the primary, so
  // spanning the primary period smears the early-vote share across turns that
  // cast no general votes and inflates the final turns to ~66% of the vote
  //. `?? startTurn` preserves behavior for races with no primary.
  const { totalTurns, turnIndex } = resolveTurnWindow({
    startTurn: election.primaryEndTurn ?? election.startTurn,
    endTurn: election.endTurn,
    startTime: election.primaryEndTime ?? election.startTime,
    endTime: election.endTime,
    createdAt: tally.createdAt,
    currentTurn: turnNumber,
    now,
    // The turn that reaches endTurn still counts (see tallyManagement).
    inclusiveEnd: true,
  });

  // Scope the party lookup by countryId so sequentialId collisions across
  // countries cannot invert candidate party positions.
  const enriched = await fetchEnrichedCandidates(candidates, {
    ideologyReactionTurn: turnNumber,
    includePartyPositions: true,
    countryId: (election.countryId ?? "US") as CountryId,
    ...(options?.db ? { db } : {}),
  });

  // Major-party nominees carry their party's recognition into the general:
  // reach never falls below the ruleset floor. Runs before the calibration
  // overrides so a harness can still force any value.
  if (ruleset.generalNomineeReachFloorNI > 0) {
    const shares = nationalRegistrationShares(
      statePartyOrgs,
      new Map(states.map((s) => [s._id as string, s.population ?? 0]))
    );
    for (const ec of enriched) {
      ec.nationalInfluence = nomineeNationalInfluence(
        ec.nationalInfluence,
        ec.party,
        shares,
        ruleset.generalNomineeReachFloorNI
      );
    }
  }

  // Calibration-only: force favorability post-enrichment so a harness can price
  // a coordinated support/attack campaign. No-op in production.
  if (calibration?.favorabilityOverride) {
    for (const ec of enriched) {
      const forced = calibration.favorabilityOverride[ec.candidateId];
      if (typeof forced === "number") ec.favorability = forced;
    }
  }
  if (calibration?.nationalInfluenceOverride) {
    for (const ec of enriched) {
      const forced = calibration.nationalInfluenceOverride[ec.candidateId];
      if (typeof forced === "number") ec.nationalInfluence = forced;
    }
  }

  // Fetch campaign ground-game bonuses. Strategic Operations v2 splits this into
  // two channels: `swing` (+% in swing states, from starter + Swing Canvassing) and
  // `gotv` (+% in ALL areas, from the Get-Out-The-Vote branch). Legacy rows fall
  // back to the old `groundGameLevel * 0.03` swing-only bonus (gotv = 0).
  // Ground-game and strength fields only. This runs for every presidential
  // election every turn, and a campaign now keeps 200 activity entries rather
  // than 10, so the array is projected away rather than carried through the
  // hourly vote accumulation.
  const campaigns = await campaignsCollection(db)
    .find({ electionId }, { projection: { activityHistory: 0 } })
    .toArray();
  const groundGameByCandidate = new Map<string, { swing: number; gotv: number }>();
  for (const c of campaigns) {
    groundGameByCandidate.set(c.candidateId.toString(), {
      swing: getGroundGameSwingBonus(c.groundGameTree, c.groundGameLevel ?? 0),
      gotv: getGroundGameGotvBonus(c.groundGameTree),
    });
  }

  // Field offices: per (candidate, state) turnout multiplier. Null when no
  // campaign in this race has opened one.
  const fieldOfficeMultiplier = buildFieldOfficeMultiplier(
    await loadFieldOfficesForElection(db, electionId),
    election.countryId ?? "US",
    turnNumber
  );

  const campaignStrengthByCandidate = new Map<string, number>();
  for (const c of campaigns) {
    campaignStrengthByCandidate.set(c.candidateId.toString(), c.campaignStrength ?? 0);
  }
  const campaignStrengthKeyByElectionCandidateId = new Map(
    candidates.map((c) => [c._id.toString(), campaignStrengthLookupKey(c)])
  );
  const suspendedElectionCandidateIds = new Set(
    candidates.filter((c) => c.campaignSuspended).map((c) => c._id.toString())
  );

  // VP home-state map: each nominee's running mate's home state grants a +3% vote
  // bump in that state, modeling the real-world "VP home-state effect" (a running
  // mate gives measurable boost in the state they represent). Null-safe when no VP set.
  const vpCharIds = candidates
    .map((c) => c.runningMateId)
    .filter((id): id is ObjectId => id != null);
  const vpChars =
    vpCharIds.length > 0
      ? await charactersCollection<import("@/lib/db/types").Character>(db)
          .find({ _id: { $in: vpCharIds } }, { projection: { _id: 1, homeState: 1 } })
          .toArray()
      : [];
  const vpHomeStateByVpId = new Map<string, string>();
  for (const vp of vpChars) {
    if (vp.homeState) vpHomeStateByVpId.set(vp._id.toString(), vp.homeState);
  }
  const vpHomeStateByCandidate = new Map<string, string>();
  for (const c of candidates) {
    if (c.runningMateId) {
      const hs = vpHomeStateByVpId.get(c.runningMateId.toString());
      if (hs) vpHomeStateByCandidate.set(c._id.toString(), hs);
    }
  }

  // Regional bases — carry primary-cycle state-org investment + home-state
  // bump into the general at the reduced general-path caps. Helper queries
  // characterStateOrg for the candidates and looks up character/NPP home
  // states; the engine selects MAX_STATE_ORG_BONUS_GENERAL /
  // HOME_STATE_BONUS_GENERAL via the `isGeneralElection: true` option set
  // in the per-state distribution call below.
  const regionalBonuses = await loadRegionalBonusMapsWithLookup(db, candidates);

  // Governor endorsements for this presidential election, indexed by the
  // endorsing governor's state. Each entry grants the candidate a state-
  // scoped vote bonus only in that state — see GOVERNOR_ENDORSEMENT_STATE_BONUS.
  // Cross-state bleed is prevented at campaignTurn (the national action boost
  // is suppressed there for presidential); this is the in-state half of the
  // contract.
  const governorEndorsements = await governorEndorsementsCollection(db)
    .find({ electionId, isActive: true })
    .toArray();
  const governorEndorsedCandidatesByState = new Map<string, Set<string>>();
  for (const e of governorEndorsements) {
    const stateKey = (e.stateId ?? "").toUpperCase();
    if (!stateKey) continue;
    const candidateId = e.candidateId.toString();
    const set = governorEndorsedCandidatesByState.get(stateKey) ?? new Set<string>();
    set.add(candidateId);
    governorEndorsedCandidatesByState.set(stateKey, set);
  }

  // Per-party demographic favorability — single fetch for the whole loop
  // since the rows are country-scoped, not state-scoped.
  const partyGroupFavorabilityByKey = await loadPartyGroupFavorability(
    db,
    electionCountryId,
    turnNumber
  );

  const enrichedByCandidateId = new Map(enriched.map((ec) => [ec.candidateId, ec]));

  // Endorsement org boost: when a suspended candidate has endorsed another, a
  // fraction of the suspender's per-state character org adds to the endorsed
  // candidate's effective org for vote distribution. No org is debited — it's a
  // passive multiplier from the suspender's existing ground organization. Under
  // the "flat" ruleset (v1/v2) that fraction is exactly the ceiling (today's
  // 25%); under "affinity" it is scaled by how aligned the pair is, so an
  // aligned suspender still transfers the full 25% and a misaligned one less.
  const suspendToEndorse = new Map<string, string>();
  for (const c of candidates) {
    if (c.campaignSuspended && c.endorsedElectionCandidateId) {
      suspendToEndorse.set(c._id.toString(), c.endorsedElectionCandidateId.toString());
    }
  }
  if (suspendToEndorse.size > 0) {
    for (const [, stateMap] of regionalBonuses.stateOrgByStateAndCandidate) {
      for (const [suspenderId, endorsedId] of suspendToEndorse) {
        const suspenderOrg = stateMap.get(suspenderId);
        if (!suspenderOrg || suspenderOrg <= 0) continue;
        const suspenderEc = enrichedByCandidateId.get(suspenderId);
        const endorsedEc = enrichedByCandidateId.get(endorsedId);
        const fraction =
          suspenderEc && endorsedEc
            ? computeSuspendTransferFraction({
                suspender: suspenderEc,
                endorsed: endorsedEc,
                mode: ruleset.suspendTransferMode,
                maxFraction: ruleset.suspendTransferMaxFraction,
                partyGroupFavorabilityByKey,
              })
            : ruleset.suspendTransferMaxFraction;
        const boost = Math.floor(suspenderOrg * fraction);
        if (boost > 0) {
          stateMap.set(endorsedId, (stateMap.get(endorsedId) ?? 0) + boost);
        }
      }
    }
  }

  // Endorsement activation (rework, magnitudes held at identity 0 until t384):
  // sibling channels to the suspend-transfer above, driven by every active
  // player endorsement in the race rather than just suspend-endorse links. Both
  // knobs sit at 0 today, so we skip the extra query and mutation entirely and
  // the race stays byte-identical; only a positive ruleset knob activates them.
  const endorsementCountByCandidateId = new Map<string, number>();
  if (ruleset.endorsementOrgFraction > 0 || ruleset.endorsementCoalitionCredibility > 0) {
    const characterIdToCandidateId = new Map<string, string>();
    for (const c of candidates) {
      if (!c.isNPP && c.characterId) {
        characterIdToCandidateId.set(c.characterId.toString(), c._id.toString());
      }
    }
    const activeEndorsements = await playerEndorsementsCollection(db)
      .find({ electionId, isActive: true })
      .toArray();
    const orgLinks: EndorsementOrgLink[] = [];
    for (const e of activeEndorsements) {
      const endorsedCandidateId = e.candidateId.toString();
      endorsementCountByCandidateId.set(
        endorsedCandidateId,
        (endorsementCountByCandidateId.get(endorsedCandidateId) ?? 0) + 1
      );
      // Org lending only when the endorser is themselves a candidate row in this
      // race (only candidate rows carry per-state org). Skip pairs already
      // transferred via suspend-endorse above so a suspended endorser never
      // lends org twice to the same candidate.
      const endorserCandidateId = characterIdToCandidateId.get(e.characterId.toString());
      if (
        endorserCandidateId &&
        suspendToEndorse.get(endorserCandidateId) !== endorsedCandidateId
      ) {
        orgLinks.push({ endorserCandidateId, endorsedCandidateId });
      }
    }
    applyEndorsementOrgBoosts(
      regionalBonuses.stateOrgByStateAndCandidate,
      orgLinks,
      ruleset.endorsementOrgFraction
    );
  }

  // Pre-resolve runtime governmentType so the per-state distribute calls
  // below see a single cached value. A post-Stage-4 conversion would flip
  // this without affecting the (compile-time) COUNTRY_CONFIGS read.
  const electionCountryState = await getCountryState(db, electionCountryId);
  const isOnePartyState = electionCountryState.governmentType === "onePartyState";

  // Approval-scaled directional incumbency for the President's OWN race —
  // mirrors the governor's own-race shield in tallyManagement.ts (which uses
  // state approval; the President uses stored national approval). The sitting
  // President's party gets an approval-scaled shield/drag via the incumbency
  // driver in the swing-flow, so a popular incumbent (VP rides the same ticket)
  // defends better and an unpopular one bleeds. This replaces the old
  // `strengthMultiplier` comment's false claim of an incumbency boost — that
  // scalar only reweights turnout magnitude and is share-invariant. Null when
  // the presidency is vacant / has no party → driver degrades to neutral.
  const [
    incumbentExec,
    democraticHealthValue,
    countryAccountability,
    unionSignalsByState,
    nationalBillRecords,
  ] = await Promise.all([
    resolvePresidentApproval(db, electionCountryId),
    loadDemocraticHealth(db, electionCountryId, gsDoc),
    loadCountryAccountability(db, electionCountryId, turnNumber),
    loadUnionSignalsByCountry(db, electionCountryId),
    loadNationalBillVoteRecords(db, electionCountryId),
  ]);
  const evaluatedEnriched = applyVotingRecordPositions({
    enriched,
    candidates,
    nationalRecords: nationalBillRecords,
  });
  const partyIdsInRace = new Set(evaluatedEnriched.map((ec) => ec.party));
  const presidentialAccountabilityModifierByParty = incumbentExec?.partyId
    ? buildAccountabilityModifierByParty({
        dragFraction: countryAccountability.nationalPartyDrag,
        governingPartyIds: new Set([incumbentExec.partyId]),
        partyIdsInRace,
      })
    : undefined;
  let presidentialAccountabilityModifierByCandidate: Map<string, number> | undefined;
  if (countryAccountability.activeOrRecentImpeachments.length > 0) {
    const impeachedChars = new Set(
      countryAccountability.activeOrRecentImpeachments
        .map((i) => i.targetCharacterId)
        .filter((id): id is string => Boolean(id))
    );
    const impeachedNpps = new Set(
      countryAccountability.activeOrRecentImpeachments
        .map((i) => i.targetNppId)
        .filter((id): id is string => Boolean(id))
    );
    const candRowById = new Map(candidates.map((c) => [c._id.toString(), c]));
    const candMap = new Map<string, number>();
    for (const ec of evaluatedEnriched) {
      const orig = candRowById.get(ec.candidateId);
      const hit =
        impeachedChars.has(ec.characterId) ||
        (orig?.nppId ? impeachedNpps.has(orig.nppId.toString()) : false);
      if (hit) candMap.set(ec.candidateId, 1 - CANDIDATE_IMPEACHMENT_DRAG);
    }
    if (candMap.size > 0) presidentialAccountabilityModifierByCandidate = candMap;
  }
  const democraticHealthReliefPct =
    incumbentExec?.characterId != null
      ? await loadActivePresidentialHealthReliefPct(
          db,
          electionCountryId,
          incumbentExec.partyId,
          incumbentExec.characterId,
          turnNumber
        )
      : 0;
  const democraticHealthPressureValue =
    democraticHealthValue == null
      ? null
      : democraticHealthPressure(democraticHealthValue, democraticHealthReliefPct);
  const currentRulerInRace = Boolean(
    incumbentExec?.characterId &&
    enriched.some((candidate) => candidate.characterId === incumbentExec.characterId)
  );
  const democraticHealth: DemocraticHealthElectionSnapshot | undefined =
    democraticHealthPressureValue == null
      ? undefined
      : {
          value: democraticHealthPressureValue.value,
          label: democraticHealthLabel(democraticHealthPressureValue.value),
          ...(incumbentExec?.partyId ? { rulingPartyId: incumbentExec.partyId } : {}),
          partyPenaltyPct: incumbentExec ? democraticHealthPressureValue.partyPenalty * 100 : 0,
          currentRulerPenaltyPct: incumbentExec
            ? democraticHealthPressureValue.currentRulerPenalty * 100
            : 0,
          economicDragPctPoints: democraticHealthPressureValue.gdpGrowthDrag,
          currentRulerReliefPct: democraticHealthReliefPct,
          currentRulerInRace,
          recordedTurn: turnNumber,
        };
  const democraticHealthOptions =
    democraticHealthPressureValue && incumbentExec
      ? {
          rulingPartyId: incumbentExec.partyId,
          currentRulerCharacterId: incumbentExec.characterId,
          partyPenalty: democraticHealthPressureValue.partyPenalty,
          currentRulerPenalty: democraticHealthPressureValue.currentRulerPenalty,
        }
      : undefined;

  // Consecutive terms the incumbent PARTY has already held. Term fatigue is
  // priced by the economic referendum below (penalty-side multiplier); this
  // count also feeds `appealWeight`'s nominal-share `personalStatTenureRetention`.
  const incumbentConsecutiveTerms = getPresidentialConsecutiveTerms(
    gsDoc,
    electionCountryId,
    incumbentExec?.partyId
  );

  // Economic referendum: the "are you better off than four years ago" channel.
  // Priced ONCE per accumulation turn from national misery + the incumbent
  // party's consecutive-term count, then applied party-level to each unit's
  // share combination below. It must never be re-applied at resolution or in
  // the live-results drip. `calibration.referendumScale` (0 = off) lets the
  // replay harness A/B it; production leaves it at 1.
  const referendumScale = calibration?.referendumScale ?? 1;
  const referendumIncumbentCandidateIds =
    incumbentExec?.partyId != null
      ? enriched.filter((ec) => ec.party === incumbentExec.partyId).map((ec) => ec.candidateId)
      : [];
  let referendum: ReferendumResult | undefined;
  if (referendumScale !== 0 && referendumIncumbentCandidateIds.length > 0) {
    const [miseryInputs, responseCredit, referendumConfig] = await Promise.all([
      loadReferendumInputs(db, electionCountryId),
      loadResponseCredit(db, electionCountryId, turnNumber),
      gameConfigCollection(db).findOne(
        { _id: "default" },
        { projection: { consumerInflationExpectationsEnabled: 1 } }
      ),
    ]);
    const referendumYear =
      eraYear.year ?? (gsDoc?.preset ? getStartingYearForPreset(gsDoc.preset) : null);
    const eraInflationTarget =
      referendumYear === null
        ? undefined
        : (getEraMonetaryBaseline(electionCountryId, referendumYear)?.targetInflation ??
          (referendumYear >= 1999
            ? MONETARY_BASELINES[electionCountryId]?.targetInflation
            : undefined));
    referendum = computeEconomicReferendum(
      {
        ...miseryInputs,
        inflationTargetPct: eraInflationTarget,
        strongerPriceInstability: referendumConfig?.consumerInflationExpectationsEnabled === true,
      },
      incumbentConsecutiveTerms,
      gsDoc?.preset,
      responseCredit
    );
  }
  const referendumSharePts = referendum ? referendum.sharePts * referendumScale : 0;

  const newTotalVotesByUnit = { ...tally.totalVotesByUnit };
  const newTotalVotes: Record<string, number> = { ...tally.totalVotes };

  // Factor-ledger sink — teed off the engine's own per-unit locals below. Pure
  // observation: it records the values the engine already computed and changes
  // no vote math. Assembled and persisted after the loop as a descriptive,
  // read-only field (see `factorLedger.ts`).
  const ledgerSink = createLedgerSink();
  const participationRows: Array<{ share: number; ledger: ParticipationSummary }> = [];

  for (const unit of electoralVoteUnits) {
    // ME/NE at-large legs are not simulated here; they are summed from districts
    // after the loop. Simulating both would draw the electorate twice and inflate
    // the popular vote.
    if (unit.derivesFromDistricts) continue;

    const stateId = getDemographicsStateId(unit);
    const state = resolveElectoralUnitState(stateMap, stateId);
    const demographics = demographicsMap.get(stateId);
    const rawTurnoutDoc = turnoutMap.get(stateId);
    const turnoutDoc = turnoutForElection(rawTurnoutDoc, election);
    const statePartyOrgs = statePartyOrgsByState.get(stateId) ?? [];

    if (!state || !demographics) continue;

    const partyOrgByParty = new Map(statePartyOrgs.map((po) => [po.partyId, po.organization]));
    // Registration feeds `effectivePeelableFraction` in general-election swing
    // flow (same wiring as `tallyManagement.ts`), without an extra nominal
    // vote-weight boost on top. Rows without `registration` default to
    // 0% entrenched (20% peelable) downstream.
    const regByParty = new Map<string, number>();
    for (const po of statePartyOrgs) {
      if (typeof po.registration === "number") regByParty.set(po.partyId, po.registration);
    }

    // Age-aware electorate — the same basis the down-ballot engine uses
    // (P1b-1b): the live voting-age population, falling back to total
    // population on worlds without cohort vectors. Children do not vote for
    // President any more than they vote for Senator. Per-state shares (and so
    // every electoral vote) are pool-magnitude-invariant; only ballot counts
    // and turnout honesty change.
    // Districts partition their state, so each draws its own share rather than
    // the whole thing. Whole-state units carry a share of 1 and are unchanged.
    const electorate =
      (state.votingEligiblePopulation ?? state.population) * (unit.electorateShare ?? 1);

    // Granular-cell electorate substrate -- same
    // swap as tallyManagement: cells replace stored groups as the iterated
    // electorate; approvals/favorability remap onto cells.
    const stateUnionSignal = unionSignalsByState.get(stateId.toUpperCase()) ?? null;
    const substrate = buildGranularElectorateSubstrate({
      campaignRulesVersion: election.campaignRulesVersion,
      currentTurn: turnNumber,
      countryId: electionCountryId,
      stateId,
      preset: gsDoc?.preset,
      year: eraYear.year,
      startingYear: eraYear.startingYear,
      turnoutDoc,
      statePopulation: electorate,
      demographics,
      enriched: evaluatedEnriched,
      partyGroupFavorabilityByKey,
      demographicDefaults: demographicDefaultsByState?.get(stateId) ?? null,
      extraTurnoutBoostByBucket: unionWorkingClassTurnoutBoostByBucket(stateUnionSignal),
      ...(demographicsV2.demographicsV2Countries.has(electionCountryId) &&
      demographicsV2.regionDemographicsByState.has(
        demographicsRegionKey(electionCountryId, stateId)
      )
        ? {
            v2: {
              regionAges: demographicsV2.regionDemographicsByState.get(
                demographicsRegionKey(electionCountryId, stateId)
              )!.ages,
              votingAge: demographicsV2.votingAgeByCountry.get(electionCountryId) ?? 18,
              registeredShare: (() => {
                const unregistered = registrationPoolMap.get(stateId)?.unregistered;
                return typeof unregistered === "number" && Number.isFinite(unregistered)
                  ? 1 - Math.max(0, Math.min(100, unregistered)) / 100
                  : 1;
              })(),
              contactByBucket: campaignContactByBucket(rawTurnoutDoc),
            },
          }
        : {}),
    });
    if (!substrate) {
      throw new Error(`No census electorate for ${electionCountryId} region ${stateId}`);
    }
    const effElectorate = substrate.electorate;
    const effLiveTurnouts = substrate.liveTurnouts;
    const effTotalPool = substrate.totalPool;
    const effEnriched = substrate.enriched;
    const effPartyGroupFavorabilityByKey =
      substrate.partyGroupFavorabilityByKey ?? partyGroupFavorabilityByKey;
    // Per-cell census bucketWeights for the ledger's bucket-appeal aggregation.
    const effLedgerBucketWeights: Map<string, Record<string, number>> = new Map(
      substrate.units.map((u) => [u.id, u.bucketWeights])
    );
    const participationSummary: ParticipationSummary | undefined = substrate.participationSummary;
    if (participationSummary) {
      participationRows.push({ share: electorate, ledger: participationSummary });
    }

    // Registered-voter gate — the unregistered slice cannot cast a ballot.
    // Same F-4 note as tallyManagement: per-state shares (and therefore every
    // electoral vote) are invariant; only ballot magnitudes change. Applied to
    // the TURN pool only — the distribution normalises group contributions by
    // `effTotalPool`, so scaling both would cancel to a no-op.
    // A split turn's half carries its share of the slice, before every cap.
    const rawTurnPool = turnVoteWeight(totalTurns, turnIndex, effTotalPool) * sliceFraction;
    const turnPool = participationSummary
      ? rawTurnPool
      : scalePoolToRegistered(rawTurnPool, registrationPoolMap.get(stateId)?.unregistered);

    const approvalPct =
      approvalMap.get(`${electionCountryId}:${stateId.toUpperCase()}`) ??
      approvalMap.get(stateId.toUpperCase()) ??
      BASE_APPROVAL;
    const officeStrength = PARTY_STRENGTH_BY_OFFICE.president ?? 1;
    // Office strength sets unit turnout magnitude without scaling total turnout
    // by government approval (directional approval performance flows through the
    // incumbency driver and economic referendum instead).
    const strengthMultiplier = officeStrength;
    const registeredElectorate = scalePoolToRegistered(
      electorate,
      registrationPoolMap.get(stateId)?.unregistered
    );
    const projectedWindowPool =
      (participationSummary
        ? effTotalPool
        : scalePoolToRegistered(effTotalPool, registrationPoolMap.get(stateId)?.unregistered)) *
      strengthMultiplier;
    const ceiling =
      registeredElectorate > 0 && electorate > 0
        ? Math.min(registeredElectorate, electorate)
        : Math.max(registeredElectorate, electorate);
    const rawUnitSlice = scaleTurnSliceToCeiling({
      slice: turnPool * strengthMultiplier,
      projectedWindowPool,
      ceiling,
    });
    const alreadyCastInUnit = Object.values(tally.totalVotesByUnit[unit.unitId] ?? {}).reduce(
      (sum, v) => sum + v,
      0
    );
    const effectiveTurnPool = capTurnSliceToRemainingElectorate(
      rawUnitSlice,
      alreadyCastInUnit,
      registeredElectorate
    );

    const { votesPerCandidate: rawVotesPerCandidate } = distributeVotesBySwingFlow(
      effEnriched,
      effectiveTurnPool,
      effTotalPool,
      electorate,
      effElectorate,
      partyOrgByParty,
      {
        useAveragedPositions: true,
        partyPositionWeight: 1 / 3, // 75% candidate, 25% party
        includeInfluenceInAppeal: false, // Fix: Removed influence double-counting (was true)
        useNationalInfluenceForReach: true,
        liveTurnouts: effLiveTurnouts, // Pass resolved turnout to vote distribution
        hasPlayerInRace: enriched.some((c) => !c.isNPP),
        // Half-rate FPTP spoiler for presidential — prevents fragmented fields
        // from producing EC landslides via winner-take-all aggregation. Without
        // this, a 19%-plurality in a 7-way race sweeps all EVs in that state.
        isGeneralElection: true,
        // Swing-flow drives the presidential race like every general election.
        // Reg enters as the transferable/persuasion-resistance peel model; Support and
        // policy distance act as persuasion drivers. Partial Reg maps (third parties
        // absent) degrade to the no-Reg baseline.
        regByParty,
        // Approval-scaled directional incumbency for the President's own race.
        // Calibration overrides let the replay harness isolate either source.
        // Production uses the ruleset-weighted national/state blend.
        incumbentPartyId: incumbentExec?.partyId,
        incumbentApproval:
          calibration?.incumbentApprovalSource === "state"
            ? approvalPct
            : calibration?.incumbentApprovalSource === "national"
              ? incumbentExec?.approval
              : blendIncumbentApproval(
                  incumbentExec?.approval,
                  approvalPct,
                  ruleset.incumbentApprovalStateWeight
                ),
        incumbencyApprovalPivot: calibration?.incumbencyApprovalPivot,
        incumbentConsecutiveTerms,
        democraticHealth: democraticHealthOptions,
        governingAccountabilityModifierByParty: presidentialAccountabilityModifierByParty,
        governingAccountabilityModifierByCandidate: presidentialAccountabilityModifierByCandidate,
        stateUnionSignal,
        votingSystem: "fptp",
        spoilerRate: PRESIDENTIAL_SPOILER_RATE,
        useOrgAwareSpoiler: true,
        countryId: electionCountryId,
        isOnePartyState,
        partyGroupFavorabilityByKey: effPartyGroupFavorabilityByKey,
        // Regional bases L1+C — same maps the primary stagger threads. The
        // swing-flow kernel consumes them in appealWeight with the general-path
        // caps selected via isGeneralElection: true (ported from the legacy
        // engine).
        currentStateId: stateId,
        stateOrgByCandidate: regionalBonuses.stateOrgByStateAndCandidate.get(stateId),
        homeStateByCandidate: regionalBonuses.homeStateByCandidate,
        // Factor-ledger tee — recording only, no behavior change.
        ledgerSink,
        ledgerUnitId: unit.unitId,
        ledgerBucketWeightsByGroup: effLedgerBucketWeights,
      }
    );

    // Turnout scaler for this unit: the swing-flow ran on `effectiveTurnPool`
    // (= turnPool × strengthMultiplier), so the ledger peels turnout back out by
    // this factor to report it as its own line.
    ledgerSink.setUnitTurnout(unit.unitId, strengthMultiplier);

    // Share-combination step: the referendum shift moves `referendumSharePts`
    // of this unit's pool from the rest of the field to the incumbent party
    // (or the reverse when negative), with the mirror split in proportion to
    // each other candidate's pre-shift share. Vote total is conserved.
    const votesPerCandidate = applyReferendumShift(
      rawVotesPerCandidate,
      referendumIncumbentCandidateIds,
      referendumSharePts
    );

    // Ledger: national-environment (referendum) is the signed float shift the
    // engine just applied per candidate. Recorded before the integer pipeline
    // rounds it, so `nationalEnvironment` carries the exact share move.
    for (const ec of enriched) {
      ledgerSink.recordReferendum(
        unit.unitId,
        ec.candidateId,
        (votesPerCandidate[ec.candidateId] ?? 0) - (rawVotesPerCandidate[ec.candidateId] ?? 0)
      );
    }

    const unitTotals = { ...(tally.totalVotesByUnit[unit.unitId] ?? {}) };
    const districtLean = UNIT_LEAN[unit.unitId];
    const stateLean = getStateLean(state, stateId);
    // Use full state lean so state partisanship remains visible. The prior
    // half-strength setup made mild red states behave like national tossups
    // once a large field fragmented the vote.
    const lean = districtLean ?? stateLean;

    // Swing-state detection compares against the display lean so the threshold
    // matches real-world political terminology. The same state/district lean
    // also drives the vote multiplier.
    const swingReferenceLean = districtLean ?? stateLean;
    const isSwingState = Math.abs(swingReferenceLean) < 0.5;
    const turnVotesAfterBonuses: Record<string, number> = {};

    for (const ec of enriched) {
      const isSuspended = suspendedElectionCandidateIds.has(ec.candidateId);
      // Suspended candidates no longer accumulate votes — zero their turn tally.
      // They stay on the ballot in name only. Previously earned votes are preserved.
      let votes = isSuspended ? 0 : Math.round(votesPerCandidate[ec.candidateId] ?? 0);
      // Ledger capture points: each stage's signed integer delta is measured at
      // the exact line the engine applies it, so the waterfall reconstructs the
      // stored votes exactly. `afterRound` is the referendum-shifted, rounded
      // float; the float→int rounding lands in the ledger's `uncertainty` line.
      const afterRound = votes;
      if (ec.party === "independent") {
        votes = Math.round(votes * INDEPENDENT_VOTE_PENALTY);
      }
      const afterIndependent = votes;
      if (ruleset.applyExplicitLeanMultiplier && lean !== 0) {
        const posForLean =
          ec.partyEcon != null && ec.partySocial != null
            ? (ec.partyEcon + ec.partySocial) / 2
            : ec.charEP;
        const epSign = posForLean > 0 ? 1 : posForLean < 0 ? -1 : 0;
        // Tiebreaker-scale lean multiplier, clamped to [0.8, 1.2].
        votes = Math.round(votes * leanVoteMultiplier(lean, epSign, districtLean !== undefined));
        votes = Math.max(0, votes);
      }
      const afterLean = votes;

      // Ground game (suspended campaigns forfeit): Swing Canvassing boosts swing
      // areas only; Get-Out-The-Vote boosts turnout in EVERY area. Both stack.
      if (!isSuspended) {
        const csKey =
          campaignStrengthKeyByElectionCandidateId.get(ec.candidateId) ?? ec.characterId;
        const gg = groundGameByCandidate.get(csKey);
        if (gg) {
          const swingBonus = isSwingState ? gg.swing : 0;
          const multiplier = 1 + swingBonus + gg.gotv;
          if (multiplier !== 1) {
            votes = Math.round(votes * multiplier);
          }
        }
        if (fieldOfficeMultiplier) {
          const officeMult = fieldOfficeMultiplier(csKey, stateId);
          if (officeMult !== 1) votes = Math.round(votes * officeMult);
        }
      }

      // VP home-state effect: +3% if this candidate's running mate hails from
      // the current state. Suspended nominees forfeit passive campaign bonuses.
      const vpHomeState = vpHomeStateByCandidate.get(ec.candidateId);
      if (!isSuspended && vpHomeState && vpHomeState === stateId) {
        votes = Math.round(votes * 1.03);
      }

      // Governor endorsement: +3% in this candidate's tally for this specific
      // state only when the state's sitting governor has endorsed them.
      // Strictly in-state — does not bleed into national totals.
      const stateGovEndorsed = governorEndorsedCandidatesByState.get(stateId.toUpperCase());
      if (stateGovEndorsed && stateGovEndorsed.has(ec.candidateId)) {
        votes = Math.round(votes * GOVERNOR_ENDORSEMENT_STATE_BONUS);
      }

      // Coalition credibility: active player endorsements lend a small vote
      // multiplier that grows with the endorsement count. Held at identity
      // (credibility 0 -> multiplier 1) until calibrated at t384, so this is a
      // no-op today and skipped entirely unless the ruleset knob is positive.
      if (ruleset.endorsementCoalitionCredibility > 0) {
        const credMult = endorsementCredibilityMultiplier(
          endorsementCountByCandidateId.get(ec.candidateId) ?? 0,
          ruleset.endorsementCoalitionCredibility
        );
        if (credMult !== 1) votes = Math.round(votes * credMult);
      }

      // Campaign strength: multiplicative reach boost from player contributions.
      // Shared curve preserves early gains while soft-capping high spend.
      const csKey = campaignStrengthKeyByElectionCandidateId.get(ec.candidateId) ?? ec.characterId;
      const cs = campaignStrengthByCandidate.get(csKey) ?? 0;
      if (cs > 0) {
        votes = Math.round(
          votes * campaignStrengthVoteMultiplier(cs, ruleset.campaignStrengthMaxBonus)
        );
      }

      // Ledger: attribute the integer-pipeline stage deltas. The independent
      // structural haircut and any frozen-ruleset lean multiplier fold into
      // stateBaseline; ground game + VP + governor endorsement + campaign
      // strength fold into campaign. Tactical movement is recorded after every
      // candidate's pre-movement turn total is known.
      ledgerSink.recordIndependentPenalty(
        unit.unitId,
        ec.candidateId,
        afterIndependent - afterRound
      );
      ledgerSink.recordLean(unit.unitId, ec.candidateId, afterLean - afterIndependent);
      ledgerSink.recordCampaign(unit.unitId, ec.candidateId, votes - afterLean);
      turnVotesAfterBonuses[ec.candidateId] = votes;
    }

    const tacticalCandidates = enriched
      .filter((ec) => !suspendedElectionCandidateIds.has(ec.candidateId))
      .map((ec) => ({
        id: ec.candidateId,
        economicPosition: ec.partyEcon == null ? ec.charEP : (ec.charEP * 3 + ec.partyEcon) / 4,
        socialPosition: ec.partySocial == null ? ec.charSP : (ec.charSP * 3 + ec.partySocial) / 4,
      }));
    const tacticalActive =
      ruleset.tacticalMovementRate > 0 &&
      isClosingVotingTurn(totalTurns, turnIndex, RAMP_TURNS, ELECTION_DAY_TURNS);
    const tacticalVotes = tacticalActive
      ? applyTacticalMovement({
          turnVotes: turnVotesAfterBonuses,
          priorVotes: tally.totalVotesByUnit[unit.unitId] ?? {},
          candidates: tacticalCandidates,
          movementRate: ruleset.tacticalMovementRate,
        })
      : turnVotesAfterBonuses;

    for (const ec of enriched) {
      const beforeTactical = turnVotesAfterBonuses[ec.candidateId] ?? 0;
      const votes = tacticalVotes[ec.candidateId] ?? 0;
      ledgerSink.recordTactical(unit.unitId, ec.candidateId, votes - beforeTactical);
      ledgerSink.recordFinalVotes(unit.unitId, ec.candidateId, votes);
      unitTotals[ec.candidateId] = (unitTotals[ec.candidateId] ?? 0) + votes;
      newTotalVotes[ec.candidateId] = (newTotalVotes[ec.candidateId] ?? 0) + votes;
    }
    newTotalVotesByUnit[unit.unitId] = unitTotals;
  }

  // ME/NE at-large: the statewide total IS the sum of that state's districts,
  // because the districts partition the state exactly. Derived rather than
  // simulated, so these ballots are counted once — they are already in
  // `newTotalVotes` from the district legs and must NOT be added again.
  for (const unit of electoralVoteUnits) {
    if (!unit.derivesFromDistricts) continue;
    const districtTotals: Record<string, number> = {};
    for (const district of electoralVoteUnits) {
      if (district.stateId !== unit.stateId || district.derivesFromDistricts) continue;
      for (const [candidateId, votes] of Object.entries(
        newTotalVotesByUnit[district.unitId] ?? {}
      )) {
        districtTotals[candidateId] = (districtTotals[candidateId] ?? 0) + votes;
      }
    }
    newTotalVotesByUnit[unit.unitId] = districtTotals;
  }

  const unitTurnSnapshots = { ...(tally.unitTurnSnapshots ?? {}) };
  for (const unit of electoralVoteUnits) {
    const unitTotals = newTotalVotesByUnit[unit.unitId] ?? {};
    // One cumulative row per unit per turn: a split turn's rest replaces its
    // early row, so the 96-turn history and per-turn readers stay whole.
    const existing = (unitTurnSnapshots[unit.unitId] ?? []).filter((s) => s.turn !== turnNumber);
    unitTurnSnapshots[unit.unitId] = [
      ...existing.slice(-95),
      {
        turn: turnNumber,
        recordedAt: now,
        cumulativeVotes: { ...unitTotals },
        sharesPct: (() => {
          const total = Object.values(unitTotals).reduce((s, v) => s + v, 0);
          const out: Record<string, number> = {};
          for (const ec of enriched) {
            const v = unitTotals[ec.candidateId] ?? 0;
            out[ec.candidateId] = total > 0 ? Math.round((v / total) * 1000) / 10 : 0;
          }
          return out;
        })(),
      },
    ];
  }

  const firstParticipation = participationRows[0]?.ledger;
  const participation = firstParticipation
    ? (summarizeParticipation({
        calibration: demographicsV2CalibrationForCountry(electionCountryId),
        competitiveness: firstParticipation.competitivenessScore,
        issueSalience: {
          economic: firstParticipation.economicSalience,
          social: firstParticipation.socialSalience,
          overall: 0,
        },
        rows: participationRows,
      }) ?? undefined)
    : undefined;
  const nationalTotalVotes = Object.values(newTotalVotes).reduce((sum, votes) => sum + votes, 0);
  const snapshot: VoteTurnSnapshot = {
    turn: turnNumber,
    ...(slicePart ? { slicePart } : {}),
    recordedAt: now,
    cumulativeVotes: { ...newTotalVotes },
    sharesPct: Object.fromEntries(
      enriched.map((ec) => {
        const votes = newTotalVotes[ec.candidateId] ?? 0;
        return [
          ec.candidateId,
          nationalTotalVotes > 0 ? Math.round((votes / nationalTotalVotes) * 1000) / 10 : 0,
        ];
      })
    ),
    ...(participation && { participation }),
  };

  // Assemble the descriptive factor ledger from the sink. Read-only and purely
  // additive: a failure here must never break a live turn, so assembly is
  // guarded and simply omits the field on error.
  let factorLedger: FactorLedgerSnapshot | undefined;
  try {
    factorLedger = withShareMoves(
      assembleNationalLedger(ledgerSink, turnNumber),
      tally.factorLedger
    );
  } catch {
    factorLedger = undefined;
  }

  if (calibration?.dryRun) {
    return {
      totalVotes: newTotalVotes,
      totalVotesByUnit: newTotalVotesByUnit,
      candidateIds: enriched.map((ec) => ec.candidateId),
      ...(referendum && { referendum }),
      ...(democraticHealth && { democraticHealth }),
      ...(factorLedger && { factorLedger }),
      ...(participation && { participation }),
    };
  }

  // The write only lands on the tally state this run read: a concurrent run
  // that already banked this turn (or this half) leaves nothing to match.
  await electionVoteTalliesCollection(db).updateOne(
    tallyPublicationFilter({
      electionId,
      totalVotes: tally.totalVotes,
      snapshots: tally.turnSnapshots,
      turn: turnNumber,
      slicePart,
    }),
    {
      $set: {
        totalVotes: newTotalVotes,
        totalVotesByUnit: newTotalVotesByUnit,
        unitTurnSnapshots,
        updatedAt: now,
        // Additive, optional: the UI gauge reads the referendum reading the
        // engine actually used instead of recomputing it. Purely descriptive —
        // nothing downstream applies it a second time.
        ...(referendum && {
          economicReferendum: {
            miseryIndex: referendum.miseryIndex,
            sharePts: referendumSharePts,
            components: referendum.components,
            fatigueMultiplier: referendum.fatigueMultiplier,
            ...(referendum.forgivenessFrac != null && {
              forgivenessFrac: referendum.forgivenessFrac,
              creditedBills: referendum.creditedBills ?? [],
            }),
            incumbentPartyId: incumbentExec?.partyId,
            recordedTurn: turnNumber,
          },
        }),
        ...(democraticHealth && { democraticHealth }),
        // Additive, optional, descriptive: the read-only decomposition of why
        // each candidate is ahead or behind. Already baked into the vote totals
        // above (it is teed off them), so nothing downstream re-applies it.
        ...(factorLedger && { factorLedger }),
      },
      $push: { turnSnapshots: snapshot } as never,
    }
  );
}

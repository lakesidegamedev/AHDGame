/**
 * Constants for the election engine.
 */

import type { PrimaryStateAction } from "@/lib/db/types/primaryStateAction";

// FPTP vote-splitting constants.
//
// In FPTP states a third party draws votes from the ideologically nearest major party (Manhattan distance on the economic/social grid), in proportion to its own group-level allocation, potentially flipping the seat. Marginal third parties spoil marginally; large ones spoil significantly.
//
// Skipped entirely in RCV states (state.votingSystem === "rcv"), where voters can safely rank a third party first.

/**
 * @deprecated Use getPartyStrengthWeight(countryId, officeKey) from CountryConfig instead.
 * Kept for backward compatibility with any external references.
 * The engine itself now reads from CountryConfig via getPartyStrengthWeight().
 */
export const PARTY_STRENGTH_BY_OFFICE: Record<string, number> = {
  governor: 1.0,
  house: 0.9,
  senate: 0.8,
  stateSenate: 0.85,
  president: 1.0,
  // UK
  commons: 0.85,
  primeMinister: 1.0,
};

/**
 * @deprecated Use getMajorPartiesForRegion(countryId, parentRegionId) from CountryConfig instead.
 * Kept for backward compatibility with any external references.
 * The engine itself now reads from CountryConfig via getMajorPartiesForRegion().
 */
export const FPTP_MAJOR_PARTIES = new Set(["democrat", "republican"]);

/**
 * Fraction of a third-party candidate's own group-level allocation that the
 * ideologically nearest major-party candidate loses to them (vote-splitting /
 * spoiler effect).  Sized by the third party's strength so marginal third
 * parties cause marginal spoiling; significant third parties cause significant
 * spoiling.
 */
export const FPTP_SPOILER_RATE = 0.04;

/**
 * Spoiler rate for presidential elections — half of the state-level rate.
 * Prevents 7-way fragmented fields from producing EC landslides via winner-take-all
 * when minor parties split their own ideological cluster. Applied only when
 * passed explicitly via `DistributeVotesOptions.spoilerRate`.
 */
export const PRESIDENTIAL_SPOILER_RATE = 0.02;

/**
 * Primary-only party-fit penalty strength: `1 - WEIGHT * (1 - rawFit)` where
 * `rawFit = max(0, 1 - manhattan(candidate, party) / 6)`.
 */
export const PRIMARY_PARTY_FIT_WEIGHT = 0.3;

// ─── NPP handicap constants ───────────────────────────────────────────────────
// NPPs are intentionally weaker than human players in contested races:
// PRIMARY_SCORE scales NPP primary score when a player competes;
// GENERAL_WEIGHT scales NPP per-group vote weight in contested general races.

/** Multiplier applied to an NPP's primary score when a player is in the same party primary. */
export const NPP_PRIMARY_SCORE_MULTIPLIER = 0.5;

/** Multiplier applied to an NPP's per-group vote weight in general elections when a player is in the race. */
export const NPP_GENERAL_WEIGHT_MULTIPLIER = 0.8;

/**
 * Additional multiplier applied to NPP vote allocations in presidential primary
 * stagger waves when a player is in the same party's primary.
 * Stacks on top of NPP_GENERAL_WEIGHT_MULTIPLIER so the combined stagger penalty
 * is 0.8 × 0.6 = 0.48, roughly matching the 0.5 score-handicap used in the
 * score-based fallback path. Keeps players competitive in their own primaries.
 */
export const NPP_STAGGER_EXTRA_MULTIPLIER = 0.6;

// ─── Primary-phase campaigning constants ─────────────────────────────────────

/**
 * Maximum ticks of in-state primary bonus a candidate can accumulate while
 * camped in one state during the primary phase. Each turn camped in the same
 * state adds +1 up to this cap. Changing `primaryCampaignState` resets to 0.
 */
export const PRIMARY_CAMPAIGN_TICK_CAP = 5;

/**
 * Home-state surge: a one-off action during the presidential primary that
 * boosts the candidate in their OWN home state.
 *
 * These lived twice: as literals in the primary page's JSX and as private
 * constants in the surge route. They had already drifted — the page advertised
 * "+10 party org" while the route granted +15% to the candidate alone. Both
 * surfaces now read these, so the price and the effect the player is shown are
 * the price and effect the action charges and grants.
 */
export const PRIMARY_HOME_SURGE_COST_FUNDS = 25_000;
export const PRIMARY_HOME_SURGE_COST_ACTIONS = 3;
/**
 * Percentage vote boost in the candidate's own home state, for the remainder of
 * the primary. Applied to this candidate only, not to the state party org, so
 * the surge advantages the surging candidate rather than scaling every
 * co-partisan in the state.
 */
export const PRIMARY_HOME_SURGE_PCT = 15;

/**
 * State attacks: acts aimed at one rival in one state during the primary.
 *
 * Sized against the national opposition-research drain, which is 0.5 points of
 * favourability per turn at level 1 and hits everywhere. A local attack is
 * deliberately weaker in absolute terms because it hits one state, so it only
 * pays when aimed at a state that decides something. The cash cost sits between
 * a canvass batch and a Presence level (STATE_ORG_COST_FUNDS = 250,000) so that
 * attacking a rival genuinely competes with building for yourself.
 *
 * First pass. Wants a balance issue filed and a cycle of play before live.
 */
export const PRIMARY_STATE_ATTACK_DURATION_TURNS = 8;

/**
 * Local favourability hit: points off the target's favourability IN THAT STATE
 * while the attack is live, before the shield.
 *
 * A standing penalty rather than an accruing drain. It once fed the candidate's
 * NATIONAL favourability, so an attack bought in Iowa moved every state in the
 * country and stacked once per state bought: the balance simulation had a
 * single purchase flipping a tight primary and five purchases burying it.
 * Scoped here to the state it names, which is what its price, its name and its
 * own button copy always claimed.
 */
export const PRIMARY_LOCAL_ATTACK_FAV_POINTS = 6;
export const PRIMARY_LOCAL_ATTACK_COST_FUNDS = 40_000;
export const PRIMARY_LOCAL_ATTACK_COST_ACTIONS = 4;

/**
 * Vote suppression: points of the target's vote removed in one state while the
 * attack is live.
 *
 * The only attack that touches the count directly, so it is the dearest. Set at
 * 10 so it decides close states without deciding the race; lower values fell
 * under the noise floor and were invisible to the player. PRIMARY_VOTE_SUPPRESSION_FLOOR
 * still caps the whole field's convergence at 15% of a state's vote.
 */
export const PRIMARY_VOTE_SUPPRESSION_PCT = 10;
export const PRIMARY_VOTE_SUPPRESSION_COST_FUNDS = 70_000;
export const PRIMARY_VOTE_SUPPRESSION_COST_ACTIONS = 5;

/**
 * Floor on the combined vote multiplier. No candidate loses more than 15% of a
 * state's vote to suppression, however many rivals converge on them.
 *
 * The one-live-attack-per-pair rule limits a single attacker; nothing limited
 * the field until this did.
 */
export const PRIMARY_VOTE_SUPPRESSION_FLOOR = 0.85;

// Note: turnout suppression was left unshipped because per-state demographic
// spread made a group-wide turnout cut practically undetectable to buyers.

/**
 * Vote multiplier from live vote-suppression rows on one candidate in a state.
 * Shared by stagger resolution and projection; ignores `localFavorability`
 * rows (handled in `campaignTurn`) and keeps each row's purchase-time shield.
 */
/**
 * Points of favourability the live local attacks take off one candidate in one
 * state. Zero for a candidate nobody has attacked there.
 *
 * Read by the stagger and the projection through
 * `favorabilityDeltaByCandidate`, so the board and the night agree, and by
 * nothing else: this is the whole of the mechanic now that it no longer touches
 * the national scalar.
 */
export function stateFavorabilityPenalty(input: {
  actions: PrimaryStateAction[];
  candidateId: string;
  stateId: string;
  currentTurn: number;
}): number {
  let points = 0;
  for (const action of input.actions) {
    if (action.kind !== "localFavorability") continue;
    if (action.stateId !== input.stateId) continue;
    if (action.targetCandidateId.toString() !== input.candidateId) continue;
    if (action.expiresTurn <= input.currentTurn) continue;
    points += action.magnitude * (1 - action.shieldApplied);
  }
  return points;
}

/**
 * Every candidate's state-scoped favourability delta for one state, in the
 * shape `distributeVotesByGroupLevelAllocation` takes. Undefined when nothing
 * is live there, so the option is a strict no-op for an unattacked state.
 */
export function stateFavorabilityDeltas(input: {
  actions: PrimaryStateAction[];
  candidateIds: string[];
  stateId: string;
  currentTurn: number;
}): Record<string, number> | undefined {
  let any = false;
  const out: Record<string, number> = {};
  for (const candidateId of input.candidateIds) {
    const points = stateFavorabilityPenalty({
      actions: input.actions,
      candidateId,
      stateId: input.stateId,
      currentTurn: input.currentTurn,
    });
    if (points <= 0) continue;
    out[candidateId] = -points;
    any = true;
  }
  return any ? out : undefined;
}

export function stateAttackMultiplier(input: {
  actions: PrimaryStateAction[];
  /** electionCandidates._id as a string, matching what both vote loops iterate. */
  candidateId: string;
  stateId: string;
  currentTurn: number;
}): number {
  let points = 0;
  for (const action of input.actions) {
    if (action.kind !== "voteSuppression") continue;
    if (action.stateId !== input.stateId) continue;
    if (action.targetCandidateId.toString() !== input.candidateId) continue;
    // `expiresTurn` is exclusive, matching `liveActionFilter`.
    if (action.expiresTurn <= input.currentTurn) continue;
    points += action.magnitude * (1 - action.shieldApplied);
  }
  if (points <= 0) return 1;
  return Math.max(PRIMARY_VOTE_SUPPRESSION_FLOOR, 1 - points / 100);
}

/**
 * Vote multiplier from a live home-state surge (shared by stagger and projection).
 * Keyed on `surgeUsed` so expired surges do not re-trigger next cycle, and uses
 * the stored `surgeBoostPct` so active surges keep purchase-time tuning.
 */
export function homeStateSurgeMultiplier(input: {
  surgeUsed?: boolean;
  surgeBoostPct?: number;
  homeState?: string | null;
  stateId: string;
}): number {
  if (!input.surgeUsed) return 1;
  if (!input.homeState || input.homeState !== input.stateId) return 1;
  return 1 + (input.surgeBoostPct ?? PRIMARY_HOME_SURGE_PCT) / 100;
}

/**
 * Per-tick multiplicative bump to a candidate's in-state vote share during the
 * stagger window. 0.05 × 5-tick cap = +25% in-state bump — sustained
 * camping becomes a meaningful lever a player can spend to overcome a
 * 1-axis ideology deficit. L4 of the primary-competitiveness rework.
 */
export const PRIMARY_CAMPAIGN_STAGGER_TICK_RATE = 0.05;

/**
 * National favorability bump per turn while `primaryCampaignState` is set
 * during primary phase. Mirrors the general-election travel bonus.
 */
export const PRIMARY_CAMPAIGN_NATIONAL_FAV_BONUS = 1;

/** Momentum favorability bump for winning a stagger wave's state. */
export const PRIMARY_MOMENTUM_WIN_BONUS = 2;

/**
 * Extra momentum bump on top of WIN_BONUS when a candidate wins a state they
 * were NOT the projected leader in heading into that wave (upset).
 * Total upset reward = WIN_BONUS + UPSET_BONUS.
 */
export const PRIMARY_MOMENTUM_UPSET_BONUS = 2;

// Per-character per-state Campaign Presence (regional bases):
// a recurring per-state per-candidate weight multiplier in primary waves and
// the general election (at reduced caps), modelling candidates whose ground
// game outperforms in specific states. Paired with HOME_STATE_BONUS_PRIMARY /
// _GENERAL; the engine selects the cap via `options.isGeneralElection`.

/**
 * Max primary per-state multiplier from state org (`(level / 10) * MAX`, cap +25%
 * at L10; pairs with `MAX_STATE_ORG_BONUS_GENERAL` in general elections).
 */
export const MAX_STATE_ORG_BONUS_PRIMARY = 0.25;

/**
 * Flat per-state multiplier for a candidate in their own home state during a
 * PRIMARY wave. Lifetime political base — small but real. Stacks
 * multiplicatively with state-org and camping ticks.
 *
 * Pairs with HOME_STATE_BONUS_GENERAL (smaller) which the same engine code
 * selects when options.isGeneralElection is true.
 */
export const HOME_STATE_BONUS_PRIMARY = 0.2;

/**
 * Linear party-influence multiplier at the reference scale (`partyInfluence == 150`,
 * uncapped above 150) for presidential-primary state vote weights; winner-take-all
 * primaries amplify sensitivity near 50%.
 */
export const MAX_PARTY_INFLUENCE_BONUS_PRIMARY = 0.4;

/**
 * Max general-election per-state multiplier from state org (+15% cap at L10),
 * kept smaller than primary so party/state lean still dominates.
 */
export const MAX_STATE_ORG_BONUS_GENERAL = 0.15;

/**
 * Flat per-state multiplier for a candidate in their own home state during a
 * GENERAL election. Halved from the primary version so the bump is visible
 * but doesn't compete with VP home-state and ground-game swing-state effects
 * the general engine already applies.
 */
export const HOME_STATE_BONUS_GENERAL = 0.05;

/** Campaign-action cost per +1 Campaign Presence level (spent from the campaign pool). */
export const STATE_ORG_COST_ACTIONS = 3;

/**
 * Base cash cost of the FIRST Campaign Presence level (anchor-denominated
 * internally; the forex helper converts to the character's home currency at the
 * API boundary so the player-facing UI never displays anchor units).
 *
 * Presence is the main thing a campaign treasury is FOR, so it is priced like
 * it: campaigns raise real money, and presence should meaningfully draw on it.
 *
 * @see stateOrgLevelCost for the per-level escalation.
 */
export const STATE_ORG_COST_FUNDS = 250_000;

/**
 * Growth factor applied per existing level, so presence escalates instead of
 * being a flat toll. Cost of the Nth level is
 * `STATE_ORG_COST_FUNDS × STATE_ORG_COST_GROWTH^(N-1)`.
 *
 * At 1.35: L1 $250K, L5 ~$820K, L10 ~$3.7M, L15 ~$16.5M, L20 ~$74M. Combined
 * with the uncapped-but-diminishing bonus this is what keeps an unlimited
 * ladder from becoming "richest campaign buys unbounded vote share": the bonus
 * curve flattens while the price compounds, so the marginal level gets rapidly
 * worse value. A $271M treasury can dominate a handful of chosen states, not
 * all 50.
 */
const STATE_ORG_COST_GROWTH = 1.35;

/**
 * Cash cost to buy the level that takes a state from `currentLevel` to
 * `currentLevel + 1`, anchor-denominated.
 */
export function stateOrgLevelCost(currentLevel: number): number {
  const safeLevel = Math.max(0, Math.floor(currentLevel));
  return Math.round(STATE_ORG_COST_FUNDS * Math.pow(STATE_ORG_COST_GROWTH, safeLevel));
}

/**
 * Action throttle: at most +1 to the same state's org level per turn.
 * Players can still build in *different* states the same turn — this just
 * prevents same-turn stacking via action-refresh exploits. Enforced
 * server-side via the time-window on `updatedAt`.
 */
export const STATE_ORG_PER_STATE_TURN_CAP = 1;

/**
 * Reference level where Campaign Presence reaches {@link STATE_ORG_REFERENCE_FRACTION}
 * of max bonus (unbounded ladder; retains legacy name for callers).
 */
export const STATE_ORG_MAX_LEVEL = 10;

/**
 * Fraction of the maximum bonus delivered at {@link STATE_ORG_MAX_LEVEL}.
 * 0.75 means level 10 buys three quarters of what is theoretically available,
 * leaving a real but sharply diminishing tail above it.
 */
export const STATE_ORG_REFERENCE_FRACTION = 0.75;

/**
 * Bounded exponential bonus fraction for unbounded Campaign Presence levels:
 * `1 - (1 - f)^(level / L)` (asymptotically approaches 1.0).
 */
export function stateOrgBonusFraction(level: number): number {
  const safeLevel = Math.max(0, level);
  if (safeLevel === 0) return 0;
  return 1 - Math.pow(1 - STATE_ORG_REFERENCE_FRACTION, safeLevel / STATE_ORG_MAX_LEVEL);
}

// ─── Governor coattail (§7.3.2 govModifier term) ────────────────────────────

/**
 * Maximum nominal-share bonus/drag a sitting regional executive's party gets
 * in its own state's down-ballot generals, at full approval swing (±25 points
 * from neutral). Tune-later.
 */
export const COATTAIL_MAX_BONUS = 0.09;

/** Approval points (from the neutral baseline) at which the bonus saturates. */
export const COATTAIL_APPROVAL_SATURATION = 25;

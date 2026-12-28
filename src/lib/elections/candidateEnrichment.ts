import { clampPercentStatOr as clampPercentStat } from "@/lib/numeric/rules";
import type { Campaign } from "@/lib/db/types/campaign";
import type { Character } from "@/lib/db/types/character";
import type { ElectionCandidate } from "@/lib/db/types/election";
import type { NPP } from "@/lib/db/types/npp";
import type { NPPEndorsement, PlayerEndorsement } from "@/lib/db/types/nppInfluence";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import {
  primarySharePctSoftmax,
  buildPartyChairMaps,
  resolvePartyChairPrimaryRole,
  scorePrimaryCandidate,
  describeRegionalPrimaryScore,
  type RegionalPrimaryScoreBreakdown,
} from "@/lib/primaryScore";
import { parseSeatId } from "@/lib/seats/seatId";

export interface EnrichedCandidate {
  id: string;
  characterId: string | null;
  characterName: string;
  avatarUrl?: string;
  borderKey?: string | null;
  tintColor?: string | null;
  party: string;
  partyName: string;
  partyColor: string;
  /** The displayed party's abbreviation, when the party doc is loaded. */
  partyAbbr?: string;
  partyEcon: number;
  partySocial: number;
  isNPP: boolean;
  nppId: string | null;
  /** Character ObjectId hex, for routes that act on the character (null for an NPP). */
  characterDbId?: string | null;
  /** NPP ObjectId hex, for routes that act on the NPP (null for a player). */
  nppDbId?: string | null;
  economicPosition: number;
  socialPosition: number;
  favorability: number;
  politicalInfluence: number;
  nationalInfluence: number;
  /**
   * Character infamy (0..100). NPPs leave this undefined — yields no penalty
   * downstream in vote distribution.
   */
  infamy?: number;
  primaryScore: number;
  primaryScoreBreakdown?: RegionalPrimaryScoreBreakdown;
  sharePct: number;
  primaryVotesCounted?: number;
  enteredAt: Date;
  constituencyId?: string;
  japanShugiinListOrder?: number;
  endorsements: Array<{
    type: "npp" | "player";
    nppId?: string;
    nppName?: string;
    source?: "organic" | "arranged";
    characterId?: string;
    characterName?: string;
  }>;
  isYou: boolean;
  runningMateId?: string | null;
  runningMateCharacterId?: string | null;
  runningMateName?: string | null;
  pendingRunningMateCharacterId?: string | null;
  pendingRunningMateName?: string | null;
  campaignId?: string | null;
  campaignFunds?: number | null;
  campaignColor?: string | null;
  campaignStrength?: number | null;
  /** Presidential races: state the candidate is currently campaigning in */
  travelState?: string | null;
  /** Presidential general: nominee suspended campaigning. */
  campaignSuspended?: boolean;
  /** Active endorsement target name when `campaignSuspended`. */
  endorsedCandidateName?: string | null;
  /** Endorsed nominee withdrew; EV transfers from this candidate have stopped. */
  endorsementTargetWithdrawn?: boolean;

  /**
   * Phase B Support score (0..100). Populated for every candidate by
   * `enrichElectionCandidates`, then stripped to `undefined` for
   * non-privileged viewers in `_enrichElection` per fog-of-war. The
   * PersuasionDrivers card uses this to compute the supportDelta
   * driver row — undefined falls back to a neutral 50 (driver = 0)
   * downstream.
   */
  support?: number;
  /** Signed Campaign Support momentum (`support - 50`, -50..+50), when requested by map views. */
  momentum?: number;
  lastRallyTurn?: number;
  pendingSupportDrip?: number;
  /** Formal union candidate endorsements for this candidate in this race. */
  unionEndorsements?: Array<{
    unionId: string;
    unionName: string;
    effectDelta: number;
    isBackfire: boolean;
    status?: "active" | "withdrawn";
    betrayedBillTitle?: string;
  }>;
}

export interface EnrichmentDependencies {
  candidates: ElectionCandidate[];
  characters: Character[];
  npps: NPP[];
  parties: PoliticalParty[];
  nppEndorsements: NPPEndorsement[];
  playerEndorsements: PlayerEndorsement[];
  campaigns: Campaign[];
  statePartyOrgs: StatePartyOrg[];
  isPresident: boolean;
  myCharId: string | null;
  /**
   * Optional. State documents keyed by stateId/regionId. Used to look up
   * `cachedEconomicLean`/`cachedSocialLean` for state-level primary scoring.
   * Caller passes only the states relevant to the elections being enriched.
   */
  states?: Map<string, State>;
  /**
   * Optional seatId of the election being enriched (e.g. `US-senate-TX-2`).
   * When provided, the local region is parsed from it to look up the state
   * for state-aware alignment. Omit for races without a single regional electorate.
   */
  electionSeatId?: string | null;
  /**
   * When true (ended / historical elections), labels and colours use the
   * candidacy-row party instead of the character's live party, so party
   * switches after the race do not recolour old results. In-progress races
   * leave this false to track live affiliation.
   */
  preferBallotParty?: boolean;
  includePrimaryScoreBreakdown?: boolean;
  candidateBorders?: Map<string, { borderKey: string | null; tintColor: string | null }>;
}

export function enrichElectionCandidates(deps: EnrichmentDependencies): EnrichedCandidate[] {
  const {
    candidates,
    characters,
    npps,
    parties,
    nppEndorsements,
    playerEndorsements,
    campaigns,
    statePartyOrgs,
    isPresident,
    myCharId,
    states,
    electionSeatId,
    preferBallotParty = false,
    includePrimaryScoreBreakdown = false,
    candidateBorders,
  } = deps;

  // Resolve state-of-race lean for state-level alignment in calcPrimaryScore.
  // Returns undefined when seatId is missing, parses to a non-region race
  // (e.g. presidential), or the state document/cached leans are absent.
  let raceStateEconLean: number | null | undefined;
  let raceStateSocialLean: number | null | undefined;
  if (!isPresident && electionSeatId && states) {
    const parsed = parseSeatId(electionSeatId);
    const regionId = parsed.localRegionId;
    if (regionId) {
      const state = states.get(regionId);
      if (
        state &&
        typeof state.cachedEconomicLean === "number" &&
        typeof state.cachedSocialLean === "number"
      ) {
        raceStateEconLean = state.cachedEconomicLean;
        raceStateSocialLean = state.cachedSocialLean;
      }
    }
  }

  const charMap = new Map(characters.map((c) => [c._id.toString(), c]));
  const nppMap = new Map(npps.map((n) => [n._id.toString(), n]));
  const electionCandidateById = new Map(candidates.map((c) => [c._id.toString(), c]));
  // nppEndorsements.candidateId is the character/NPP identity id (see
  // getEndorsementTargetId); playerEndorsements.candidateId is the
  // electionCandidates row id. Both get normalized to row id
  // below so `endorsementsByCandidate` has one consistent key space.
  const rowIdByIdentityId = new Map(
    candidates.map((c) => [c.characterId.toString(), c._id.toString()])
  );
  // IMPORTANT: Callers must pre-filter parties by countryId to avoid cross-country collisions
  const partyMap = new Map(parties.map((p) => [String(p.sequentialId), p]));
  const partyChairMaps = buildPartyChairMaps(parties, statePartyOrgs);
  const partyOrgByStateParty = new Map<string, number>();
  for (const po of statePartyOrgs) {
    partyOrgByStateParty.set(`${po.stateId}_${po.partyId}`, po.organization ?? 0);
  }

  // Campaign lookup by candidateId (character/NPP ObjectId)
  const campaignByCandidate = new Map<
    string,
    { id: string; funds: number; color?: string | null; campaignStrength?: number }
  >();
  for (const camp of campaigns) {
    campaignByCandidate.set(camp.candidateId.toString(), {
      id: camp._id.toString(),
      funds: camp.funds,
      color: camp.color ?? null,
      campaignStrength: camp.campaignStrength ?? undefined,
    });
  }

  // Group endorsements by candidate (NPP + player)
  const endorsementsByCandidate = new Map<
    string,
    Array<{
      type: "npp" | "player";
      nppId?: string;
      nppName?: string;
      source?: "organic" | "arranged";
      characterId?: string;
      characterName?: string;
    }>
  >();
  for (const e of nppEndorsements) {
    const identityId = e.candidateId.toString();
    const cid = rowIdByIdentityId.get(identityId) ?? identityId;
    if (!endorsementsByCandidate.has(cid)) endorsementsByCandidate.set(cid, []);
    endorsementsByCandidate.get(cid)!.push({
      type: "npp",
      nppId: e.nppId.toString(),
      nppName: e.nppName,
      source: e.source ?? "arranged",
    });
  }
  for (const e of playerEndorsements) {
    const cid = e.candidateId.toString();
    if (!endorsementsByCandidate.has(cid)) endorsementsByCandidate.set(cid, []);
    endorsementsByCandidate.get(cid)!.push({
      type: "player",
      characterId: e.characterId.toString(),
      characterName: e.characterName,
    });
  }

  const partiesWithPlayerCandidate = new Set(
    candidates.filter((candidate) => !candidate.isNPP).map((candidate) => candidate.party)
  );

  // Enrich each candidate
  const enrichedCandidates = candidates.map((c) => {
    const cid = c._id.toString();
    // Ballot / primary mechanics use the candidate row (entry-time party).
    // In-progress races: labels follow current character/NPP party so UI matches
    // profile after leaving/joining a party. An NPP whose profile has no party
    // keeps the ballot party, because that party's Org still counts for them.
    // Ended races: keep the ballot party so historical maps/results are not
    // recoloured by later switches.
    const charForDisplay = !c.isNPP ? charMap.get(c.characterId.toString()) : undefined;
    const nppForDisplay = c.isNPP && c.nppId ? nppMap.get(c.nppId.toString()) : undefined;
    const nppLiveParty = nppForDisplay?.party === "independent" ? undefined : nppForDisplay?.party;
    const displayPartyKey = preferBallotParty
      ? c.party
      : (charForDisplay?.party ?? nppLiveParty ?? c.party);

    const party = partyMap.get(c.party);
    const partyEcon = party?.economicPosition ?? 0;
    const partySocial = party?.socialPosition ?? 0;
    const displayParty = partyMap.get(displayPartyKey);
    const partyColor = displayParty?.color ?? "#888888";
    const partyName = displayParty?.name ?? displayPartyKey;

    let econ = 0,
      social = 0,
      favorability = 50,
      politicalInfluence = 0,
      nationalInfluence: number | undefined;

    if (c.isNPP && c.nppId) {
      const npp = nppMap.get(c.nppId.toString());
      if (npp) {
        econ = npp.policies.economic;
        social = npp.policies.social;
        favorability = npp.favorability;
        politicalInfluence = npp.politicalInfluence;
      }
    } else {
      const char = charMap.get(c.characterId.toString());
      if (char) {
        econ = char.policies.economic;
        social = char.policies.social;
        favorability = char.favorability;
        politicalInfluence = char.politicalInfluence;
        nationalInfluence = char.nationalInfluence;
      }
    }

    favorability = clampPercentStat(favorability, 50);
    politicalInfluence = clampPercentStat(politicalInfluence, 0);

    const candidateInfamy = c.isNPP
      ? undefined
      : (charMap.get(c.characterId.toString())?.infamy ?? 0);

    const scoreInputs = {
      isPresidential: isPresident,
      isNPP: Boolean(c.isNPP),
      hasPlayerInParty: partiesWithPlayerCandidate.has(c.party),
      candidateEcon: econ,
      candidateSocial: social,
      partyEcon,
      partySocial,
      favorability,
      politicalInfluence,
      nationalInfluence,
      partyInfluence: charMap.get(c.characterId.toString())?.partyInfluence,
      partyChairRole: c.isNPP
        ? null
        : resolvePartyChairPrimaryRole(c.characterId.toString(), partyChairMaps),
      infamy: candidateInfamy,
      stateEconLean: raceStateEconLean,
      stateSocialLean: raceStateSocialLean,
      support: c.support,
    };
    const primaryScoreBreakdown =
      includePrimaryScoreBreakdown && !isPresident
        ? describeRegionalPrimaryScore(scoreInputs)
        : undefined;
    const primaryScore = primaryScoreBreakdown?.score ?? scorePrimaryCandidate(scoreInputs);

    const char = c.isNPP ? undefined : charMap.get(c.characterId.toString());
    // Resolve npp early so avatarUrl can fall back to the NPP's own portrait
    const npp = nppForDisplay ?? null;
    const avatarUrl = char?.avatarUrl ?? npp?.avatarUrl;
    const border = char ? candidateBorders?.get(char._id.toString()) : undefined;
    const borderKey = char ? (border?.borderKey ?? null) : (npp?.borderKey ?? null);
    const tintColor = char ? (border?.tintColor ?? null) : (npp?.tintColor ?? null);

    const runningMateChar = c.runningMateId ? charMap.get(c.runningMateId.toString()) : null;
    const runningMateCharacterId =
      runningMateChar?._id.toString() ?? c.runningMateId?.toString() ?? null;
    const runningMateId =
      runningMateChar?.sequentialId?.toString() ?? c.runningMateId?.toString() ?? null;
    const runningMateNpp = c.russianRunningMateNppId
      ? nppMap.get(c.russianRunningMateNppId.toString())
      : null;
    const runningMateName = runningMateChar?.name ?? runningMateNpp?.name ?? null;
    // Invited but not yet accepted: shown to the nominee and the invitee.
    const pendingRunningMateCharacterId = c.pendingRunningMateId?.toString() ?? null;
    const pendingRunningMateName = c.pendingRunningMateId
      ? (charMap.get(c.pendingRunningMateId.toString())?.name ?? null)
      : null;

    const campaignInfo = campaignByCandidate.get(c.characterId?.toString() ?? "");

    // Use sequentialId for URLs when available (npp already resolved above)
    const characterIdForUrl = char?.sequentialId?.toString() ?? c.characterId?.toString() ?? null;
    const nppIdForUrl = npp?.sequentialId?.toString() ?? c.nppId?.toString() ?? null;

    return {
      id: cid,
      characterId: characterIdForUrl,
      characterName: c.characterName,
      avatarUrl: avatarUrl ?? undefined,
      ...(borderKey ? { borderKey } : {}),
      ...(tintColor ? { tintColor } : {}),
      party: displayPartyKey,
      partyName,
      partyColor,
      partyAbbr: displayParty?.abbreviation,
      partyEcon,
      partySocial,
      isNPP: c.isNPP ?? false,
      nppId: nppIdForUrl,
      characterDbId: c.isNPP ? null : (c.characterId?.toString() ?? null),
      nppDbId: npp?._id?.toString() ?? c.nppId?.toString() ?? null,
      economicPosition: econ,
      socialPosition: social,
      favorability,
      politicalInfluence,
      nationalInfluence: nationalInfluence ?? 0,
      infamy: candidateInfamy,
      primaryScore,
      ...(primaryScoreBreakdown && { primaryScoreBreakdown }),
      sharePct: 0, // Will be computed in grouping step
      enteredAt: c.enteredAt,
      ...(c.constituencyId ? { constituencyId: c.constituencyId } : {}),
      ...(c.japanShugiinListOrder != null
        ? { japanShugiinListOrder: c.japanShugiinListOrder }
        : {}),
      endorsements: endorsementsByCandidate.get(cid) ?? [],
      isYou: !c.isNPP && c.characterId != null && c.characterId.toString() === myCharId,
      runningMateId,
      runningMateCharacterId,
      runningMateName,
      pendingRunningMateCharacterId,
      pendingRunningMateName,
      campaignId: campaignInfo?.id ?? null,
      campaignFunds: campaignInfo?.funds ?? null,
      campaignColor: campaignInfo?.color ?? null,
      campaignStrength: campaignInfo?.campaignStrength ?? null,
      travelState: c.travelState ?? null,
      support: typeof c.support === "number" ? c.support : undefined,
      ...(!c.isNPP && c.characterId != null && c.characterId.toString() === myCharId
        ? {
            lastRallyTurn: typeof c.lastRallyTurn === "number" ? c.lastRallyTurn : undefined,
            pendingSupportDrip: Array.isArray(c.supportAccrual)
              ? Math.round(
                  c.supportAccrual.reduce(
                    (sum, entry) =>
                      sum +
                      (Number.isFinite(entry.amountPerTurn) && Number.isFinite(entry.turnsRemaining)
                        ? entry.amountPerTurn * Math.max(0, entry.turnsRemaining)
                        : 0),
                    0
                  ) * 10
                ) / 10
              : undefined,
          }
        : {}),
      ...(c.campaignSuspended
        ? {
            campaignSuspended: true,
            endorsedCandidateName: c.endorsedElectionCandidateId
              ? (electionCandidateById.get(c.endorsedElectionCandidateId.toString())
                  ?.characterName ?? null)
              : null,
            endorsementTargetWithdrawn: c.endorsementTargetWithdrawnAt != null,
          }
        : {}),
    };
  });

  return enrichedCandidates;
}

export interface PartyGroup {
  partyId: string;
  partyName: string;
  partyColor: string;
  countryId: "US" | "UK" | "DE";
  partyEcon: number;
  partySocial: number;
  hasCompetitivePrimary: boolean;
  candidates: EnrichedCandidate[];
  primaryShareBasis?: "counted" | "estimate";

  /**
   * Presidential primaries only: projected delegates per candidate id, awarded
   * states locked and the rest projected forward. `candidate.sharePct` carries
   * the same figure as a percentage of `totalDelegates`; these are the raw
   * counts the delegate race and the "to clinch" figures need.
   */
  projectedDelegates?: Record<string, number>;
  /**
   * Delegates actually awarded so far — the locked-in subset of
   * `projectedDelegates`, which is otherwise a forecast of the final total.
   */
  awardedDelegates?: Record<string, number>;
  /** Total delegates at stake in this party's primary. */
  totalDelegates?: number;
  /** Delegates needed to clinch the nomination (half the total, plus one). */
  delegateMajority?: number;
}

/** One wave of the presidential primary calendar, with its live status. */
export interface PrimaryCalendarWave {
  label: string;
  /** Turns remaining in the primary when this wave fires. */
  turnsRemaining: number;
  states: string[];
  /** "live": the wave has voted and its primary night is still counting. */
  status: "complete" | "live" | "upcoming";
}

export function groupCandidatesByParty(
  enrichedCandidates: EnrichedCandidate[],
  partyMap: Map<string, PoliticalParty>
): PartyGroup[] {
  const partiesPresent = [...new Set(enrichedCandidates.map((c) => c.party))];
  const byParty = partiesPresent
    .map((partyId) => {
      const partyCandidates = enrichedCandidates
        .filter((c) => c.party === partyId)
        .sort((a, b) => b.primaryScore - a.primaryScore);

      const shares = primarySharePctSoftmax(partyCandidates.map((c) => c.primaryScore));
      const withShare = partyCandidates.map((c, i) => ({
        ...c,
        sharePct: shares[i],
      }));

      const party = partyMap.get(partyId);
      return {
        partyId,
        partyName: party?.name ?? partyId,
        partyColor: party?.color ?? "#888888",
        countryId: (party?.countryId ?? "US") as "US" | "UK" | "DE",
        partyEcon: party?.economicPosition ?? 0,
        partySocial: party?.socialPosition ?? 0,
        hasCompetitivePrimary: partyCandidates.length > 1,
        candidates: withShare,
      };
    })
    .sort((a, b) => b.candidates.length - a.candidates.length);

  return byParty;
}

import { countPrStv, validateRankedBallots } from "@/lib/elections/rules/prStv";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { PrimarySnapshot } from "@/lib/db/types/primarySnapshot";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { allocateSeats, isMultiSeatElection } from "@/lib/elections/resolution/seatAllocation";
import type { PartyGroup } from "./candidateEnrichment";
import type { PollingData } from "./electionResponseTypes";
import type { ElectionMethod } from "@/lib/constants/countries";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

// ---------------------------------------------------------------------------
// Shared seat estimate helper
// ---------------------------------------------------------------------------

/**
 * Recalculates seat estimates from active-candidate vote totals using the same
 * allocator as final resolution. Returns null when the election is not a
 * multi-seat race or there are no votes yet.
 */
export function computeSeatEstimates(
  electionType: string,
  totalSeats: number | null | undefined,
  tally: ElectionVoteTally | null,
  activeCandidateIdSet: Set<string>,
  countryId?: string,
  allocationMethod?: ElectionMethod,
  state?: string
): Record<string, number> | null {
  if (tally?.bgOrdinaryBallot || tally?.bulgarianFoundingBallot) return null;
  // Same gate as the engine: every MULTI_SEAT_TYPES race, plus a "senate"
  // race with more than one seat (Nigerian zones). Keep in sync with
  // allocateSeats and tallyManagement's per-turn estimate.
  const multiSeat = isMultiSeatElection(electionType, totalSeats ?? 0);
  if (!totalSeats || !tally || !multiSeat) {
    return null;
  }

  if (tally.countingMethod === "pr_stv") {
    if (
      !countryHasFeature("ieElections", countryId) ||
      !["dail", "localCouncil"].includes(electionType)
    )
      throw new Error("Ranked PR-STV is supported only for Irish Dail and local council races");
    validateRankedBallots(tally.rankedBallots, tally.totalVotes);
    if (tally.rankedBallots.length === 0) return null;
    return countPrStv([...activeCandidateIdSet], totalSeats, tally.rankedBallots).seats;
  }

  const activeVotes: Record<string, number> = {};
  let totalActiveVotes = 0;
  for (const cid of activeCandidateIdSet) {
    const v = tally.totalVotes[cid] ?? 0;
    if (v > 0) {
      activeVotes[cid] = v;
      totalActiveVotes += v;
    }
  }
  if (totalActiveVotes === 0) return null;

  const ranked = Object.entries(activeVotes)
    .map(([cid, v]) => ({
      id: cid,
      votes: v,
      party: tally.candidateParties?.[cid],
      isNPP: tally.candidateIsNPP?.[cid],
    }))
    .sort((a, b) => b.votes - a.votes || a.id.localeCompare(b.id));
  const authoritativeHouseSeats = state ? { [state]: totalSeats } : {};
  const authoritativeCommonsSeats = state ? { [state]: totalSeats } : {};
  return allocateSeats(
    electionType,
    state,
    totalSeats,
    ranked,
    totalActiveVotes,
    authoritativeHouseSeats,
    undefined,
    authoritativeCommonsSeats,
    countryId,
    allocationMethod
  ).seatsEstimate;
}

// ---------------------------------------------------------------------------
// Polling data builder
// ---------------------------------------------------------------------------

/**
 * The minimum a candidate row needs to appear in polling. `ElectionCandidate`
 * satisfies it structurally; so does a row rebuilt from a finished race's tally
 * after its candidacy document was deleted, which has no `characterId` left.
 */
export interface PollingCandidate {
  _id: { toString(): string };
  characterId?: { toString(): string } | null;
  characterName: string;
  party: string;
  isNPP?: boolean;
}

/**
 * Builds PollingData from tally or live primary scores.
 *
 * General phase: uses cumulative totalVotes from the tally, filtered to active
 * candidates and rescaled to 100% (matches the election detail page).
 *
 * Primary phase: prefers live per-party softmax shares from enriched party
 * groups (same source as the election detail party bars). Hourly
 * `primarySnapshots` are for trend charts only; using them for card % leaves
 * late joiners stuck at 0% on party/list surfaces. Snapshot is retained only
 * as a fallback when live groups are not provided.
 *
 * Returns null when no meaningful data exists (prevents misleading equal-split display).
 */
export function buildPollingData(
  electionType: string,
  countryId: string,
  inPrimary: boolean,
  /**
   * Structural rather than `ElectionCandidate[]` so a finished race can also
   * pass rows REBUILT from the tally, whose candidacy document was deleted
   * after the fact (see `appendHistoricalTallyCandidates`). Without them the
   * polling donut rescales to a survivors-only denominator while the results
   * panel uses the published one, and the two disagree by several points on
   * the same race.
   */
  activeCandidates: PollingCandidate[],
  parties: PoliticalParty[],
  tally: ElectionVoteTally | null,
  latestPrimarySnapshot: PrimarySnapshot | null,
  charPartyMap: Map<string, string>,
  /** Live primary party groups with `sharePct` already assigned (detail-page math). */
  livePrimaryByParty?: readonly PartyGroup[] | null
): PollingData | null {
  const activeCandidateIdSet = new Set(activeCandidates.map((c) => c._id.toString()));

  // Build name/party maps from authoritative DB data (NOT stale tally copies)
  const candidateNameById = new Map(
    activeCandidates.map((c) => [c._id.toString(), c.characterName])
  );
  const candidatePartyById = new Map(
    activeCandidates.map((c) => {
      // A row rebuilt from the tally has no character to look up, so it keeps
      // its ballot-time party, which is what an ended race wants anyway.
      const charId = c.characterId ? c.characterId.toString() : null;
      const pid =
        !c.isNPP && charId && charPartyMap.has(charId)
          ? (charPartyMap.get(charId) ?? c.party)
          : c.party;
      return [c._id.toString(), pid] as const;
    })
  );

  // Party lookup maps for name/colour resolution (scoped by countryId)
  const partyNameMap = new Map(
    parties.map((p) => [`${p.countryId ?? "US"}_${p.sequentialId}`, p.name])
  );
  const partyColorMap = new Map(
    parties.map((p) => [`${p.countryId ?? "US"}_${p.sequentialId}`, p.color])
  );

  const resolvePartyName = (pid: string): string =>
    pid === "independent" ? "Independent" : (partyNameMap.get(`${countryId}_${pid}`) ?? pid);

  const resolvePartyColor = (pid: string): string =>
    pid === "independent" ? "#9CA3AF" : (partyColorMap.get(`${countryId}_${pid}`) ?? "#9CA3AF");

  const emptyPolling: PollingData = {
    leaderId: null,
    leaderName: null,
    leaderParty: null,
    sharesPct: {},
    candidateNames: {},
    candidateParties: {},
    candidatePartyNames: {},
    candidatePartyColors: {},
    source: null,
  };

  if (!inPrimary) {
    // General phase — use vote tally
    if (!tally || Object.keys(tally.totalVotes).length === 0) return null;

    // Compute from cumulative totalVotes to match the election detail page calculation
    let activeVoteTotal = 0;
    const activeCandidateVotes: Record<string, number> = {};
    for (const [cid, votes] of Object.entries(tally.totalVotes)) {
      if (activeCandidateIdSet.has(cid) && votes > 0) {
        activeCandidateVotes[cid] = votes;
        activeVoteTotal += votes;
      }
    }
    if (Object.keys(activeCandidateVotes).length === 0) return null;

    const filteredSharesPct: Record<string, number> = {};
    for (const [cid, votes] of Object.entries(activeCandidateVotes)) {
      filteredSharesPct[cid] =
        activeVoteTotal > 0 ? Math.round((votes / activeVoteTotal) * 100 * 10) / 10 : 0;
    }

    const filteredNames: Record<string, string> = {};
    const filteredParties: Record<string, string> = {};
    for (const cid of Object.keys(filteredSharesPct)) {
      const name = candidateNameById.get(cid);
      const party = candidatePartyById.get(cid);
      if (name) filteredNames[cid] = name;
      if (party) filteredParties[cid] = party;
    }

    const leaderId =
      Object.entries(filteredSharesPct).sort(
        (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
      )[0]?.[0] ?? null;

    const filteredPartyNames: Record<string, string> = {};
    const filteredPartyColors: Record<string, string> = {};
    for (const [cid, pid] of Object.entries(filteredParties)) {
      filteredPartyNames[cid] = resolvePartyName(pid);
      filteredPartyColors[cid] = resolvePartyColor(pid);
    }

    return {
      leaderId,
      leaderName: leaderId ? (filteredNames[leaderId] ?? null) : null,
      leaderParty: leaderId ? (filteredParties[leaderId] ?? null) : null,
      sharesPct: filteredSharesPct,
      candidateNames: filteredNames,
      candidateParties: filteredParties,
      candidatePartyNames: filteredPartyNames,
      candidatePartyColors: filteredPartyColors,
      source: "general",
    };
  }

  // Primary phase — prefer live enriched shares (detail-page parity).
  if (livePrimaryByParty && livePrimaryByParty.length > 0) {
    return buildLivePrimaryPolling(livePrimaryByParty, activeCandidateIdSet);
  }

  // Fallback: latest primary snapshot (legacy callers / tests without live groups)
  if (!latestPrimarySnapshot) return emptyPolling;

  const sharesPct: Record<string, number> = {};
  const candidateNames: Record<string, string> = {};
  const candidateParties: Record<string, string> = {};
  for (const entries of Object.values(latestPrimarySnapshot.byParty)) {
    for (const entry of entries) {
      // Skip snapshot entries whose candidate is no longer active (e.g. they
      // withdrew or switched races after this snapshot was recorded). The
      // snapshot is not regenerated on withdrawal, so without this filter a
      // ghost candidate renders in the primary card — and unclickably, since
      // the renderer can't find them among the active candidates. Mirrors the
      // active-candidate filtering the general-phase branch already applies.
      if (!activeCandidateIdSet.has(entry.candidateId)) continue;
      sharesPct[entry.candidateId] = entry.sharePct;
      candidateNames[entry.candidateId] = entry.characterName;
      candidateParties[entry.candidateId] = entry.party;
    }
  }

  const primaryPartyNames: Record<string, string> = {};
  const primaryPartyColors: Record<string, string> = {};
  for (const [cid, pid] of Object.entries(candidateParties)) {
    primaryPartyNames[cid] = resolvePartyName(pid);
    primaryPartyColors[cid] = resolvePartyColor(pid);
  }

  const snapshotGroups: PrimaryLeaderGroup[] = Object.entries(latestPrimarySnapshot.byParty).map(
    ([pid, entries]) => ({
      partyId: pid,
      partyName: resolvePartyName(pid),
      partyColor: resolvePartyColor(pid),
      candidates: entries.map((e) => ({
        id: e.candidateId,
        characterName: e.characterName,
        sharePct: e.sharePct,
      })),
    })
  );
  const primaryLeaders = primaryLeadersByParty(snapshotGroups, activeCandidateIdSet);
  const only = primaryLeaders.length === 1 ? primaryLeaders[0] : null;

  return {
    leaderId: only?.candidateId ?? null,
    leaderName: only?.name ?? null,
    leaderParty: only?.partyId ?? null,
    primaryLeaders,
    sharesPct,
    candidateNames,
    candidateParties,
    candidatePartyNames: primaryPartyNames,
    candidatePartyColors: primaryPartyColors,
    source: "primary",
  };
}

/** One party primary's front-runner. */
export interface PrimaryLeader {
  partyId: string;
  partyName: string;
  partyColor: string;
  candidateId: string;
  name: string;
  sharePct: number;
  /** Candidates in this party's primary. One means nobody is running against them. */
  fieldSize: number;
}

/**
 * Pick the front-runner of each party primary. Every party primary sums to
 * 100 on its own, so shares are only comparable inside one party and the race
 * has no single leader until the general. Ties break on candidate id so the
 * answer never depends on document order.
 */
/** The fields a primary leader is chosen from; live and snapshot groups both supply them. */
export type PrimaryLeaderGroup = Pick<PartyGroup, "partyId" | "partyName" | "partyColor"> & {
  candidates: readonly { id: string; characterName: string; sharePct: number }[];
};

export function primaryLeadersByParty(
  groups: readonly PrimaryLeaderGroup[],
  activeCandidateIdSet?: ReadonlySet<string>
): PrimaryLeader[] {
  const leaders: PrimaryLeader[] = [];
  for (const group of groups) {
    const field = group.candidates.filter(
      (c) => !activeCandidateIdSet || activeCandidateIdSet.has(c.id)
    );
    if (field.length === 0) continue;
    const top = [...field].sort((a, b) => b.sharePct - a.sharePct || a.id.localeCompare(b.id))[0];
    leaders.push({
      partyId: group.partyId,
      partyName: group.partyName,
      partyColor: group.partyColor,
      candidateId: top.id,
      name: top.characterName,
      sharePct: top.sharePct,
      fieldSize: field.length,
    });
  }
  return leaders.sort(
    (a, b) => a.partyName.localeCompare(b.partyName) || a.partyId.localeCompare(b.partyId)
  );
}

/** Build primary polling from live party-group softmax shares. */
function buildLivePrimaryPolling(
  livePrimaryByParty: readonly PartyGroup[],
  activeCandidateIdSet?: ReadonlySet<string>
): PollingData {
  const sharesPct: Record<string, number> = {};
  const candidateNames: Record<string, string> = {};
  const candidateParties: Record<string, string> = {};
  const candidatePartyNames: Record<string, string> = {};
  const candidatePartyColors: Record<string, string> = {};

  for (const group of livePrimaryByParty) {
    for (const candidate of group.candidates) {
      if (activeCandidateIdSet && !activeCandidateIdSet.has(candidate.id)) continue;
      sharesPct[candidate.id] = candidate.sharePct;
      candidateNames[candidate.id] = candidate.characterName;
      candidateParties[candidate.id] = group.partyId;
      candidatePartyNames[candidate.id] = group.partyName;
      candidatePartyColors[candidate.id] = group.partyColor;
    }
  }

  const primaryLeaders = primaryLeadersByParty(livePrimaryByParty, activeCandidateIdSet);
  // A race-level leader exists only when a single party is fielding candidates.
  const only = primaryLeaders.length === 1 ? primaryLeaders[0] : null;

  return {
    leaderId: only?.candidateId ?? null,
    leaderName: only?.name ?? null,
    leaderParty: only?.partyId ?? null,
    primaryLeaders,
    sharesPct,
    candidateNames,
    candidateParties,
    candidatePartyNames,
    candidatePartyColors,
    source: "primary",
  };
}

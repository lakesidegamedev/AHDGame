/**
 * Nigeria presidential election resolution. `generalResolution` dispatches NG
 * president elections here.
 *
 * Rule: the candidate with the most national votes wins outright iff their
 * party also cleared 25% in at least four of the six geopolitical zones;
 * otherwise the top two parties' nominees contest a run-off.
 *
 * The `decide*` core is pure (no DB) and fully unit-tested; the DB wrapper maps
 * its decision onto the shared `seatPresidentialExecutive` seating or a run-off
 * spawn.
 */
import { logger } from "@/lib/observability/logger";
import { ObjectId } from "mongodb";
import type { Db } from "@/lib/mongodb";
import type { Campaign } from "@/lib/db/types/campaign";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { resolveVpIds } from "@/lib/elections/resolution/resolveVpIds";
import { seatPresidentialExecutive } from "@/lib/elections/resolution/presidentExecutiveSeating";
import {
  resolveNigeriaPresidentialResult,
  NG_ZONES,
} from "@/lib/elections/presidential/nigeriaPresidentialElectionEngine";
import { captureElectionResultSnapshot } from "@/lib/elections/liveResults/captureResultSnapshot";
import { captureElectionWon } from "@/lib/analytics/electionAnalytics";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { Document } from "mongodb";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { statesCollection } from "@/lib/db/repositories/states";

/** Minimal candidate shape the decision needs (id + party key). */
export interface NGPresidentCandidate {
  id: string;
  party: string;
}

export type NGPresidentDecision =
  | { outcome: "won"; winnerCandidateId: string; winnerPartyId: string }
  | { outcome: "runoff"; runoffCandidateIds: string[]; runoffPartyIds: string[] }
  | { outcome: "indeterminate" };

/**
 * Pure resolution: from per-zone, per-candidate vote tallies and the candidate
 * roster, decide the NG presidential outcome. Party keys are opaque — we group
 * candidates by `party`, run the spread rule, then map the winning/top-two
 * parties back to their leading candidate.
 */
export function decideNGPresidentOutcome(
  candidates: NGPresidentCandidate[],
  totalVotesByUnit: Record<string, Record<string, number>>,
  zoneIds?: readonly string[]
): NGPresidentDecision {
  const partyOf = new Map(candidates.map((c) => [c.id, c.party]));
  const unitKeys = Object.keys(totalVotesByUnit);
  const hasLegacyZone = unitKeys.some((k) => (NG_ZONES as readonly string[]).includes(k));
  const zones: readonly string[] =
    zoneIds && zoneIds.length > 0
      ? zoneIds
      : !hasLegacyZone && unitKeys.length > 0
        ? unitKeys
        : NG_ZONES;

  // Per-zone, per-party tallies (group candidate votes by their party).
  const zonePartyTallies: Record<string, Record<string, number>> = {};
  for (const zone of zones) {
    const byCandidate = totalVotesByUnit[zone] ?? {};
    const byParty: Record<string, number> = {};
    for (const [candidateId, votes] of Object.entries(byCandidate)) {
      const party = partyOf.get(candidateId);
      if (!party) continue;
      byParty[party] = (byParty[party] ?? 0) + votes;
    }
    zonePartyTallies[zone] = byParty;
  }

  const result = resolveNigeriaPresidentialResult(zonePartyTallies, zones);

  // National votes per candidate (to pick each party's leading nominee).
  const candidateVotes: Record<string, number> = {};
  for (const zone of zones) {
    for (const [candidateId, votes] of Object.entries(totalVotesByUnit[zone] ?? {})) {
      candidateVotes[candidateId] = (candidateVotes[candidateId] ?? 0) + votes;
    }
  }
  const leadingCandidateOfParty = (party: string): string | undefined => {
    let best: string | undefined;
    let bestVotes = -1;
    for (const c of candidates) {
      if (c.party === party && (candidateVotes[c.id] ?? 0) > bestVotes) {
        best = c.id;
        bestVotes = candidateVotes[c.id] ?? 0;
      }
    }
    return best;
  };

  if (result.outcome === "won" && result.winnerPartyId) {
    const winnerCandidateId = leadingCandidateOfParty(result.winnerPartyId);
    if (winnerCandidateId) {
      return { outcome: "won", winnerCandidateId, winnerPartyId: result.winnerPartyId };
    }
  }

  const runoffPartyIds = result.runoffPartyIds;
  if (runoffPartyIds) {
    const runoffCandidateIds = runoffPartyIds
      .map((p) => leadingCandidateOfParty(p))
      .filter((id): id is string => id != null);
    // Distinct candidates required for a meaningful run-off.
    if (new Set(runoffCandidateIds).size >= 2) {
      return {
        outcome: "runoff",
        runoffCandidateIds,
        runoffPartyIds: [...runoffPartyIds],
      };
    }
  }

  return { outcome: "indeterminate" };
}

/**
 * Resolve a completed NG presidential election. Reads the per-zone tally,
 * applies the spread rule, and seats the winner via the shared
 * `seatPresidentialExecutive`. A run-off is resolved in v1 by seating the
 * leading finalist (a two-way contest always clears the spread, so it resolves
 * to the national front-runner); a modelled second-round campaign is a future
 * refinement. Returns true when the election was resolved.
 */
export async function resolveNGPresidentElection(
  db: Db,
  election: Election,
  tally: ElectionVoteTally,
  now: Date,
  currentTurn = election.endTurn ?? 0
): Promise<boolean> {
  const candidateParties = tally.candidateParties ?? {};
  const candidateIds = Object.keys(candidateParties);
  if (candidateIds.length === 0) return false;

  const candidates = await electionCandidatesCollection(db)
    .find({
      _id: { $in: candidateIds.map((id) => new ObjectId(id)) },
      status: "active",
    })
    .toArray();
  const candidateMap = new Map(candidates.map((c) => [c._id.toString(), c]));

  const liveNgRegions = await statesCollection(db)
    .find({ countryId: election.countryId ?? "NG" }, { projection: { _id: 1 } })
    .toArray();
  const zoneIds = liveNgRegions.map((r) => r._id as string);

  const decision = decideNGPresidentOutcome(
    candidates.map((c) => ({ id: c._id.toString(), party: c.party })),
    tally.totalVotesByUnit ?? {},
    zoneIds.length > 0 ? zoneIds : undefined
  );
  if (decision.outcome === "indeterminate") {
    logger.warn("Turn", "NG president election indeterminate; retrying next turn", {
      electionId: election._id.toString(),
      reason: "no zone votes yet",
    });
    return false;
  }

  // Pick the candidate to seat: outright winner, or the leading run-off finalist
  // by national vote (v1 — second-round campaign not modelled).
  let winnerCandidateId: string;
  if (decision.outcome === "won") {
    winnerCandidateId = decision.winnerCandidateId;
  } else {
    const totals = tally.totalVotes ?? {};
    winnerCandidateId = decision.runoffCandidateIds.reduce((best, id) =>
      (totals[id] ?? 0) > (totals[best] ?? 0) ? id : best
    );
    logger.info(
      "Turn",
      "NG president run-off resolved to leading finalist without a zone-spread winner",
      { electionId: election._id.toString(), winnerCandidateId }
    );
  }

  const winnerCandidate = candidateMap.get(winnerCandidateId);
  if (!winnerCandidate) {
    logger.error(
      "Turn",
      "NG president winner has no ElectionCandidate; retrying next turn",
      undefined,
      { electionId: election._id.toString(), winnerCandidateId }
    );
    return false;
  }

  const previousPresident = await electedOfficialsCollection<Document>(db)
    .findOne({
      countryId: election.countryId ?? "NG",
      officeType: "president",
    })
    .catch(() => null);

  try {
    await seatPresidentialExecutive(db, {
      election,
      winnerCandidate,
      ...(await resolveVpIds(db, election, winnerCandidate)),
      now,
      turn: currentTurn,
    });
  } catch (err) {
    logger.error("Turn", "NG president seating failed; retrying next turn", err, {
      electionId: election._id.toString(),
      winnerCandidateId,
    });
    await electionVoteTalliesCollection(db).updateOne(
      { electionId: election._id },
      { $set: { executiveSeatingPending: true, updatedAt: now } }
    );
    return false;
  }

  await electionVoteTalliesCollection(db).updateOne(
    { electionId: election._id, finalized: { $ne: true } },
    {
      $set: {
        finalized: true,
        executiveSeatingPending: false,
        resolutionMode: "majority",
        updatedAt: now,
      },
    }
  );

  // Post-finalize cleanup: withdraw remaining candidates and clear campaigns.
  await electionCandidatesCollection<Document>(db).updateMany(
    { electionId: election._id, status: "active" },
    { $set: { status: "withdrawn", withdrawnAt: now } }
  );
  await campaignsCollection(db).deleteMany({ electionId: election._id });

  await captureElectionResultSnapshot(db, election, now);

  if (!winnerCandidate.isNPP && winnerCandidate.characterId) {
    const totals = tally.totalVotes ?? {};
    const votesCast = Object.values(totals).reduce((sum, votes) => sum + votes, 0);
    const winnerVotes = totals[winnerCandidateId] ?? 0;
    const runnerVotes = Object.entries(totals)
      .filter(([candidateId]) => candidateId !== winnerCandidateId)
      .reduce((highest, [, votes]) => Math.max(highest, votes), 0);
    const winnerAccount = await charactersCollection<{ userId?: ObjectId }>(db)
      .findOne({ _id: winnerCandidate.characterId }, { projection: { userId: 1 } })
      .catch(() => null);
    await captureElectionWon({
      db,
      accountId: winnerAccount?.userId?.toString(),
      electionId: election._id.toString(),
      electionType: election.electionType,
      partyId: winnerCandidate.party,
      seatCount: 1,
      voteSharePct: votesCast > 0 ? (winnerVotes / votesCast) * 100 : 0,
      marginPct: votesCast > 0 ? ((winnerVotes - runnerVotes) / votesCast) * 100 : 0,
      incumbent:
        (!winnerCandidate.isNPP &&
          previousPresident?.characterId?.equals(winnerCandidate.characterId)) ||
        (!!winnerCandidate.isNPP && previousPresident?.nppId?.equals(winnerCandidate.nppId)) ||
        false,
      nationId: election.countryId ?? "NG",
      turn: currentTurn,
    });
  }

  logger.info("Turn", "NG president election resolved and winner seated", {
    electionId: election._id.toString(),
    winnerCandidateId,
  });
  return true;
}

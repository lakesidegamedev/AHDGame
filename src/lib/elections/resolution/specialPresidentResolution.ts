/**
 * Resolves a special presidential election for countries that elect their
 * president over two rounds. A first round winner needs more than half the
 * votes; otherwise the top two meet in a runoff. The winner is seated like any
 * presidential win: previous cabinet cleared, elected term counted.
 */

import { createHash } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import type { Campaign } from "@/lib/db/types/campaign";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { getElectionsCollection } from "@/lib/db/collections/elections";
import { MS_PER_TURN } from "@/lib/constants/turnTime";
import { initElectionVoteTally } from "@/lib/elections/engine/tallyManagement";
import { initPresidentVoteTally } from "@/lib/elections/presidential/presidentTallyInitialization";
import { captureElectionResultSnapshot } from "@/lib/elections/liveResults/captureResultSnapshot";
import type { CountryId } from "@/lib/constants/countries";
import { postSuccessionNews } from "@/lib/elections/resolution/successionNews";
import { resolveVpIds } from "@/lib/elections/resolution/resolveVpIds";
import { seatPresidentialExecutive } from "@/lib/elections/resolution/presidentExecutiveSeating";
import { recordPresidentialTenure } from "@/lib/elections/resolution/presidentialTenureLedger";
import { vacatePresidency } from "@/lib/elections/resolution/presidentResolution";
import { usesNationalUsPresidentialVote } from "@/lib/countries/us/elections/presidentialAmendment";
import { decideNationalUsPresident } from "@/lib/countries/us/elections/presidentialAmendmentResult";
import { ensureCampaignForCandidate } from "@/lib/campaigns/createInitialCampaign";
import {
  decideTwoRoundPresident,
  SPECIAL_PRESIDENT_RUNOFF_TURNS,
} from "@/lib/elections/rules/twoRoundPresident";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";

const followupId = (source: string) =>
  new ObjectId(
    createHash("sha256").update(`special-president-runoff:${source}`).digest("hex").slice(0, 24)
  );

async function openRunoff(
  db: Db,
  election: Election,
  finalists: ElectionCandidate[],
  now: Date,
  turn: number
): Promise<void> {
  const electionId = followupId(String(election._id));
  const isNationalUsVote = usesNationalUsPresidentialVote(election.usPresidentialMethod);
  const candidates = electionCandidatesCollection(db);
  const nextCandidates = finalists.map((c) => ({
    ...c,
    _id: followupId(String(c._id)),
    electionId,
    status: "active" as const,
    enteredAt: now,
  }));
  await candidates.bulkWrite(
    nextCandidates.map((candidate) => ({
      updateOne: {
        filter: { _id: candidate._id },
        update: { $setOnInsert: candidate },
        upsert: true,
      },
    })),
    { ordered: false }
  );
  const existingTally = await electionVoteTalliesCollection(db).findOne(
    { electionId },
    { projection: { _id: 1 } }
  );
  if (!existingTally) {
    const primaryResults = { byParty: {}, recordedAt: now };
    if (isNationalUsVote)
      await initPresidentVoteTally(electionId, nextCandidates, primaryResults, db);
    else await initElectionVoteTally(electionId, nextCandidates, election.state, primaryResults);
  }
  if (isNationalUsVote) {
    for (const candidate of nextCandidates) {
      const candidateId = candidate.isNPP ? candidate.nppId : candidate.characterId;
      if (!candidateId) throw new Error("Runoff finalist has no eligible campaign holder");
      await ensureCampaignForCandidate({
        db,
        electionId,
        candidateId,
        candidateIsNPP: candidate.isNPP === true,
        party: candidate.party,
        now,
      });
    }
  }
  await (
    await getElectionsCollection(db)
  ).updateOne(
    { _id: electionId },
    {
      $setOnInsert: {
        ...election,
        _id: electionId,
        status: "active",
        resolving: false,
        specialPresidentRound: 2,
        specialPresidentPredecessorId: election._id,
        startTurn: turn,
        primaryEndTurn: turn,
        endTurn: turn + SPECIAL_PRESIDENT_RUNOFF_TURNS,
        startTime: now,
        primaryEndTime: now,
        endTime: new Date(now.getTime() + SPECIAL_PRESIDENT_RUNOFF_TURNS * MS_PER_TURN),
        durationHours: SPECIAL_PRESIDENT_RUNOFF_TURNS,
        primaryDurationHours: 0,
        createdAt: now,
        updatedAt: now,
      },
    },
    { upsert: true }
  );
  await (
    await getElectionsCollection(db)
  ).updateOne(
    { _id: election._id },
    {
      $set: {
        specialPresidentRunoffId: electionId,
        ...(isNationalUsVote ? { usPresidentialRunoffId: electionId } : {}),
      },
    }
  );
}

async function markResolved(db: Db, election: Election, now: Date): Promise<void> {
  await (
    await getElectionsCollection(db)
  ).updateOne({ _id: election._id }, { $set: { status: "resolved", updatedAt: now } });
}

/**
 * True once the round is certified and the race marked resolved, null when there is nothing to count so the
 * caller falls back to the generic no-vote handling.
 */
export async function resolveSpecialPresidentElection(
  db: Db,
  election: Election,
  tally: ElectionVoteTally | null,
  now: Date,
  turn: number
): Promise<boolean | null> {
  const method = election.usPresidentialMethod;
  const isNationalUsVote = usesNationalUsPresidentialVote(method);
  if (!tally) {
    if (!isNationalUsVote) return null;
    await vacatePresidency(db, election, now, "resolved without national ballots", turn);
    await markResolved(db, election, now);
    return true;
  }
  const candidates = await electionCandidatesCollection(db)
    .find({
      electionId: election._id,
      ...(tally.finalized || tally.usPresidentialResult || tally.directPresidentialResult
        ? {}
        : { status: "active" }),
    })
    .toArray();
  if (tally.finalized) {
    await campaignsCollection(db).deleteMany({ electionId: election._id });
    await captureElectionResultSnapshot(db, election, now);
    await markResolved(db, election, now);
    return true;
  }
  const votes = Object.fromEntries(
    candidates.map((c) => [String(c._id), tally.totalVotes[String(c._id)] ?? 0])
  );
  const round = election.specialPresidentRound ?? 1;
  const decision = isNationalUsVote
    ? (tally.usPresidentialResult ?? decideNationalUsPresident(method, round, votes))
    : (tally.directPresidentialResult ?? decideTwoRoundPresident(votes, round));
  if (decision.outcome === "no_votes") {
    if (!isNationalUsVote) return null;
    await vacatePresidency(db, election, now, "resolved with zero national votes", turn);
    await markResolved(db, election, now);
    return true;
  }

  if (isNationalUsVote && !tally.usPresidentialResult) {
    const activeIds = new Set(Object.keys(votes));
    const totalVotesByUnit = Object.fromEntries(
      Object.entries(tally.totalVotesByUnit ?? {}).map(([unit, unitVotes]) => [
        unit,
        Object.fromEntries(Object.entries(unitVotes).filter(([id]) => activeIds.has(id))),
      ])
    );
    await electionVoteTalliesCollection(db).updateOne(
      { electionId: election._id, usPresidentialResult: { $exists: false } },
      {
        $set: {
          usPresidentialResult: decision,
          totalVotes: votes,
          totalVotesByUnit,
          updatedAt: now,
        },
      }
    );
  }

  // Certified before any candidacy closes, so a retry reaches the same result.
  if (!isNationalUsVote && !tally.directPresidentialResult) {
    await electionVoteTalliesCollection(db).updateOne(
      { electionId: election._id, directPresidentialResult: { $exists: false } },
      { $set: { directPresidentialResult: decision, updatedAt: now } }
    );
  }

  if (decision.outcome === "runoff") {
    const finalists = decision.finalistIds.map((id) =>
      candidates.find((c) => String(c._id) === id)
    );
    if (finalists.some((c) => !c)) throw new Error("Special presidential runoff lost a finalist");
    // A person may hold one active candidacy, so round one closes before round two opens.
    await electionCandidatesCollection(db).updateMany(
      { electionId: election._id, status: "active" },
      { $set: { status: "withdrawn", withdrawnAt: now } }
    );
    await openRunoff(db, election, finalists as ElectionCandidate[], now, turn);
  } else {
    const winner = candidates.find((c) => String(c._id) === decision.winnerId);
    if (!winner) throw new Error("Special presidential winner missing");
    const runningMate = await resolveVpIds(db, election, winner);
    await seatPresidentialExecutive(db, {
      election,
      winnerCandidate: winner,
      ...runningMate,
      now,
      turn,
    });
    if (isNationalUsVote) {
      await recordPresidentialTenure(db, election.countryId, winner.party, election._id.toString());
    }
    await postSuccessionNews(election.countryId as CountryId, {
      event: "seated",
      office: "president",
      ...(winner.characterName ? { holderName: winner.characterName } : {}),
    });
  }
  await electionCandidatesCollection(db).updateMany(
    { electionId: election._id, status: "active" },
    { $set: { status: "withdrawn", withdrawnAt: now } }
  );
  await electionVoteTalliesCollection(db).updateOne(
    { electionId: election._id },
    { $set: { finalized: true, resolvedAtTurn: turn, updatedAt: now } }
  );
  await campaignsCollection(db).deleteMany({ electionId: election._id });
  await captureElectionResultSnapshot(db, election, now);
  await markResolved(db, election, now);
  return true;
}

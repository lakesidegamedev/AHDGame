/**
 * Resolves direct national presidential elections for countries outside the US
 * electoral-college, NG spread, BR bespoke, and RU native engines
 * (IR, MX, KR, TW, FR, UKR, TR).
 *
 * Countries in `DIRECT_TWO_ROUND_PRESIDENCIES` (FR, IR, UKR, TR) require more
 * than 50% of cast votes in round one, otherwise the top two meet in a 12-turn
 * general-only runoff. Other direct countries (MX, KR, TW) resolve by direct
 * plurality.
 */

import { createHash } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { MS_PER_TURN } from "@/lib/constants/turnTime";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { getElectionsCollection } from "@/lib/db/collections/elections";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { initElectionVoteTally } from "@/lib/elections/engine/tallyInitialization";
import { captureElectionResultSnapshot } from "@/lib/elections/liveResults/captureResultSnapshot";
import { resolveVpIds } from "@/lib/elections/resolution/resolveVpIds";
import { seatPresidentialExecutive } from "@/lib/elections/resolution/presidentExecutiveSeating";
import { vacatePresidency } from "@/lib/elections/resolution/presidentResolution";
import { recordPresidentialTenure } from "@/lib/elections/resolution/presidentialTenureLedger";
import { postSuccessionNews } from "@/lib/elections/resolution/successionNews";
import {
  decideTwoRoundPresident,
  type TwoRoundDecision,
} from "@/lib/elections/rules/twoRoundPresident";

/** Direct presidential countries requiring >50% majority or a round-2 runoff. */
export const DIRECT_TWO_ROUND_PRESIDENCIES: ReadonlySet<string> = new Set<CountryId>([
  "FR",
  "IR",
  "RU",
  "UKR",
  "TR",
]);

/** General-only duration (turns) for a round-2 direct presidential runoff. */
export const DIRECT_PRESIDENT_RUNOFF_TURNS = 12;

export function usesTwoRoundDirectPresident(countryId: string | null | undefined): boolean {
  return countryId != null && DIRECT_TWO_ROUND_PRESIDENCIES.has(countryId);
}

/** Deterministic ObjectId for round-2 runoff election and candidate docs. */
const runoffObjectId = (source: string) =>
  new ObjectId(
    createHash("sha256").update(`direct-president-runoff:${source}`).digest("hex").slice(0, 24)
  );

function decidePlurality(votes: Readonly<Record<string, number>>): TwoRoundDecision {
  const ranked = Object.entries(votes)
    .filter(([, count]) => Number.isFinite(count) && count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const top = ranked[0];
  if (!top) return { outcome: "no_votes" };
  return { outcome: "won", winnerId: top[0] };
}

export function decideDirectNationalPresident(
  countryId: string | null | undefined,
  votes: Readonly<Record<string, number>>,
  round: 1 | 2
): TwoRoundDecision {
  return usesTwoRoundDirectPresident(countryId)
    ? decideTwoRoundPresident(votes, round)
    : decidePlurality(votes);
}

async function markResolved(db: Db, election: Election, now: Date): Promise<void> {
  await (
    await getElectionsCollection(db)
  ).updateOne({ _id: election._id }, { $set: { status: "resolved", updatedAt: now } });
}

async function withdrawActiveCandidates(db: Db, election: Election, now: Date): Promise<void> {
  await electionCandidatesCollection(db).updateMany(
    { electionId: election._id, status: "active" },
    { $set: { status: "withdrawn", withdrawnAt: now } }
  );
}

async function openDirectRunoff(
  db: Db,
  election: Election,
  finalists: ElectionCandidate[],
  now: Date,
  turn: number
): Promise<void> {
  const runoffId = runoffObjectId(String(election._id));
  const candidatesCol = electionCandidatesCollection(db);
  const nextCandidates: ElectionCandidate[] = finalists.map((c) => ({
    ...c,
    _id: runoffObjectId(String(c._id)),
    electionId: runoffId,
    status: "active" as const,
    enteredAt: now,
  }));

  await candidatesCol.bulkWrite(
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
    { electionId: runoffId },
    { projection: { _id: 1 } }
  );
  if (!existingTally) {
    const primaryResults = { byParty: {}, recordedAt: now };
    await initElectionVoteTally(
      runoffId,
      nextCandidates,
      election.countryId ?? election.state,
      primaryResults
    );
  }

  await (
    await getElectionsCollection(db)
  ).updateOne(
    { _id: runoffId },
    {
      $setOnInsert: {
        ...election,
        _id: runoffId,
        status: "active",
        resolving: false,
        specialPresidentRound: 2,
        specialPresidentPredecessorId: election._id,
        startTurn: turn,
        primaryEndTurn: turn,
        endTurn: turn + DIRECT_PRESIDENT_RUNOFF_TURNS,
        startTime: now,
        primaryEndTime: now,
        endTime: new Date(now.getTime() + DIRECT_PRESIDENT_RUNOFF_TURNS * MS_PER_TURN),
        durationHours: DIRECT_PRESIDENT_RUNOFF_TURNS,
        primaryDurationHours: 0,
        createdAt: now,
        updatedAt: now,
      },
    },
    { upsert: true }
  );
  await (
    await getElectionsCollection(db)
  ).updateOne({ _id: election._id }, { $set: { specialPresidentRunoffId: runoffId } });
}

/**
 * Resolve a direct national presidential election. Returns true once the round
 * is resolved (winner seated, runoff opened, or presidency vacated).
 */
export async function resolveDirectNationalPresidentElection(
  db: Db,
  election: Election,
  tally: ElectionVoteTally | null,
  now: Date,
  turn: number
): Promise<boolean> {
  if (!tally) {
    await vacatePresidency(db, election, now, "resolved without ballots", turn);
    await markResolved(db, election, now);
    return true;
  }

  if (tally.finalized) {
    await campaignsCollection(db).deleteMany({ electionId: election._id });
    await captureElectionResultSnapshot(db, election, now);
    await markResolved(db, election, now);
    return true;
  }

  const candidates = await electionCandidatesCollection(db)
    .find({
      electionId: election._id,
      ...(tally.directPresidentialResult ? {} : { status: "active" as const }),
    })
    .toArray();
  const votes = Object.fromEntries(
    candidates.map((c) => [String(c._id), tally.totalVotes?.[String(c._id)] ?? 0])
  );

  const countryId = (election.countryId ?? "US") as CountryId;
  const round: 1 | 2 = election.specialPresidentRound === 2 ? 2 : 1;
  const decision =
    tally.directPresidentialResult ?? decideDirectNationalPresident(countryId, votes, round);

  if (decision.outcome === "no_votes") {
    await vacatePresidency(db, election, now, "resolved without ballots", turn);
    await markResolved(db, election, now);
    return true;
  }

  // Certify first: a retry after a failure below must reach the same result
  // even though the first round's candidacies have been closed by then.
  if (!tally.directPresidentialResult) {
    await electionVoteTalliesCollection(db).updateOne(
      { electionId: election._id, directPresidentialResult: { $exists: false } },
      { $set: { directPresidentialResult: decision, updatedAt: now } }
    );
  }

  if (decision.outcome === "runoff") {
    const finalists = decision.finalistIds.map((id) =>
      candidates.find((c) => String(c._id) === id)
    );
    if (finalists.some((c) => !c)) {
      throw new Error("Direct presidential runoff lost a finalist");
    }
    // A person may hold one active candidacy, so round one closes before round two opens.
    await withdrawActiveCandidates(db, election, now);
    await openDirectRunoff(db, election, finalists as ElectionCandidate[], now, turn);
  } else {
    const winner = candidates.find((c) => String(c._id) === decision.winnerId);
    if (!winner) {
      throw new Error("Direct presidential winner missing");
    }
    await seatPresidentialExecutive(db, {
      election,
      winnerCandidate: winner,
      ...(await resolveVpIds(db, election, winner)),
      now,
      turn,
    });
    await recordPresidentialTenure(db, countryId, winner.party, election._id.toString());
    await postSuccessionNews(countryId, {
      event: "seated",
      office: "president",
      ...(winner.characterName ? { holderName: winner.characterName } : {}),
    });
  }

  await withdrawActiveCandidates(db, election, now);
  await electionVoteTalliesCollection(db).updateOne(
    { electionId: election._id },
    { $set: { finalized: true, resolvedAtTurn: turn, updatedAt: now } }
  );
  await campaignsCollection(db).deleteMany({ electionId: election._id });
  await captureElectionResultSnapshot(db, election, now);
  await markResolved(db, election, now);
  return true;
}

import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { ObjectId, type Db, type Document } from "mongodb";
import { withSessionDb } from "@/lib/db/sessionDb";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import type { NominationResolutionResult } from "@/lib/elections/resolution/conventionResolution";
import type { Election } from "@/lib/db/types";

/** Identify pending pairs without redirecting unrelated presidential primaries. */
export async function findUsPresidentialPairIds(
  db: Db,
  elections: Election[]
): Promise<ObjectId[]> {
  const presidents = elections.filter(
    (election) =>
      (election.countryId ?? COUNTRY_CONFIGS.US.id) === COUNTRY_CONFIGS.US.id &&
      election.electionType === "president"
  );
  if (!presidents.length) return [];
  const result = new Map(
    presidents
      .filter((election) => election.usDualNominationPending)
      .map((election) => [election._id.toString(), election._id])
  );
  const unmarked = presidents.filter((election) => !result.has(election._id.toString()));
  if (!unmarked.length) return [...result.values()];
  const presCandidates = (
    await electionCandidatesCollection(db)
      .find(
        {
          electionId: { $in: unmarked.map((election) => election._id) },
          status: "active",
          candidacyException: "us_presidential_primary",
        },
        { projection: { electionId: 1, characterId: 1, candidacyException: 1 } }
      )
      .toArray()
  ).filter(
    (candidate) =>
      candidate.candidacyException === "us_presidential_primary" &&
      unmarked.some((election) => election._id.equals(candidate.electionId))
  );
  if (!presCandidates.length) return [...result.values()];
  const otherCandidates = (
    await electionCandidatesCollection(db)
      .find(
        {
          characterId: { $in: presCandidates.map((candidate) => candidate.characterId) },
          status: "active",
          electionId: { $nin: presidents.map((election) => election._id) },
        },
        { projection: { electionId: 1, characterId: 1 } }
      )
      .toArray()
  ).filter(
    (candidate) => !presidents.some((election) => election._id.equals(candidate.electionId))
  );
  if (!otherCandidates.length) return [...result.values()];
  const senate = await electionsCollection<Document>(db)
    .find(
      {
        _id: { $in: otherCandidates.map((candidate) => candidate.electionId) },
        countryId: { $in: [COUNTRY_CONFIGS.US.id, null] },
        electionType: "senate",
        status: { $in: ["upcoming", "active", "completed"] },
      },
      { projection: { _id: 1, countryId: 1, electionType: 1, status: 1 } }
    )
    .toArray();
  const senateIds = new Set(
    senate
      .filter(
        (election) =>
          election.electionType === "senate" &&
          (election.countryId ?? COUNTRY_CONFIGS.US.id) === COUNTRY_CONFIGS.US.id &&
          ["upcoming", "active", "completed"].includes(election.status)
      )
      .map((election) => election._id.toString())
  );
  const people = new Set(
    otherCandidates
      .filter((candidate) => senateIds.has(candidate.electionId.toString()))
      .map((candidate) => candidate.characterId.toString())
  );
  for (const candidate of presCandidates)
    if (people.has(candidate.characterId.toString()))
      result.set(candidate.electionId.toString(), candidate.electionId);
  return [...result.values()];
}

/** Fail closed when an admin-triggered sweep did not finish nomination. */
export async function hasUnfinishedUsNominations(db: Db, ids: ObjectId[]): Promise<boolean> {
  if (!ids.length) return false;
  const [elections, candidates, tallies] = await Promise.all([
    electionsCollection(db)
      .find({ _id: { $in: ids } })
      .toArray(),
    electionCandidatesCollection(db)
      .find({ electionId: { $in: ids }, status: "active" })
      .toArray(),
    electionVoteTalliesCollection(db)
      .find({ electionId: { $in: ids } })
      .toArray(),
  ]);
  return elections.some((election) => {
    const active = candidates.filter((candidate) => candidate.electionId.equals(election._id));
    const tally = tallies.find((row) => row.electionId.equals(election._id));
    if (tally?.primaryResults) return false;
    if (!active.length) return election.usPrimaryNomination != null;
    const pin = election.usPrimaryNomination;
    const hasGeneralVotes =
      tally &&
      (Object.values(tally.totalVotes ?? {}).some((votes) => votes > 0) ||
        (tally.turnSnapshots?.length ?? 0) > 0);
    return !(
      pin &&
      hasGeneralVotes &&
      active.every(
        (candidate) =>
          pin.winnerIds.includes(candidate._id.toString()) &&
          (candidate.isNPP || candidate.presidentialNomineeAt)
      )
    );
  });
}

/** Retire concurrent Senate campaigns before making presidential nominations final. */
export async function finalizeUsPresidentialNominees(
  db: Db,
  electionId: ObjectId,
  nomineeIds: ObjectId[],
  winnerIds: string[],
  boundary: string,
  resolutionByParty: Record<string, NominationResolutionResult>,
  now: Date,
  currentTurn: number
): Promise<ObjectId[]> {
  if (nomineeIds.length === 0) return [];
  return withSessionDb(db, async (tx) => {
    const presidential = await electionsCollection<Document>(tx).findOne({ _id: electionId });
    if (!presidential) throw new Error("Presidential election disappeared during nomination");
    const currentBoundary =
      typeof presidential.primaryEndTurn === "number"
        ? `turn:${presidential.primaryEndTurn}`
        : `time:${new Date(presidential.primaryEndTime ?? 0).toISOString()}`;
    if (
      (presidential.countryId ?? COUNTRY_CONFIGS.US.id) !== COUNTRY_CONFIGS.US.id ||
      presidential.electionType !== "president" ||
      !["active", "upcoming"].includes(presidential.status) ||
      currentBoundary !== boundary
    ) {
      throw new Error("Presidential election changed during nomination");
    }
    const pinned = presidential.usPrimaryNomination;
    if (
      pinned?.boundary === boundary &&
      JSON.stringify([...pinned.winnerIds].sort()) !== JSON.stringify([...winnerIds].sort())
    ) {
      throw new Error("Presidential nomination changed during resolution");
    }
    if (pinned?.boundary !== boundary) {
      await electionsCollection<Document>(tx).updateOne(
        { _id: electionId },
        { $set: { usPrimaryNomination: { boundary, winnerIds, resolutionByParty } } }
      );
    }
    const candidates = electionCandidatesCollection<Document>(tx);
    const nominees = await candidates
      .find({
        _id: { $in: nomineeIds },
        electionId,
        status: "active",
        isNPP: { $in: [false, null] },
      })
      .toArray();
    if (nominees.length !== nomineeIds.length)
      throw new Error("Presidential nominee changed during resolution");
    const otherRows = await candidates
      .find({
        characterId: { $in: nominees.map((n) => n.characterId) },
        status: "active",
        electionId: { $ne: electionId },
      })
      .toArray();
    const raceIds = otherRows.map((row) => row.electionId);
    const races = raceIds.length
      ? await electionsCollection<Document>(tx)
          .find({
            _id: { $in: raceIds },
            electionType: "senate",
            countryId: { $in: [COUNTRY_CONFIGS.US.id, null] },
          })
          .toArray()
      : [];
    const live = races.filter((race) => race.status === "upcoming" || race.status === "active");
    if (live.length) {
      const fence = await electionsCollection<Document>(tx).updateMany(
        { _id: { $in: live.map((race) => race._id) }, status: { $in: ["upcoming", "active"] } },
        { $inc: { candidacyRevision: 1 } }
      );
      if (fence.matchedCount !== live.length)
        throw new Error("Senate election changed during nomination");
    }
    const isClosed = (race: Document) =>
      (race.status !== "active" && race.status !== "upcoming") ||
      (typeof race.endTurn === "number"
        ? currentTurn >= race.endTurn
        : race.endTime != null && now >= new Date(race.endTime));
    const open = live.filter((race) => !isClosed(race));
    const closedIds = new Set(races.filter(isClosed).map((race) => race._id.toString()));
    const preserveCharacters = new Set(
      otherRows
        .filter((row) => closedIds.has(row.electionId.toString()))
        .map((row) => row.characterId.toString())
    );
    const openIds = new Set(open.map((race) => race._id.toString()));
    const senate = otherRows.filter((row) => openIds.has(row.electionId.toString()));
    if (senate.length) {
      await candidates.updateMany(
        { _id: { $in: senate.map((row) => row._id) }, status: "active" },
        {
          $set: {
            status: "withdrawn",
            withdrawnAt: now,
            withdrawalReason: "presidential_nomination",
          },
        }
      );
      const tallies = await electionVoteTalliesCollection<Document>(tx)
        .find({ electionId: { $in: senate.map((row) => row.electionId) } })
        .toArray();
      const tallyWrites = tallies.map((tally) => {
        const unset: Record<string, ""> = {};
        for (const row of senate.filter((candidate) =>
          candidate.electionId.equals(tally.electionId)
        )) {
          const id = row._id.toString();
          for (const field of ["totalVotes", "candidateNames", "candidateParties", "seatsEstimate"])
            unset[`${field}.${id}`] = "";
          for (const unit of Object.keys(tally.totalVotesByUnit ?? {}))
            unset[`totalVotesByUnit.${unit}.${id}`] = "";
        }
        return {
          updateOne: {
            filter: { _id: tally._id },
            update: { $unset: unset, $set: { updatedAt: now } },
          },
        };
      });
      if (tallyWrites.length)
        await electionVoteTalliesCollection<Document>(tx).bulkWrite(tallyWrites);
      await candidates.updateMany(
        {
          status: "active",
          campaignSuspended: true,
          $or: senate.map((row) => ({
            electionId: row.electionId,
            endorsedElectionCandidateId: row._id,
          })),
        },
        { $set: { endorsementTargetWithdrawnAt: now }, $unset: { endorsedElectionCandidateId: "" } }
      );
      await campaignsCollection<Document>(tx).bulkWrite(
        senate.map((row) => ({
          updateMany: {
            filter: {
              electionId: row.electionId,
              candidateId: row.characterId,
              status: { $ne: "archived" },
            },
            update: {
              $set: {
                status: "archived",
                archivedAt: now,
                archivedReason: "withdrawn",
                updatedAt: now,
              },
            },
          },
        }))
      );
    }
    const updated = await candidates.updateMany(
      { _id: { $in: nomineeIds }, electionId, status: "active" },
      { $set: { presidentialNomineeAt: now } }
    );
    if (updated.matchedCount !== nomineeIds.length)
      throw new Error("Presidential nominee changed during resolution");
    const removable = nominees
      .filter((nominee) => !preserveCharacters.has(nominee.characterId.toString()))
      .map((nominee) => nominee._id);
    if (removable.length)
      await candidates.updateMany(
        { _id: { $in: removable }, electionId, status: "active" },
        { $unset: { candidacyException: "" } }
      );
    return senate.map((row) => row._id);
  });
}

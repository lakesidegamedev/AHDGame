import { ObjectId, type Db, type Document } from "mongodb";
import { withSessionDb } from "@/lib/db/sessionDb";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { removeWithdrawnCandidateFromTally } from "@/lib/elections/engine/tallyCleaner";
import type { NominationResolutionResult } from "@/lib/elections/resolution/conventionResolution";

/** Retire concurrent Senate campaigns before making presidential nominations final. */
export async function finalizeUsPresidentialNominees(
  db: Db,
  electionId: ObjectId,
  nomineeIds: ObjectId[],
  winnerIds: string[],
  boundary: string,
  resolutionByParty: Record<string, NominationResolutionResult>,
  now: Date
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
      (presidential.countryId ?? "US") !== "US" ||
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
          .find({ _id: { $in: raceIds }, electionType: "senate", countryId: { $in: ["US", null] } })
          .toArray()
      : [];
    if (races.some((race) => race.status === "completed"))
      throw new Error("Senate election awaiting certification");
    const open = races.filter((race) => race.status === "upcoming" || race.status === "active");
    if (open.length) {
      const fence = await electionsCollection<Document>(tx).updateMany(
        { _id: { $in: open.map((race) => race._id) }, status: { $in: ["upcoming", "active"] } },
        { $inc: { candidacyRevision: 1 } }
      );
      if (fence.matchedCount !== open.length)
        throw new Error("Senate election changed during nomination");
    }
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
      for (const row of senate) {
        await removeWithdrawnCandidateFromTally(tx, row.electionId, row._id.toString());
      }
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
      { $unset: { candidacyException: "" }, $set: { presidentialNomineeAt: now } }
    );
    if (updated.matchedCount !== nomineeIds.length)
      throw new Error("Presidential nominee changed during resolution");
    return senate.map((row) => row._id);
  });
}

import { MongoServerError, ObjectId, type Db } from "mongodb";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { senateExpulsionsCollection } from "@/lib/db/repositories/senateExpulsions";
import { seededRng } from "@/lib/elections/rules/successionFill";
import { nppImpeachmentVote } from "@/lib/impeachment/autoVoteNpps";
import { resolvePartyTier } from "@/lib/parties/partyTier";
import { afterCommit, unboundDb, withSessionDb } from "@/lib/db/sessionDb";
import { notifyGovernorOfSenateVacancy } from "@/lib/governors/senateVacancy";
import { badRequest, conflict, forbidden } from "@/lib/api/errors";

export type Vote = "aye" | "nay" | "abstain";
export interface SenateExpulsion {
  _id: ObjectId; // durable case identity
  seatId: ObjectId;
  targetId: ObjectId;
  targetKind: "character" | "npp";
  targetName: string;
  targetParty?: string;
  state: string;
  senateClass: 1 | 2 | 3;
  electedAt?: Date;
  reason: string;
  filedBy: ObjectId;
  filedByName: string;
  openedTurn: number;
  endsOnTurn: number;
  status: "voting" | "passed" | "failed" | "stale";
  votes: Record<string, Vote>;
  resolvedAt?: Date;
  finalTally?: { seats: number; ayes: number; nays: number; needed: number };
}
const senateFilter = { officeType: "senate", ...officialsCountryScope("US") };
const cases = (db: Db) => senateExpulsionsCollection<SenateExpulsion>(db);
const keyOf = (o: ElectedOfficial) =>
  o.characterId ? o.characterId.toString() : o.nppId ? `npp_${o.nppId.toString()}` : null;
const weightOf = (o: ElectedOfficial) => {
  const seats = o.seatsHeld ?? 1;
  return Number.isFinite(seats) && seats > 0 ? seats : 0;
};

export function tallySenateExpulsion(
  officials: readonly ElectedOfficial[],
  votes: Record<string, Vote>
) {
  let seats = 0,
    ayes = 0,
    nays = 0;
  for (const official of officials) {
    const key = keyOf(official);
    if (!key) continue;
    const weight = weightOf(official);
    seats += weight;
    if (votes[key] === "aye") ayes += weight;
    else if (votes[key] === "nay") nays += weight;
  }
  return { seats, ayes, nays, needed: Math.ceil((seats * 2) / 3) };
}

export async function seatedSenators(db: Db) {
  return electedOfficialsCollection(db).find(senateFilter).toArray();
}

export async function fileSenateExpulsion(
  db: Db,
  filerId: ObjectId,
  filerName: string,
  seatId: ObjectId,
  reason: string,
  turn: number,
  expected: { targetKind: "character" | "npp"; targetId: ObjectId; electedAt: Date }
) {
  try {
    return await withSessionDb(db, async (tx) => {
      const officials = electedOfficialsCollection(tx);
      const filer = await officials.findOne({ ...senateFilter, characterId: filerId });
      if (!filer || weightOf(filer) <= 0)
        throw forbidden("Only a sitting US senator can file a motion.");
      const target = await officials.findOne({ ...senateFilter, _id: seatId });
      if (
        !target ||
        (!target.characterId && !target.nppId) ||
        !target.state ||
        !target.senateClass ||
        !target.electedAt
      )
        throw badRequest("That Senate seat has no eligible incumbent.");
      if (weightOf(target) !== 1)
        throw badRequest("Multi-seat NPP blocs cannot be expelled as one senator.");
      const targetId = (target.characterId ?? target.nppId)!;
      const targetKind = target.characterId ? "character" : "npp";
      if (
        targetKind !== expected.targetKind ||
        !targetId.equals(expected.targetId) ||
        target.electedAt.getTime() !== expected.electedAt.getTime()
      ) {
        throw conflict("The selected senator or term changed. Refresh and choose again.");
      }
      const identity =
        targetKind === "character"
          ? { characterId: expected.targetId }
          : { nppId: expected.targetId };
      // The seat write serializes concurrent filings even before index bootstrap.
      const fence = await officials.updateOne(
        {
          ...senateFilter,
          _id: seatId,
          ...identity,
          state: target.state,
          senateClass: target.senateClass,
          electedAt: target.electedAt,
        },
        { $inc: { senateExpulsionRevision: 1 } }
      );
      if (!fence.matchedCount) throw conflict("The Senate seat changed; try again.");
      const previous = await cases(tx).findOne({
        seatId,
        electedAt: target.electedAt,
        status: "voting",
      });
      if (previous) throw conflict("An expulsion motion is already open for this seat.");
      const record: SenateExpulsion = {
        _id: new ObjectId(),
        seatId,
        targetId,
        targetKind,
        targetName: target.characterName ?? "Senator",
        targetParty: target.party,
        state: target.state,
        senateClass: target.senateClass,
        electedAt: target.electedAt,
        reason,
        filedBy: filerId,
        filedByName: filerName,
        openedTurn: turn,
        endsOnTurn: turn + 24,
        status: "voting",
        votes: {},
      };
      await cases(tx).insertOne(record);
      return record;
    });
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000)
      throw conflict("An expulsion motion is already open for this seat.");
    throw error;
  }
}

export async function castSenateExpulsionVote(
  db: Db,
  caseId: ObjectId,
  voterId: ObjectId,
  vote: Vote,
  turn: number
) {
  return withSessionDb(db, async (tx) => {
    const voter = await electedOfficialsCollection(tx).findOne({
      ...senateFilter,
      characterId: voterId,
    });
    if (!voter || weightOf(voter) <= 0) throw forbidden("Only a sitting US senator can vote.");
    const result = await cases(tx).updateOne(
      { _id: caseId, status: "voting", endsOnTurn: { $gt: turn } },
      { $set: { [`votes.${voterId}`]: vote } }
    );
    if (!result.matchedCount) throw conflict("This motion is not open for voting.");
  });
}

/** Resolve only after the voting window, with a guarded seat update inside the same transaction. */
export async function resolveSenateExpulsion(db: Db, caseId: ObjectId, turn: number, now: Date) {
  return withSessionDb(db, async (tx) => {
    const motion = await cases(tx).findOne({
      _id: caseId,
      status: "voting",
      endsOnTurn: { $lte: turn },
    });
    if (!motion) return;
    const seatId = motion.seatId;
    const officials = await seatedSenators(tx);
    const target = officials.find((o) => o._id.equals(seatId));
    const sameHolder =
      target &&
      (motion.targetKind === "character"
        ? target.characterId?.equals(motion.targetId)
        : target.nppId?.equals(motion.targetId));
    const sameTerm =
      target &&
      target.state === motion.state &&
      target.senateClass === motion.senateClass &&
      (motion.electedAt
        ? target.electedAt?.getTime() === motion.electedAt.getTime()
        : !target.electedAt);
    if (!sameHolder || !sameTerm || !target || weightOf(target) !== 1) {
      await cases(tx).updateOne(
        { _id: motion._id, status: "voting" },
        { $set: { status: "stale", resolvedAt: now } }
      );
      return;
    }
    const nppIds = officials.flatMap((o) => (o.nppId ? [o.nppId] : []));
    const npps = await nppsCollection(tx)
      .find({ _id: { $in: nppIds } })
      .toArray();
    const parties = await politicalPartiesCollection(tx).find({ countryId: "US" }).toArray();
    const majors = new Set(
      parties.filter((p) => resolvePartyTier(p) === "major").map((p) => String(p.sequentialId))
    );
    const targetDoc =
      motion.targetKind === "character"
        ? await charactersCollection(tx).findOne({ _id: motion.targetId })
        : npps.find((n) => n._id.equals(motion.targetId));
    const votes = { ...motion.votes };
    for (const official of officials) {
      if (!official.nppId) continue;
      const key = `npp_${official.nppId}`;
      if (votes[key]) continue;
      const npp = npps.find((n) => n._id.equals(official.nppId!));
      votes[key] = nppImpeachmentVote({
        nppParty: official.party,
        nppStance: npp?.policies,
        targetParty: motion.targetParty,
        targetStance: targetDoc?.policies,
        majorPartyIds: majors,
        rng: seededRng(`${seatId}:${motion.openedTurn}:${key}`),
      });
    }
    const tally = tallySenateExpulsion(officials, votes);
    const passed = tally.seats > 0 && tally.ayes >= tally.needed;
    if (passed) {
      const identity =
        motion.targetKind === "character"
          ? { characterId: motion.targetId }
          : { nppId: motion.targetId };
      const removed = await electedOfficialsCollection(tx).updateOne(
        {
          _id: seatId,
          ...senateFilter,
          ...identity,
          state: motion.state,
          senateClass: motion.senateClass,
          electedAt: motion.electedAt ?? { $exists: false },
          seatsHeld: target.seatsHeld ?? { $exists: false },
        },
        {
          $set: { characterId: null, isNPP: false, updatedAt: now },
          $unset: { nppId: "", characterName: "", party: "", electedAt: "", seatsHeld: "" },
        }
      );
      if (!removed.matchedCount) throw conflict("The Senate seat changed before removal.");
      const holderFilter = {
        _id: motion.targetId,
        "currentOffice.type": "senate",
        "currentOffice.state": motion.state,
        $or: [
          { "currentOffice.senateClass": motion.senateClass },
          { "currentOffice.senateClass": { $exists: false } },
        ],
      };
      const clearOffice = { $set: { currentOffice: null, updatedAt: now } };
      if (motion.targetKind === "character")
        await charactersCollection(tx).updateOne(holderFilter, clearOffice);
      else await nppsCollection(tx).updateOne(holderFilter, clearOffice);
      await notifyGovernorOfSenateVacancy(tx, motion.state, motion.senateClass);
      await afterCommit(tx, async () => {
        const { triggerLeadershipElectionsAfterChamberVote } =
          await import("@/lib/congress/leadershipElections");
        await triggerLeadershipElectionsAfterChamberVote(unboundDb(tx), "senate", now);
      });
    }
    await cases(tx).updateOne(
      { _id: motion._id, status: "voting" },
      { $set: { status: passed ? "passed" : "failed", votes, finalTally: tally, resolvedAt: now } }
    );
  });
}

/** Turn processing closes motions even when no player opens the Senate page. */
export async function processSenateExpulsions(db: Db, turn: number, now: Date): Promise<number> {
  const due = await cases(db)
    .find({ status: "voting", endsOnTurn: { $lte: turn } })
    .toArray();
  for (const motion of due) await resolveSenateExpulsion(db, motion._id, turn, now);
  return due.length;
}

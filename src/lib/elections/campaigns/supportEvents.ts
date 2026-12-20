import { ObjectId, type Db, type Document } from "mongodb";
import type { ElectionCandidate } from "@/lib/db/types/election";
import type { PlayerEndorsement } from "@/lib/db/types/nppInfluence";
import { boundSession } from "@/lib/db/sessionDb";
import {
  SUPPORT_DEBATE_LOSS_PENALTY,
  SUPPORT_DEBATE_WIN_BUMP,
  SUPPORT_ENDORSEMENT_BUMP,
} from "@/lib/elections/engine/electionFormulaFactors";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { playerEndorsementsCollection } from "@/lib/db/repositories/playerEndorsements";

export function clampedSupportDelta(delta: number): Document {
  return {
    $min: [100, { $max: [0, { $add: [{ $ifNull: ["$support", 50] }, delta] }] }],
  };
}

export async function applyEndorsementSupportBump(
  db: Db,
  characterId: ObjectId,
  revoking = false
): Promise<number> {
  const delta = revoking ? -SUPPORT_ENDORSEMENT_BUMP : SUPPORT_ENDORSEMENT_BUMP;
  const result = await electionCandidatesCollection(db).updateMany(
    { characterId, status: "active" },
    [{ $set: { support: clampedSupportDelta(delta) } }]
  );
  return result.modifiedCount;
}

export interface DebateSupportParticipant {
  kind: "character" | "npp";
  characterId?: ObjectId;
  nppId?: ObjectId;
}

/**
 * Apply Support mood swing to active candidate rows in an election when a
 * debate resolves decisively (winner +4, loser -2, clamped to [0, 100]).
 * Draws are a no-op.
 */
export async function applyDebateSupportOutcome(
  db: Db,
  electionId: ObjectId,
  winner: DebateSupportParticipant,
  loser: DebateSupportParticipant
): Promise<void> {
  const candidates = electionCandidatesCollection(db);
  const applyTo = async (participant: DebateSupportParticipant, delta: number) => {
    const filter: Record<string, unknown> = { electionId, status: "active" };
    if (participant.kind === "character" && participant.characterId) {
      filter.characterId = participant.characterId;
    } else if (participant.kind === "npp" && participant.nppId) {
      filter.nppId = participant.nppId;
    } else {
      return;
    }
    await candidates.updateMany(filter, [{ $set: { support: clampedSupportDelta(delta) } }]);
  };
  await Promise.all([
    applyTo(winner, SUPPORT_DEBATE_WIN_BUMP),
    applyTo(loser, -SUPPORT_DEBATE_LOSS_PENALTY),
  ]);
}

interface EndorsementWithSupport extends PlayerEndorsement {
  supportDeltas?: { candidateId: ObjectId; delta: number }[];
}

export async function transitionPlayerEndorsement(
  db: Db,
  args: {
    characterId: ObjectId;
    characterName: string;
    electionId: ObjectId;
    candidate?: Pick<ElectionCandidate, "_id" | "characterId" | "characterName" | "isNPP">;
    now: Date;
  }
) {
  if (!boundSession(db)) throw new Error("Player endorsement changes require a transaction.");

  const { characterId, characterName, electionId, candidate, now } = args;
  const endorsements = playerEndorsementsCollection<EndorsementWithSupport>(db);
  const candidates = electionCandidatesCollection(db);
  const active = await endorsements.find({ characterId, electionId, isActive: true }).toArray();
  if (candidate && active.length === 1 && active[0].candidateId.equals(candidate._id)) {
    return { endorsement: active[0], withdrawn: [] };
  }

  if (active.length > 0) {
    await endorsements.updateMany(
      { _id: { $in: active.map((prior) => prior._id) }, isActive: true },
      { $set: { isActive: false, withdrawnAt: now } }
    );
    // A row without a ledger has no provable credit to reverse.
    const reverseOps = active.flatMap((prior) =>
      (prior.supportDeltas ?? []).map(({ candidateId, delta }) => ({
        updateOne: {
          filter: { _id: candidateId },
          update: [{ $set: { support: clampedSupportDelta(-delta) } }],
        },
      }))
    );
    if (reverseOps.length > 0) {
      await candidates.bulkWrite(reverseOps);
    }
  }

  if (!candidate) return { endorsement: null, withdrawn: active };

  const supportDeltas: NonNullable<EndorsementWithSupport["supportDeltas"]> = [];
  if (!candidate.isNPP && candidate.characterId) {
    const rows = await candidates
      .find(
        { characterId: candidate.characterId, status: "active" },
        { projection: { support: 1 } }
      )
      .toArray();
    const grantIds: ObjectId[] = [];
    for (const row of rows) {
      const current = row.support ?? 50;
      const delta = Math.min(100, Math.max(0, current + SUPPORT_ENDORSEMENT_BUMP)) - current;
      if (delta === 0) continue;
      grantIds.push(row._id);
      supportDeltas.push({ candidateId: row._id, delta });
    }
    if (grantIds.length > 0) {
      await candidates.updateMany({ _id: { $in: grantIds } }, [
        { $set: { support: clampedSupportDelta(SUPPORT_ENDORSEMENT_BUMP) } },
      ]);
    }
  }

  const endorsement: EndorsementWithSupport = {
    _id: new ObjectId(),
    characterId,
    characterName,
    electionId,
    candidateId: candidate._id,
    candidateName: candidate.characterName,
    isActive: true,
    createdAt: now,
    supportDeltas,
  };
  await endorsements.insertOne(endorsement);
  return { endorsement, withdrawn: active };
}

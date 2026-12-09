import { ObjectId, type ClientSession, type Db, type Document } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { Union } from "@/lib/db/types/union";
import { runWithOptionalTransaction } from "@/lib/db/runWithOptionalTransaction";
import { isUnionsBanned, UNIONS_BANNED_MESSAGE } from "@/lib/labour/unionLaws";
import {
  isUnionProsecutionBarred,
  UNION_PROSECUTION_MESSAGE,
} from "@/lib/unions/unionProsecutionBar";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { unionLeaderVotesCollection } from "@/lib/db/repositories/unionLeaderVotes";

export type ResignUnionLeadershipResult =
  { ok: true; status: 200 } | { ok: false; status: number; error: string };

interface Resignation {
  token: ObjectId;
  characterId: ObjectId;
  at: Date;
}

interface UnionWithResignations extends Union {
  pendingResignations?: Resignation[];
}

export async function resignUnionLeadership(
  db: Db,
  character: Character,
  unionId: string
): Promise<ResignUnionLeadershipResult> {
  if (!ObjectId.isValid(unionId)) {
    return { ok: false, status: 400, error: "Invalid union ID" };
  }
  const unionObjectId = new ObjectId(unionId);
  const unions = unionsCollection<UnionWithResignations>(db);
  const union = await unions.findOne({ _id: unionObjectId });
  if (!union) return { ok: false, status: 404, error: "Union not found" };

  const ownsUnion = union.ownerId?.equals(character._id) === true;
  const pending = union.pendingResignations?.find((row) => row.characterId.equals(character._id));
  if (!ownsUnion && pending) {
    await finishResignation(pending);
    return { ok: true, status: 200 };
  }
  if (await isUnionProsecutionBarred(db, character._id)) {
    return { ok: false, status: 403, error: UNION_PROSECUTION_MESSAGE };
  }
  if (!ownsUnion) {
    return { ok: false, status: 403, error: "You do not lead this union." };
  }
  if (await isUnionsBanned(db, union.countryId)) {
    return { ok: false, status: 403, error: UNIONS_BANNED_MESSAGE };
  }

  const resignation = { token: new ObjectId(), characterId: character._id, at: new Date() };
  const resign = async (session?: ClientSession): Promise<ResignUnionLeadershipResult> => {
    const claim = await unions.updateOne(
      { _id: unionObjectId, ownerId: character._id },
      {
        $set: { ownerId: null, updatedAt: resignation.at },
        $unset: { pendingLeaderCharacterId: "", ownerType: "" },
        ...(!session ? { $push: { pendingResignations: resignation } } : {}),
      },
      { session }
    );
    if (claim.modifiedCount !== 1) {
      return { ok: false, status: 409, error: "Union leadership changed. Please refresh." };
    }
    await finishResignation(resignation, session);
    return { ok: true, status: 200 };
  };
  return runWithOptionalTransaction(resign, () => resign());

  async function finishResignation(row: Resignation, session?: ClientSession) {
    const current = session ? null : await unions.findOne({ _id: unionObjectId });
    if (!current?.ownerId?.equals(row.characterId)) {
      await charactersCollection(db).updateOne(
        { _id: row.characterId, unionLeaderOf: unionObjectId },
        { $set: { unionLeaderOf: null, updatedAt: new Date() } },
        { session }
      );
    }
    // A retry can only clear ballots from the leadership term it ended.
    await unionLeaderVotesCollection<Document>(db).deleteMany(
      {
        unionId: unionObjectId,
        $or: [{ updatedAt: { $lte: row.at } }, { updatedAt: { $exists: false } }],
      },
      { session }
    );
    if (!session) {
      await unions.updateOne(
        { _id: unionObjectId },
        { $pull: { pendingResignations: { token: row.token } } }
      );
    }
  }
}

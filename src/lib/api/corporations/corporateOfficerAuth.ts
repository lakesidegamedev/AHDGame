import type { Db } from "mongodb";
import type { Corporation, CorporateOfficerRole } from "@/lib/db/types/corporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import { isCorporateOfficer } from "@/lib/corporations/rules/corporateOfficers";
import { requireCeo, type CeoActor } from "./resolveQuery";
import { withAtomicEconomicCommand } from "../withAtomicEconomicCommand";
import { errorResponse } from "../errors";

/** A delegated request uses the same economic fence as appointment and revocation. */
export async function withCorporateOfficerOrCeo(
  db: Db,
  corporation: Corporation,
  actor: CeoActor,
  role: CorporateOfficerRole,
  execute: (db: Db, corporation: Corporation, delegated: boolean) => Promise<Response>
): Promise<Response> {
  const ceoError = requireCeo(corporation, actor);
  if (!ceoError) return execute(db, corporation, false);
  if (!isCorporateOfficer(corporation, actor, role)) return ceoError;

  return withAtomicEconomicCommand(db, async (db) => {
    const corps = corporationsCollection(db);
    const current = await corps.findOne({ _id: corporation._id });
    if (!current || !isCorporateOfficer(current, actor, role)) return ceoError;
    const officer = current.corporateOfficers![role]!;
    const [character, user] = await Promise.all([
      charactersCollection(db).findOne(
        { _id: officer.characterId, userId: officer.userId },
        { projection: { _id: 1 } }
      ),
      usersCollection(db).findOne(
        { _id: officer.userId, isBanned: { $ne: true } },
        { projection: { _id: 1 } }
      ),
    ]);
    if (!character || !user) return ceoError;

    const fence = await corps.updateOne(
      { _id: current._id, [`corporateOfficers.${role}.characterId`]: officer.characterId },
      { $inc: { corporateOfficerRevision: 1 } }
    );
    if (!fence.matchedCount) return errorResponse(409, "The officer appointment changed.");
    return execute(db, current, true);
  });
}

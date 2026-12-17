import { ObjectId, type Db } from "mongodb";
import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api/errors";
import { resolveCorporation, type CeoActor } from "@/lib/api/corporations/resolveQuery";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import type { CorporateOfficerRole } from "@/lib/db/types/corporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import { canAppointCorporateOfficers } from "../rules/corporateOfficers";

export function appointCorporateOfficer(
  db: Db,
  id: string,
  actor: CeoActor,
  role: CorporateOfficerRole,
  characterId: string | null
) {
  return withAtomicEconomicCommand(db, async (db) => {
    const disabled = await requireCorporationActionsEnabled(db);
    if (disabled) return disabled;
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;
    if (!canAppointCorporateOfficers(corporation, actor))
      return errorResponse(403, "Only the sitting CEO can appoint corporate officers.");

    const path = `corporateOfficers.${role}`;
    const now = new Date();
    const corps = corporationsCollection(db);
    const filter = { _id: corporation._id, ceoId: corporation.ceoId, ceoVacant: { $ne: true } };
    if (characterId === null) {
      const result = await corps.updateOne(filter, {
        $unset: { [path]: "" },
        $set: { updatedAt: now },
      });
      return result.matchedCount
        ? NextResponse.json({ officer: null })
        : errorResponse(409, "The CEO has changed.");
    }

    if (!ObjectId.isValid(characterId) || String(corporation.ceoId) === characterId)
      return errorResponse(400, "Choose another active player character.");
    const candidate = await charactersCollection(db).findOne(
      { _id: new ObjectId(characterId), isSynthetic: { $ne: true } },
      { projection: { name: 1, userId: 1 } }
    );
    const user =
      candidate?.userId &&
      (await usersCollection(db).findOne(
        { _id: candidate.userId, isBanned: { $ne: true } },
        { projection: { _id: 1 } }
      ));
    if (!candidate || !user) return errorResponse(400, "Choose another active player character.");

    const result = await corps.updateOne(filter, {
      $set: {
        [path]: {
          characterId: candidate._id,
          userId: candidate.userId,
          name: candidate.name,
          appointedByCeoId: corporation.ceoId,
          ceoTenureCount: corporation.ceoHistory?.length ?? 0,
          appointedAt: now,
        },
        updatedAt: now,
      },
    });
    return result.matchedCount
      ? NextResponse.json({
          officer: { characterId: candidate._id.toHexString(), name: candidate.name },
        })
      : errorResponse(409, "The CEO has changed.");
  });
}

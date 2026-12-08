import type { Db, ObjectId } from "mongodb";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { CABINET_OFFICE_TYPES } from "@/lib/actions/officeActionBonus";
import type { OfficeType } from "@/lib/db/types/character";
import type { CountryId } from "@/lib/constants/countries";
import { charactersCollection } from "@/lib/db/repositories/characters";

/**
 * Preserve the surviving cabinet row after one seat is vacated.
 *
 * When a dual-office UK holder loses one seat (fired, resigned, removed), the
 * other row survives: repoint `currentOffice` at it instead of restoring the
 * legislative seat. Returns true when a surviving row exists (the caller must
 * then skip its legacy office restore); false when none remains, so the caller
 * runs its normal restore. Never touches a `currentOffice` that already moved
 * on from cabinet.
 */
export async function preserveSurvivingCabinetRow(
  db: Db,
  countryId: CountryId,
  characterId: ObjectId,
  now: Date
): Promise<boolean> {
  const survivors = await getCabinetMembersCollection(db)
    .find({ countryId, characterId })
    .project({ positionId: 1, roleSlot: 1 })
    .toArray();
  if (survivors.length === 0) return false;
  const survivor = survivors.find((row) => row.roleSlot === "departmental") ?? survivors[0]!;
  const character = await charactersCollection(db).findOne(
    { _id: characterId },
    { projection: { currentOffice: 1 } }
  );
  const current = character?.currentOffice;
  if (!current || !CABINET_OFFICE_TYPES.has(current.type)) return true;
  if (!("positionId" in current)) return true;
  if (current.positionId === survivor.positionId) return true;
  const survivorOffice: OfficeType = { ...current, positionId: survivor.positionId };
  await charactersCollection(db).updateOne(
    { _id: characterId },
    { $set: { currentOffice: survivorOffice, updatedAt: now } }
  );
  return true;
}

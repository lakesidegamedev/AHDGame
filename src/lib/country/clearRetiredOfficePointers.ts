import type { Db, ObjectId } from "mongodb";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";

/** Clear only a pointer that still names the office being retired. */
export async function clearRetiredOfficePointers(
  db: Db,
  office: {
    officeType: string;
    state?: string;
    characterId?: ObjectId | null;
    nppId?: ObjectId | null;
  },
  now: Date
): Promise<void> {
  const filter = {
    "currentOffice.type": office.officeType,
    ...(office.state ? { "currentOffice.state": office.state } : {}),
  };
  if (office.characterId)
    await charactersCollection(db).updateOne(
      { _id: office.characterId, ...filter },
      { $set: { currentOffice: null, updatedAt: now } }
    );
  if (office.nppId)
    await nppsCollection(db).updateOne(
      { _id: office.nppId, ...filter },
      { $set: { currentOffice: null, updatedAt: now } }
    );
}

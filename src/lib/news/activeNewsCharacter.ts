import { ObjectId, type Db } from "mongodb";
import { usersCollection } from "@/lib/db/repositories/users";
import { charactersCollection } from "@/lib/db/repositories/characters";

export async function activeNewsCharacter(db: Db, userId: string) {
  const id = new ObjectId(userId);
  const user = await usersCollection(db).findOne(
    { _id: id },
    { projection: { activeCharacterId: 1, activeCharacterType: 1 } }
  );
  if (user?.activeCharacterType === "imperial") return null;
  return charactersCollection(db).findOne({
    userId: id,
    ...(user?.activeCharacterId ? { _id: user.activeCharacterId } : {}),
  });
}

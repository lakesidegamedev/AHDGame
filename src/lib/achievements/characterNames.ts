/**
 * Look up the names to stamp on new award rows, so each award remembers the
 * character that earned it even after that character is gone.
 */
import type { Db, ObjectId } from "mongodb";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { retiredCharactersCollection } from "@/lib/db/repositories/retiredCharacters";
import { logger } from "@/lib/observability/logger";
import { normalizeEarnedAsName } from "./earnedAs";

/** Current or retired names for the given character ids, keyed by id string. Never throws. */
export async function loadCharacterNames(
  db: Db,
  characterIds: ReadonlyArray<ObjectId | null | undefined>
): Promise<Map<string, string>> {
  const unique = new Map<string, ObjectId>();
  for (const id of characterIds) if (id) unique.set(id.toString(), id);
  if (unique.size === 0) return new Map();
  try {
    const ids = [...unique.values()];
    const rows = await charactersCollection<{ _id: ObjectId; name?: string }>(db)
      .find({ _id: { $in: ids } }, { projection: { _id: 1, name: 1 } })
      .toArray();
    const names = new Map<string, string>();
    for (const row of rows) {
      const name = normalizeEarnedAsName(row.name);
      if (name) names.set(row._id.toString(), name);
    }

    const missingIds = ids.filter((id) => !names.has(id.toString()));
    if (missingIds.length > 0) {
      try {
        const retiredRows = await retiredCharactersCollection<{
          characterId?: ObjectId;
          snapshot?: { name?: string };
        }>(db)
          .find(
            { characterId: { $in: missingIds } },
            { projection: { characterId: 1, "snapshot.name": 1 } }
          )
          .toArray();
        for (const row of retiredRows) {
          if (!row.characterId) continue;
          const name = normalizeEarnedAsName(row.snapshot?.name);
          if (name && !names.has(row.characterId.toString())) {
            names.set(row.characterId.toString(), name);
          }
        }
      } catch {
        // Ignore when retiredCharacters is unavailable in lightweight mock DBs.
      }
    }
    return names;
  } catch (error) {
    logger.error("achievements", "loadCharacterNames failed", error);
    return new Map();
  }
}

/** The award row with its earning character's name, when one is known. */
export function withCharacterName<T extends { characterId?: ObjectId | null }>(
  doc: T,
  names: ReadonlyMap<string, string>
): T & { characterName?: string } {
  const name = doc.characterId ? names.get(doc.characterId.toString()) : undefined;
  return name ? { ...doc, characterName: name } : doc;
}

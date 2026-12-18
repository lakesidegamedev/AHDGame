import type { Db } from "@/lib/mongodb";
import type { User } from "@/lib/db/types/user";
import {
  canUseProfileBorder,
  isPatreonActive,
  type PatreonTier,
  type ProfileBorderKey,
} from "@/lib/db/types/patreon";
import { ObjectId } from "mongodb";
import { usersCollection } from "@/lib/db/repositories/users";

export interface BorderData {
  borderKey: ProfileBorderKey | null;
  tintColor: string | null;
}

const EMPTY_MAP = new Map<string, BorderData>();

/**
 * Batch-fetch patreon border cosmetics for a set of user IDs.
 * Returns a Map keyed by user ID string → { borderKey, tintColor }.
 *
 * Callers that already have characters can look up via `character.userId`:
 *   const borders = await fetchBordersByUserIds(db, chars.map(c => c.userId));
 *   const b = borders.get(char.userId.toString());
 */
export async function fetchBordersByUserIds(
  db: Db,
  userIds: (ObjectId | string)[]
): Promise<Map<string, BorderData>> {
  if (userIds.length === 0) return EMPTY_MAP;

  const objectIds = [...new Set(userIds.map((id) => id.toString()))]
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));

  if (objectIds.length === 0) return EMPTY_MAP;

  const cursor = usersCollection(db).find({ _id: { $in: objectIds } });
  const users = await (
    typeof cursor.project === "function"
      ? cursor.project<
          Pick<
            User,
            | "_id"
            | "patreonProfileBorder"
            | "patreonHighlightColor"
            | "patreonTier"
            | "patreonExpiresAt"
            | "role"
            | "isAdmin"
          >
        >({
          _id: 1,
          patreonProfileBorder: 1,
          patreonHighlightColor: 1,
          patreonTier: 1,
          patreonExpiresAt: 1,
          role: 1,
          isAdmin: 1,
        })
      : cursor
  ).toArray();

  return new Map(
    users.map((u) => {
      const rawBorder = (u.patreonProfileBorder as ProfileBorderKey | undefined) ?? null;
      const tier = (u.patreonTier ?? null) as PatreonTier;
      const isActive = isPatreonActive(tier, u.patreonExpiresAt ?? null);
      const isAdmin = u.role === "admin" || u.isAdmin === true;
      const borderKey =
        rawBorder && canUseProfileBorder(rawBorder, { tier, isActive, isAdmin }) ? rawBorder : null;
      return [
        u._id.toString(),
        {
          borderKey,
          tintColor: isActive || isAdmin ? (u.patreonHighlightColor ?? null) : null,
        },
      ];
    })
  );
}

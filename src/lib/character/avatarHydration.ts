import { ObjectId, type Db } from "mongodb";
import { usersCollection } from "@/lib/db/repositories/users";
import { resolveCharacterAvatarUrl, type AvatarUserSource } from "./avatarUrl";

/** A character-shaped row that can carry a resolved portrait. */
export interface AvatarHydratableRow {
  avatarUrl?: string | null;
  userId?: ObjectId | string | null;
}

/**
 * Fill `avatarUrl` on character rows that have no uploaded picture with the
 * linked Discord avatar, using one batched `users` lookup.
 *
 * This is the read-time half of the shared rule in `avatarUrl.ts`: uploaded
 * character avatar first, then the linked Discord avatar, never a Google
 * sign-in picture. Every loader that returns character portraits should run
 * its rows through this so the same player looks the same on every surface.
 */
export async function hydrateCharacterAvatars<T extends AvatarHydratableRow>(
  db: Db,
  rows: readonly T[]
): Promise<T[]> {
  const missingUserIds = new Set<string>();
  for (const row of rows) {
    if (row.avatarUrl?.trim()) continue;
    const uid = row.userId?.toString();
    if (uid && ObjectId.isValid(uid)) missingUserIds.add(uid);
  }
  if (missingUserIds.size === 0) return rows as T[];

  const users = await usersCollection(db)
    .find(
      { _id: { $in: [...missingUserIds].map((id) => new ObjectId(id)) } },
      { projection: { _id: 1, discordId: 1, discordAvatar: 1 } }
    )
    .toArray();
  const byUserId = new Map<string, AvatarUserSource>(
    users.map((u) => [
      u._id.toString(),
      { discordId: u.discordId ?? null, discordAvatar: u.discordAvatar ?? null },
    ])
  );

  return rows.map((row) => {
    if (row.avatarUrl?.trim()) return row;
    const user = row.userId ? byUserId.get(row.userId.toString()) : undefined;
    const resolved = resolveCharacterAvatarUrl(row, user);
    return resolved ? { ...row, avatarUrl: resolved } : row;
  });
}

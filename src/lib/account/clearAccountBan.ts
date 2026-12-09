import type { Db, Filter, ObjectId } from "mongodb";
import { invalidateCachedUser } from "@/lib/auth/userDocCache";
import { syncSuspiciousFlagsForBanState } from "@/lib/account/syncSuspiciousFlagsForBanState";
import { usersCollection } from "@/lib/db/repositories/users";
import type { User } from "@/lib/db/types/user";

export async function clearAccountBan(
  db: Db,
  userId: ObjectId,
  requestedAt?: Date
): Promise<boolean> {
  const filter: Filter<User> = { _id: userId };
  if (requestedAt) {
    filter.isBanned = true;
    filter.role = { $ne: "admin" };
    filter.isAdmin = { $ne: true };
    filter.$or = [{ bannedAt: { $exists: false } }, { bannedAt: { $lte: requestedAt } }];
  }
  const result = await usersCollection(db).updateOne(filter, {
    $set: { isBanned: false, updatedAt: new Date() },
    $unset: {
      banReason: "",
      bannedAt: "",
      bannedShareReleaseProcessedAt: "",
      bannedShareReleaseCorporationIds: "",
    },
  });
  if (result.matchedCount === 0) return false;
  invalidateCachedUser(userId.toHexString());
  await syncSuspiciousFlagsForBanState(db, userId, false);
  return true;
}

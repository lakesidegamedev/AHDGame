import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { ObjectId, type Db } from "mongodb";
import { verifyAuth } from "@/lib/auth";
import { credentialSessionIsCurrent } from "@/lib/auth/credentialSession";
import {
  CENTRAL_WRITE_UNAVAILABLE_MESSAGE,
  centralRestoreAccount,
  centralWriteFirst,
  shadowMirrorWrite,
} from "@/lib/auth/centralLogin";
import { authRevocationSnapshotFilter } from "@/lib/auth/sessionIssue";
import { authMigrationFenceAbsentFilter } from "@/lib/auth/sourceFence";
import { invalidateCachedUser } from "@/lib/auth/userDocCache";
import { errorResponse } from "@/lib/api/errors";
import { usersCollection } from "@/lib/db/repositories/users";
import type { User } from "@/lib/db/types/user";

export interface ApplyPasswordUpdateInput {
  db: Db;
  userId: string;
  newPassword: string;
  successMessage: string;
  validateUser: (user: User) => Promise<NextResponse | null>;
}

/**
 * Shared credential update pipeline for change-password and set-password routes:
 * verifies current session snapshot, writes central credential first, updates local hash
 * with revocation stamps, and rolls back on partial failure.
 */
export async function applyPasswordUpdate({
  db,
  userId,
  newPassword,
  successMessage,
  validateUser,
}: ApplyPasswordUpdateInput): Promise<NextResponse> {
  const usersCollectionHandle = usersCollection(db);
  const user = await usersCollectionHandle.findOne({ _id: new ObjectId(userId) });
  if (!user) {
    return errorResponse(404, "User not found");
  }

  // Credential changes require an uncached account-state check against current session iat.
  if (!credentialSessionIsCurrent(userId, user, await verifyAuth())) {
    return errorResponse(401, "Please sign in again before changing your password.", {
      headers: { "Cache-Control": "private, no-store" },
    });
  }

  const refusal = await validateUser(user);
  if (refusal) return refusal;

  const passwordWrite = { op: "password-set", ahdUserId: userId, password: newPassword } as const;
  if (!(await centralWriteFirst(passwordWrite))) {
    return errorResponse(503, CENTRAL_WRITE_UNAVAILABLE_MESSAGE, {
      headers: { "Cache-Control": "private, no-store" },
    });
  }

  const hashedPassword = await bcrypt.hash(newPassword, 12);
  const changedAt = new Date();

  let updated;
  try {
    updated = await usersCollectionHandle.updateOne(
      {
        _id: new ObjectId(userId),
        password: user.password ?? null,
        isBanned: { $ne: true },
        ...authRevocationSnapshotFilter(user.authRevokedAt),
        ...authMigrationFenceAbsentFilter(),
      },
      {
        $set: {
          password: hashedPassword,
        },
        $max: { passwordChangedAt: changedAt, authRevokedAt: changedAt },
      }
    );
  } catch (error) {
    await centralRestoreAccount(user, { password: true });
    throw error;
  }

  if (updated.matchedCount !== 1) {
    await centralRestoreAccount(user, { password: true });
    return errorResponse(
      409,
      "Your account changed during this request. Please sign in and try again.",
      { headers: { "Cache-Control": "private, no-store" } }
    );
  }

  invalidateCachedUser(userId);
  shadowMirrorWrite(passwordWrite);

  return NextResponse.json({ message: successMessage });
}

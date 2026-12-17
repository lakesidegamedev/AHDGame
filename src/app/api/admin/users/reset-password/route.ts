import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { ObjectId } from "mongodb";
import bcrypt from "bcryptjs";
import { authRevocationSnapshotFilter } from "@/lib/auth/sessionIssue";
import { authMigrationFenceAbsentFilter, isAuthMigrationFenced } from "@/lib/auth/sourceFence";
import { invalidateCachedUser } from "@/lib/auth/userDocCache";
import type { User } from "@/lib/db/types/user";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { withNoStore } from "@/lib/api/withNoStore";
import { createAdminLog } from "@/lib/adminLog";
import { parseJsonBody } from "@/lib/api/validate";
import { adminResetPasswordSchema } from "@/lib/api/schemas/admin";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";

// POST /api/admin/users/reset-password — Reset a user's password to a new value.
// Auth: requireAdmin
// Errors: 400, 403, 404, 409, 503
export const POST = withNoStore(async (request: Request) => {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;
    const { admin } = auth;

    const parsed = await parseJsonBody(request, adminResetPasswordSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { userId, newPassword } = parsed.data;
    const objectId = new ObjectId(userId);

    const db = await getDb();
    const usersCollectionHandle = usersCollection(db);

    // Check if user exists
    const user = await usersCollectionHandle.findOne({ _id: objectId });
    if (!user) {
      return errorResponse(404, "User not found");
    }
    // Fenced accounts fail closed on admin reset. Existing 409 shape.
    if (isAuthMigrationFenced(user)) {
      return errorResponse(
        409,
        "This account changed during this request. Please reload and try again."
      );
    }

    // Hash the new password
    const hashedPassword = await bcrypt.hash(newPassword, 12);
    const now = new Date();

    // Remove this process's cached account before starting the write.
    invalidateCachedUser(objectId.toHexString());

    // Serialize against a concurrent credential or revocation change. A banned
    // target stays repairable: ban state is not part of the snapshot and this
    // write never alters it.
    let updated;
    try {
      updated = await usersCollectionHandle.updateOne(
        {
          _id: objectId,
          password: user.password ?? null,
          ...authRevocationSnapshotFilter(user.authRevokedAt),
          ...authMigrationFenceAbsentFilter(),
        },
        {
          $set: {
            password: hashedPassword,
            updatedAt: now,
          },
          $max: { passwordChangedAt: now, authRevokedAt: now },
        }
      );
    } catch {
      return errorResponse(503, "Password reset is temporarily unavailable. Please try again.");
    } finally {
      // A lost acknowledgment may still mean the write committed. Remove any
      // cached account again on every settled write, including failure.
      invalidateCachedUser(objectId.toHexString());
    }

    if (updated.acknowledged !== true) {
      return errorResponse(503, "Password reset is temporarily unavailable. Please try again.");
    }

    if (updated.matchedCount !== 1) {
      return errorResponse(
        409,
        "This account changed during this request. Please reload and try again."
      );
    }

    // Post-commit lookups and audit are best effort: the credential is already
    // rotated, so they must not convert success into a retryable failure.
    // Never log the secret.
    let characterName: string | undefined;
    try {
      const character = await charactersCollection(db).findOne({ userId: objectId });
      characterName = character?.name;
    } catch {
      characterName = undefined;
    }
    try {
      await createAdminLog({
        category: "account",
        action: "password_reset",
        username: user.username,
        characterName,
        adminUsername: admin.username,
      });
    } catch {
      // Best effort; the password change already committed.
    }

    return NextResponse.json({
      success: true,
      message: `Password reset successfully for user: ${user.username}`,
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

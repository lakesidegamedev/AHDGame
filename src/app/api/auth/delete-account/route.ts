import { logger } from "@/lib/observability/logger";
import { NextResponse } from "next/server";
import { assertSameOrigin } from "@/lib/api/assertSameOrigin";
import { conflict, handleRouteError, errorResponse } from "@/lib/api/errors";
import { ObjectId, type Db, type Document } from "mongodb";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { clearAuthCookie, verifyAuth } from "@/lib/auth";
import { credentialSessionIsCurrent } from "@/lib/auth/credentialSession";
import { withNoStore } from "@/lib/api/withNoStore";
import { createAdminLog } from "@/lib/adminLog";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { cascadeCharacterDeletion } from "@/lib/account/cascadeCharacterDeletion";
import { authMigrationFenceAbsentFilter, isAuthMigrationFenced } from "@/lib/auth/sourceFence";
import { stampSubjectDeleted } from "@/lib/financialTxLog/stampDeleted";
import { cleanupCaucusParticipationForCharacters } from "@/lib/caucus/cleanupCaucusParticipationForCharacters";
import { logCharacterDeleted } from "@/lib/db/collections/activityLog";
import { activityLogCollection } from "@/lib/db/repositories/activityLog";
import {
  getAppleSignInConfig,
  openAppleRefreshToken,
  revokeAppleRefreshToken,
} from "@/lib/auth/apple";
import { heldBlocRowIds, releaseVacatedBlocSeats } from "@/lib/elections/vacatedBlocSeats";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import {
  CENTRAL_WRITE_UNAVAILABLE_MESSAGE,
  centralWriteFirst,
  shadowMirrorWrite,
} from "@/lib/auth/centralLogin";
import { usersCollection } from "@/lib/db/repositories/users";
import { stampActionHistoryDeleted } from "@/lib/db/repositories/actionHistory";
import { characterAchievementsCollection } from "@/lib/db/repositories/characterAchievements";
import { retiredCharactersCollection } from "@/lib/db/repositories/retiredCharacters";
import { identityObservationsCollection } from "@/lib/db/repositories/identityObservations";
import { providerLinkHistoryCollection } from "@/lib/db/repositories/providerLinkHistory";
import { adminLogsCollection } from "@/lib/db/repositories/adminLogs";
import { withSessionDb } from "@/lib/db/sessionDb";
import { hasAccountDeletion, invalidateCachedUser } from "@/lib/auth/userDocCache";
import { setAuditRequestContext, setUserContext } from "@/lib/observability/context";
import type { AccountDeletionCommand, User } from "@/lib/db/types/user";

const DELETION_LEASE_MS = 5 * 60_000;

const deletionCommandSchema = z
  .object({
    state: z.enum(["reserved", "cascading", "complete"]),
    reservationId: z.string().min(1),
    requestedAt: z.date(),
    requestedBySessionIat: z.number().int().nonnegative(),
    updatedAt: z.date(),
    workerId: z.string().min(1).optional(),
    workerGeneration: z.number().int().positive().optional(),
    leaseExpiresAt: z.date().optional(),
  })
  .strict()
  .refine((command) =>
    command.workerId === undefined
      ? command.state === "reserved" &&
        command.workerGeneration === undefined &&
        command.leaseExpiresAt === undefined
      : command.workerGeneration !== undefined && command.leaseExpiresAt !== undefined
  );

const accountChanged = "Your account changed during this request. Please sign in and try again.";
const deletionInProgress = "Account deletion is already in progress. Please try again.";

export const DELETE = withNoStore(async (request?: Request) => {
  try {
    if (request) {
      const originError = assertSameOrigin(request);
      if (originError) return originError;
    }
    // Deletion retries validate the signed session directly. The reservation
    // blocks normal auth, and its audit metadata grants no access.
    const payload = await verifyAuth();
    if (!payload || payload.iat === undefined || !ObjectId.isValid(payload.userId)) {
      return errorResponse(401, "Authentication required");
    }
    const { userId, iat } = payload;
    const rateLimit = checkRateLimit(`api/auth/delete-account:${userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const objectId = new ObjectId(userId);
    const db = await getDb();
    const users = usersCollection(db);
    const user = await users.findOne({ _id: objectId }, { readPreference: "primary" });
    if (!user) return errorResponse(404, "User not found");
    if (isAuthMigrationFenced(user)) return errorResponse(409, accountChanged);
    if (!credentialSessionIsCurrent(userId, user, payload)) {
      await clearAuthCookie("user_delete_account");
      return errorResponse(401, "Authentication required");
    }
    if (user.isAdmin === true || user.role === "admin") {
      return errorResponse(
        400,
        "Admin accounts cannot be self-deleted. Please contact another admin."
      );
    }

    const now = new Date();
    let pending: AccountDeletionCommand | undefined;
    if (hasAccountDeletion(user)) {
      const parsed = deletionCommandSchema.safeParse(user.accountDeletion);
      if (!parsed.success) return errorResponse(409, deletionInProgress);
      pending = parsed.data;
      if (pending.leaseExpiresAt && pending.leaseExpiresAt > now) {
        return errorResponse(409, deletionInProgress);
      }
    }

    const workerId = randomUUID();
    const workerGeneration = (pending?.workerGeneration ?? 0) + 1;
    const command: AccountDeletionCommand = {
      state: pending?.state ?? "reserved",
      reservationId: pending?.reservationId ?? randomUUID(),
      requestedAt: pending?.requestedAt ?? now,
      requestedBySessionIat: pending?.requestedBySessionIat ?? iat,
      updatedAt: now,
      workerId,
      workerGeneration,
      leaseExpiresAt: new Date(now.getTime() + DELETION_LEASE_MS),
    };
    const claimed = await users.findOneAndUpdate(
      {
        _id: objectId,
        authRevokedAt: user.authRevokedAt ?? null,
        ...authMigrationFenceAbsentFilter(),
        isBanned: { $ne: true },
        isAdmin: { $ne: true },
        role: { $ne: "admin" },
        accountDeletion: pending ? { $eq: user.accountDeletion } : { $exists: false },
      },
      { $set: { accountDeletion: command } },
      { returnDocument: "after", writeConcern: { w: "majority" } }
    );
    if (!claimed) return errorResponse(409, accountChanged);
    invalidateCachedUser(userId);

    setUserContext({
      userId,
      username: claimed.username,
      role: claimed.role,
      activeCharacterId: claimed.activeCharacterId?.toString(),
    });
    setAuditRequestContext(workerId, {
      kind: "player",
      userId,
      name: claimed.username,
      role: claimed.role,
      characterId: claimed.activeCharacterId?.toString(),
    });

    const lease = {
      _id: objectId,
      "accountDeletion.reservationId": command.reservationId,
      "accountDeletion.workerId": workerId,
      "accountDeletion.workerGeneration": workerGeneration,
    };
    const heldLease = () => ({
      ...lease,
      "accountDeletion.leaseExpiresAt": { $gt: new Date() },
    });
    let deleted = false;
    try {
      if (
        command.state === "reserved" &&
        !(await centralWriteFirst({ op: "account-delete", ahdUserId: userId }))
      ) {
        return errorResponse(503, CENTRAL_WRITE_UNAVAILABLE_MESSAGE);
      }

      if (command.state !== "complete") {
        const renewLease = async (leaseDb: Db) => {
          const updatedAt = new Date();
          const renewed = await usersCollection(leaseDb).updateOne(heldLease(), {
            $set: {
              "accountDeletion.state": "cascading",
              "accountDeletion.updatedAt": updatedAt,
              "accountDeletion.leaseExpiresAt": new Date(updatedAt.getTime() + DELETION_LEASE_MS),
            },
          });
          if (renewed.matchedCount !== 1) throw conflict(deletionInProgress);
        };
        // Persist central confirmation before starting local cleanup.
        await renewLease(db);
        await cleanUpAccount(db, claimed, command.requestedAt, renewLease);
        await renewLease(db);
        await revokeAppleGrantForDeletion(claimed.appleRefreshToken);

        const completed = await users.updateOne(
          heldLease(),
          {
            $set: { "accountDeletion.state": "complete", "accountDeletion.updatedAt": new Date() },
          },
          { writeConcern: { w: "majority" } }
        );
        if (completed.matchedCount !== 1) throw conflict(deletionInProgress);
      }

      const result = await users.deleteOne(
        { ...heldLease(), "accountDeletion.state": "complete" },
        { writeConcern: { w: "majority" } }
      );
      if (result.deletedCount !== 1) throw conflict(deletionInProgress);
      deleted = true;
      shadowMirrorWrite({ op: "account-delete", ahdUserId: userId });
    } finally {
      if (!deleted) {
        await users
          .updateOne(lease, { $set: { "accountDeletion.leaseExpiresAt": new Date() } })
          .catch(() => undefined);
      }
    }

    await clearAuthCookie("user_delete_account");
    return NextResponse.json({ success: true, message: "Account deleted successfully" });
  } catch (error) {
    return handleRouteError(error);
  }
});

async function cleanUpAccount(
  db: Db,
  user: User,
  now: Date,
  renewLease: (db: Db) => Promise<void>
): Promise<void> {
  const objectId = user._id;
  // An account can hold more than one character; all of them go with it.
  const characters = await charactersCollection(db)
    .find(
      { userId: objectId },
      { projection: { _id: 1, name: 1, countryId: 1, sequentialId: 1, party: 1, highestOffice: 1 } }
    )
    .toArray();
  const character = characters[0];

  // Keep the self-delete audit trail across retries after the character is gone.
  const audit = await adminLogsCollection(db).findOne(
    {
      action: "account_deleted_self",
      username: user.username,
      createdAt: { $gte: now },
    },
    { projection: { _id: 1 } }
  );
  if (!audit) {
    await createAdminLog({
      category: "account",
      action: "account_deleted_self",
      username: user.username,
      characterName: characters.map(({ name }) => name).join(", ") || undefined,
      details: [
        user.registrationIp && `regIp: ${user.registrationIp}`,
        user.lastKnownIp && `lastIp: ${user.lastKnownIp}`,
        user.trackingId && `trackingId: ${user.trackingId}`,
        user.deviceKey && `deviceKey: ${user.deviceKey}`,
        user.fingerprintHistory?.length && `fingerprints: ${user.fingerprintHistory.join(", ")}`,
      ]
        .filter(Boolean)
        .join(" | "),
    });
  }

  for (const character of characters) {
    await withSessionDb(db, async (transactionDb) => {
      await renewLease(transactionDb);
      const blocRowIds = await heldBlocRowIds(transactionDb, { characterId: character._id });
      await electedOfficialsCollection<Document>(transactionDb).updateMany(
        { characterId: character._id },
        { $set: { characterId: null, characterName: null, party: null, updatedAt: now } }
      );
      await releaseVacatedBlocSeats(transactionDb, blocRowIds, now);
      await cleanupCaucusParticipationForCharacters(transactionDb, [character._id], {
        removeMembership: true,
        membershipStatus: "removed",
        now,
      });
    });

    await renewLease(db);
    await cascadeCharacterDeletion(db, character._id);
  }

  await withSessionDb(db, async (transactionDb) => {
    await renewLease(transactionDb);

    for (const character of characters) {
      await stampActionHistoryDeleted(transactionDb, character._id, {
        characterDeletedAt: now,
        characterName: character.name,
        username: user.username,
        countryId: character.countryId,
      });
      await stampSubjectDeleted(transactionDb, character._id, {
        sequentialId: character.sequentialId,
        deletedAt: now,
      });
    }

    const activity = await activityLogCollection<Document>(transactionDb).findOne(
      {
        type: "character_deleted",
        userId: objectId,
        summary: "Character/account deleted (Self-deleted)",
        timestamp: { $gte: now },
      },
      { projection: { _id: 1 } }
    );
    if (!activity) {
      await logCharacterDeleted(transactionDb, {
        reason: "self_delete",
        userId: objectId,
        username: user.username,
        characterId: character?._id,
        characterName: character?.name,
        countryId: character?.countryId,
        details: {
          ...(character
            ? {
                party: character.party ?? null,
                highestOffice: (character as { highestOffice?: string }).highestOffice ?? null,
              }
            : {}),
          registrationIp: user.registrationIp ?? null,
          lastKnownIp: user.lastKnownIp ?? null,
          trackingId: user.trackingId ?? null,
          deviceKey: user.deviceKey ?? null,
          fingerprintCount: user.fingerprintHistory?.length ?? 0,
        },
      });
    }
    if (characters.length > 0)
      await charactersCollection(transactionDb).deleteMany({
        _id: { $in: characters.map(({ _id }) => _id) },
      });

    await retiredCharactersCollection<Document>(transactionDb).deleteMany({ userId: objectId });
    await characterAchievementsCollection<Document>(transactionDb).deleteMany({ userId: objectId });
    await identityObservationsCollection<Document>(transactionDb).deleteMany({ userId: objectId });
    await providerLinkHistoryCollection<Document>(transactionDb).deleteMany({ userId: objectId });
  });
}

async function revokeAppleGrantForDeletion(sealed: string | undefined): Promise<void> {
  const refreshToken = openAppleRefreshToken(sealed);
  const config = getAppleSignInConfig();
  if (!refreshToken || !config) return;
  try {
    if (!(await revokeAppleRefreshToken(config, refreshToken))) {
      logger.error("auth/delete-account", "Apple token revocation was rejected");
    }
  } catch {
    logger.error("auth/delete-account", "Apple token revocation is unavailable");
  }
}

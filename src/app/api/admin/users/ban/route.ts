import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { createAdminLog } from "@/lib/adminLog";
import { parseJsonBody } from "@/lib/api/validate";
import { adminBanUserSchema } from "@/lib/api/schemas/admin";
import { withdrawAllCandidatesForUser } from "@/lib/elections/withdrawBannedCandidates";
import { cleanupPartyElectionsForBannedUser } from "@/lib/elections/cleanupPartyElectionsForBannedUser";
import { vacatePartyLeadershipForBannedUser } from "@/lib/elections/vacatePartyLeadershipForBannedUser";
import { stripPartyMembershipForBannedUser } from "@/lib/account/stripPartyMembershipForBannedUser";
import { loadUserCharacterAndCeoCorpIds } from "@/lib/account/loadUserCharacterAndCeoCorpIds";
import { syncSuspiciousFlagsForBanState } from "@/lib/account/syncSuspiciousFlagsForBanState";
import type { BannedDeviceKind } from "@/lib/db/types/bannedDevice";
import { invalidateCachedUser } from "@/lib/auth/userDocCache";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Document } from "mongodb";
import { userApiKeysCollection } from "@/lib/db/repositories/userApiKeys";
import { bannedDevicesCollection } from "@/lib/db/repositories/bannedDevices";
import { banProviderSubjects, unbanProviderSubjects } from "@/lib/auth/providerLinkHistory";

// POST /api/admin/users/ban — Ban or unban a user by userId.
// Auth: requireAdmin
// Errors: 400, 403, 404
export async function POST(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;
    const { admin } = auth;

    const parsed = await parseJsonBody(request, adminBanUserSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { userId, ban, reason } = parsed.data;
    const db = await getDb();
    const objectId = new ObjectId(userId);

    // Prevent banning yourself
    if (admin.userId === userId) {
      return errorResponse(400, "You cannot ban yourself");
    }

    const usersCollectionHandle = usersCollection<Document>(db);

    // Check if user exists
    const user = await usersCollectionHandle.findOne({ _id: objectId });
    if (!user) {
      return errorResponse(404, "User not found");
    }

    // Prevent banning other admins
    if (user.isAdmin) {
      return errorResponse(400, "Cannot ban admin users");
    }

    // Get character name for logging
    const character = await charactersCollection(db).findOne({ userId: objectId });

    // Update the ban status
    if (ban) {
      const { ceoCorpIds } = await loadUserCharacterAndCeoCorpIds(db, objectId);
      await usersCollectionHandle.updateOne(
        { _id: objectId },
        {
          $set: {
            isBanned: true,
            banReason: reason || "Violation of rules",
            bannedAt: new Date(),
            bannedShareReleaseCorporationIds: ceoCorpIds,
            updatedAt: new Date(),
          },
          $max: { authRevokedAt: new Date() },
          $unset: {
            bannedShareReleaseProcessedAt: "",
          },
        }
      );

      // Remember the account's device signals so deleting the account does
      // not free the device to register again.
      const banReason = reason || "Violation of rules";
      const deviceRows: { kind: BannedDeviceKind; value: string }[] = [];
      if (typeof user.deviceKey === "string" && user.deviceKey) {
        deviceRows.push({ kind: "deviceKey", value: user.deviceKey });
      }
      if (typeof user.trackingId === "string" && user.trackingId) {
        deviceRows.push({ kind: "trackingId", value: user.trackingId });
      }
      if (deviceRows.length > 0) {
        const bannedAt = new Date();
        await bannedDevicesCollection<Document>(db).bulkWrite(
          deviceRows.map(({ kind, value }) => ({
            updateOne: {
              filter: { kind, value },
              update: {
                $setOnInsert: {
                  kind,
                  value,
                  reason: banReason,
                  bannedAt,
                  bannedBy: admin.username,
                },
              },
              upsert: true,
            },
          }))
        );
      }

      // Remember the linked login accounts too, so a banned player cannot
      // sign in with the same Apple, Discord or Google account on a new account.
      await banProviderSubjects(
        db,
        user as { appleId?: unknown; discordId?: unknown; googleId?: unknown },
        {
          reason: banReason,
          bannedAt: new Date(),
          bannedBy: admin.username,
        }
      );

      // Revoke the user's API keys. authRevokedAt kills session JWTs but the
      // key path is a separate credential channel — without this a banned
      // player could keep calling /api/v1/* (transfers, forex) on a live key.
      await userApiKeysCollection<Document>(db).updateMany(
        { userId: objectId, revokedAt: null },
        { $set: { revokedAt: new Date(), updatedAt: new Date() } }
      );

      // Withdraw banned user from all active elections
      await withdrawAllCandidatesForUser(db, objectId);
      // Withdraw their party-leadership/committee candidacies and purge their
      // votes so banned accounts can no longer influence those tallies.
      await cleanupPartyElectionsForBannedUser(db, objectId);
      // Vacate any seated chair / vice chair / treasurer / committee positions
      // they currently hold so leadership-gated authorization stops resolving
      // through a banned account.
      await vacatePartyLeadershipForBannedUser(db, objectId);
      await stripPartyMembershipForBannedUser(db, objectId);
    } else {
      await unbanProviderSubjects(
        db,
        user as { appleId?: unknown; discordId?: unknown; googleId?: unknown }
      );
      await usersCollectionHandle.updateOne(
        { _id: objectId },
        {
          $set: {
            isBanned: false,
            updatedAt: new Date(),
          },
          $unset: {
            banReason: "",
            bannedAt: "",
            bannedShareReleaseProcessedAt: "",
            bannedShareReleaseCorporationIds: "",
          },
        }
      );
    }

    // Drop the cached user doc so ban / token-revocation takes effect on the
    // next request instead of waiting out the userDocCache TTL.
    invalidateCachedUser(userId);

    // Resolve suspicious flags on ban; restore ban-resolved flags on unban.
    await syncSuspiciousFlagsForBanState(db, objectId, ban);

    // Log the ban/unban action
    await createAdminLog({
      category: "account",
      action: ban ? "account_banned" : "account_unbanned",
      username: user.username,
      characterName: character?.name,
      adminUsername: admin.username,
      details: ban ? reason || "Violation of rules" : undefined,
    });

    return NextResponse.json({
      success: true,
      message: ban
        ? `User ${user.username} has been banned`
        : `User ${user.username} has been unbanned`,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

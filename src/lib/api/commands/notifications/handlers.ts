import { inboxVoteFlags } from "@/lib/notifications/inboxVotes";
import { expireStaleNotifications } from "@/lib/notifications/staleExpiry";
import {
  isNotificationSummaryStale,
  isUserActiveInLast24h,
  refreshNotificationSummaryIfStale,
} from "@/lib/notifications/summaryService";
import type { User } from "@/lib/db/types/user";
import { ACTION_TYPES } from "@/lib/inbox/priority";
import { notificationTypeFilter } from "@/lib/notifications/visibility";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { withNoStore } from "@/lib/api/withNoStore";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseObjectId } from "@/lib/utils/objectId";
import { escapeRegex } from "@/lib/utils/escapeRegex";
import { parseJsonBody } from "@/lib/api/validate";
import { notificationsPatchSchema } from "@/lib/api/schemas/notifications";
import type { Notification } from "@/lib/db/types/notifications";

import {
  getNotificationBundleUserIds,
  resolveAccountFilter,
  resolveCharacterProfileFilter,
} from "@/lib/notifications/notificationBundle";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import {
  characterScopeClause,
  resolveActiveCharacterScope,
} from "@/lib/notifications/characterScope";
import { notificationsCollection } from "@/lib/db/repositories/notifications";
import { withOwnedCorporations } from "@/lib/notifications/activeScope";

const notificationsDeleteSchema = z.object({
  id: z.string().optional(),
  ids: z.array(z.string()).optional(),
  deleteAll: z.boolean().optional(),
});

function parsePageInteger(value: string | null, defaultValue: number): number {
  if (value === null) return defaultValue;
  if (value.length === 0 || ![...value].every((digit) => digit >= "0" && digit <= "9")) {
    return NaN;
  }
  return Number(value);
}

async function loadBundleContext(db: Db, userId: ObjectId) {
  const user = await usersCollection(db).findOne(
    { _id: userId },
    {
      projection: {
        _id: 1,
        notificationBundleUserIds: 1,
        notificationPreferences: 1,
        activeCharacterId: 1,
      },
    }
  );
  if (!user) return null;
  const bundleUserIds = getNotificationBundleUserIds(user);
  const labelDocs = await usersCollection(db)
    .find({ _id: { $in: bundleUserIds } })
    .project<{ _id: ObjectId; username: string; displayName: string }>({
      username: 1,
      displayName: 1,
    })
    .toArray();
  const labelById = new Map(labelDocs.map((d) => [d._id.toString(), d]));
  const notificationAccounts = bundleUserIds.map((id) => {
    const row = labelById.get(id.toString());
    return {
      id: id.toString(),
      username: row?.username ?? "?",
      displayName: row?.displayName ?? row?.username ?? "?",
    };
  });
  return {
    bundleUserIds,
    notificationAccounts,
    preferences: user.notificationPreferences,
    activeCharacterId: user.activeCharacterId ?? null,
  };
}

// GET /api/notifications — Paginated notifications; supports bundled accounts via `account` query param
// Auth: requireBasicAuth
// Errors: 400, 401
export const GET = withNoStore(async (request: Request) => {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(request.url);
    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);

    if (searchParams.get("summary") === "1") {
      const user = await usersCollection<Pick<User, "_id" | "lastLogin" | "notificationSummary">>(
        db
      ).findOne({ _id: userId }, { projection: { _id: 1, lastLogin: 1, notificationSummary: 1 } });
      if (!user) return errorResponse(404, "User not found");
      const now = new Date();
      let summary = user.notificationSummary ?? null;
      if (isUserActiveInLast24h(user.lastLogin, now) && isNotificationSummaryStale(summary, now)) {
        summary = await refreshNotificationSummaryIfStale(db, userId, { now, reason: "view" });
      }
      return NextResponse.json({ summary });
    }

    const offset = parsePageInteger(searchParams.get("offset"), 0);
    const requestedLimit = parsePageInteger(searchParams.get("limit"), 50);
    if (!Number.isSafeInteger(offset)) return errorResponse(400, "Invalid offset");
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
      return errorResponse(400, "Invalid limit");
    }
    const limit = Math.min(requestedLimit, 100);
    const type = searchParams.get("type");
    const search = searchParams.get("search");
    const accountParam = searchParams.get("account");
    const profileParam = searchParams.get("profile");

    const ctx = await loadBundleContext(db, userId);
    if (!ctx) {
      return errorResponse(404, "User not found");
    }

    const { bundleUserIds, notificationAccounts } = ctx;
    const accountResolution = resolveAccountFilter(accountParam, bundleUserIds);
    if (!accountResolution.ok) {
      return errorResponse(400, "Invalid account filter");
    }
    const queryUserIds = accountResolution.userIds;

    const profileScopeCharacters = await charactersCollection(db)
      .find(
        { userId: { $in: queryUserIds } },
        {
          projection: {
            _id: 1,
            name: 1,
            userId: 1,
            avatarUrl: 1,
            createdAt: 1,
            countryId: 1,
            party: 1,
          },
        }
      )
      .toArray();
    const allowedCharacterIds = new Set(profileScopeCharacters.map((c) => c._id.toString()));
    const profileResolution = resolveCharacterProfileFilter(profileParam, allowedCharacterIds);
    if (!profileResolution.ok) {
      return errorResponse(400, "Invalid profile filter");
    }

    const visibility = notificationTypeFilter(ctx.preferences, new Date());
    const query: Record<string, unknown> = { userId: { $in: queryUserIds }, ...visibility };
    // Default view is the active character's own inbox; an explicit profile
    // filter (a character id, or "all") overrides it.
    const own = profileScopeCharacters.filter((c) => c.userId.equals(userId));
    const scope =
      profileParam === null ? resolveActiveCharacterScope(own, ctx.activeCharacterId) : null;
    const scopeClause =
      profileParam === null
        ? characterScopeClause(userId, await withOwnedCorporations(db, scope))
        : null;
    if (scopeClause) query.$and = [scopeClause];
    if (profileResolution.characterId) {
      query["metadata.recipientCharacterId"] = profileResolution.characterId;
    }
    if (type && type !== "all") {
      query.type = { ...visibility.type, $eq: type };
    }
    if (search) {
      const escaped = escapeRegex(search);
      query.$or = [
        { title: { $regex: escaped, $options: "i" } },
        { message: { $regex: escaped, $options: "i" } },
      ];
    }

    const include = (searchParams.get("include") ?? "").split(",");
    if (!include.includes("archived")) query.archivedAt = { $exists: false };
    if (!include.includes("snoozed")) {
      query.$and = [
        ...(Array.isArray(query.$and) ? (query.$and as unknown[]) : []),
        { $or: [{ snoozedUntil: { $exists: false } }, { snoozedUntil: { $lte: new Date() } }] },
      ];
    }

    interface FacetResult {
      notifications: Notification[];
      total: { count: number }[];
      unread: { count: number }[];
    }

    const [unreadByUserAgg, unreadByCharacterAgg, listResult] = await Promise.all([
      notificationsCollection(db)
        .aggregate<{ _id: ObjectId; count: number }>([
          {
            $match: {
              userId: { $in: bundleUserIds },
              ...visibility,
              read: false,
              ...(scopeClause ? { $and: [scopeClause] } : {}),
            },
          },
          { $group: { _id: "$userId", count: { $sum: 1 } } },
        ])
        .toArray(),
      notificationsCollection(db)
        .aggregate<{ _id: string; count: number }>([
          {
            $match: {
              userId: { $in: queryUserIds },
              ...visibility,
              read: false,
              "metadata.recipientCharacterId": { $exists: true, $type: "string", $ne: "" },
            },
          },
          { $group: { _id: "$metadata.recipientCharacterId", count: { $sum: 1 } } },
        ])
        .toArray(),
      notificationsCollection(db)
        .aggregate<FacetResult>([
          { $match: query },
          {
            $facet: {
              notifications: [
                { $sort: { createdAt: -1, _id: -1 } },
                { $skip: offset },
                { $limit: limit },
              ],
              total: [{ $count: "count" }],
              // The scoped unread badge is the same match with `read: false`;
              // folding it into this facet removes a second pass over the
              // user's whole notification history on every inbox view.
              unread: [{ $match: { read: false } }, { $count: "count" }],
            },
          },
        ])
        .toArray(),
    ]);

    const result = listResult[0];
    const notifications = result?.notifications ?? [];
    const now = new Date();
    const active = scope ? own.find((c) => c._id.toString() === scope.characterId) : own[0];
    const votes =
      active && profileParam === null && include.includes("pendingVotes")
        ? await inboxVoteFlags(db, notifications, userId, active, now)
        : null;
    const staleIds = await expireStaleNotifications(db, notifications, votes, now);
    const total = result?.total[0]?.count ?? 0;
    const rawUnread = result?.unread?.[0]?.count ?? 0;
    const unreadForScope = Math.max(0, rawUnread - staleIds.size);

    const unreadByUserId: Record<string, number> = {};
    for (const row of unreadByUserAgg) {
      unreadByUserId[row._id.toString()] = row.count;
    }

    const unreadByCharacterId: Record<string, number> = {};
    for (const row of unreadByCharacterAgg) {
      if (row._id) unreadByCharacterId[row._id] = row.count;
    }

    const nameByCharacterId = new Map(
      profileScopeCharacters.map((c) => [
        c._id.toString(),
        { name: c.name, avatarUrl: c.avatarUrl },
      ])
    );

    const notificationProfiles = profileScopeCharacters.map((c) => ({
      id: c._id.toString(),
      name: c.name,
      userId: c.userId.toString(),
    }));

    return NextResponse.json({
      notifications: notifications.map((n) => {
        const rid =
          typeof n.metadata?.recipientCharacterId === "string"
            ? n.metadata.recipientCharacterId
            : undefined;
        const meta = rid ? nameByCharacterId.get(rid) : undefined;
        const expired = staleIds.has(n._id.toString());
        return {
          ...n,
          ...(expired ? { read: true } : {}),
          ...(votes?.has(n._id.toString()) ? { pendingVote: votes.get(n._id.toString()) } : {}),
          _id: n._id.toString(),
          userId: n.userId.toString(),
          ...(meta ? { profileLabel: meta.name, avatarUrl: meta.avatarUrl } : {}),
        };
      }),
      unreadCount: unreadForScope,
      unreadByUserId,
      unreadByCharacterId,
      total,
      hasMore: offset + notifications.length < total,
      notificationAccounts,
      hasBundledAccounts: bundleUserIds.length > 1,
      hasMultipleProfiles: notificationProfiles.length > 1,
      notificationProfiles,
    });
  } catch (err) {
    return handleRouteError(err);
  }
});

// PATCH /api/notifications — Mark read (one, a list via `ids`, or all); supports bundled accounts via forUserId
// Auth: requireBasicAuth
// Errors: 400, 401, 429
export async function PATCH(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/notifications:${auth.user.userId}`, 30, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, notificationsPatchSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { id, ids, forUserId, forCharacterId } = parsed.data;
    if (ids && (id || (parsed.data.action && parsed.data.action !== "read"))) {
      return errorResponse(400, "Bulk update supports only the read action");
    }
    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);

    const user = await usersCollection(db).findOne(
      { _id: userId },
      { projection: { _id: 1, notificationBundleUserIds: 1, notificationPreferences: 1 } }
    );
    if (!user) {
      return errorResponse(404, "User not found");
    }
    const bundleUserIds = getNotificationBundleUserIds(user);
    const bundleSet = new Set(bundleUserIds.map((x) => x.toString()));

    if (parsed.data.action === "clearUpdates" && !id && !ids) {
      let scopeIds = bundleUserIds;
      if (forUserId) {
        const scopeOid = parseObjectId(forUserId);
        if (!scopeOid || !bundleSet.has(scopeOid.toString())) {
          return errorResponse(400, "Invalid account scope");
        }
        scopeIds = [scopeOid];
      }
      const filter: Record<string, unknown> = {
        userId: { $in: scopeIds },
        archivedAt: { $exists: false },
        type: { $nin: [...ACTION_TYPES] },
      };
      if (forCharacterId) {
        const charOid = parseObjectId(forCharacterId);
        if (!charOid) {
          return errorResponse(400, "Invalid character id");
        }
        const owningChar = await charactersCollection(db).findOne(
          { _id: charOid, userId: { $in: scopeIds } },
          { projection: { _id: 1 } }
        );
        if (!owningChar) {
          return errorResponse(400, "Character not in scope");
        }
        filter["metadata.recipientCharacterId"] = forCharacterId;
      }
      await notificationsCollection(db).updateMany(filter, {
        $set: { archivedAt: new Date(), read: true },
      });
    } else if (ids) {
      const objectIds = ids
        .map((i) => parseObjectId(i))
        .filter((oid): oid is ObjectId => oid !== null);
      await notificationsCollection(db).updateMany(
        { _id: { $in: objectIds }, userId: { $in: bundleUserIds } },
        { $set: { read: true } }
      );
    } else if (id) {
      const notificationOid = parseObjectId(id);
      if (!notificationOid) {
        return errorResponse(400, "Invalid notification ID");
      }
      const action = parsed.data.action ?? "read";
      const filter = { _id: notificationOid, userId: { $in: bundleUserIds } };
      const col = notificationsCollection(db);
      if (action === "read") {
        await col.updateOne(filter, { $set: { read: true } });
      } else if (action === "archive") {
        await col.updateOne(filter, { $set: { archivedAt: new Date(), read: true } });
      } else if (action === "unarchive") {
        await col.updateOne(filter, { $unset: { archivedAt: "" } });
      } else if (action === "snooze") {
        const mins = parsed.data.snoozeMinutes ?? 12 * 60;
        await col.updateOne(filter, {
          $set: { snoozedUntil: new Date(Date.now() + mins * 60000) },
        });
      } else if (action === "unsnooze") {
        await col.updateOne(filter, { $unset: { snoozedUntil: "" } });
      }
    } else {
      let scopeIds = bundleUserIds;
      if (forUserId) {
        const scopeOid = parseObjectId(forUserId);
        if (!scopeOid || !bundleSet.has(scopeOid.toString())) {
          return errorResponse(400, "Invalid account scope");
        }
        scopeIds = [scopeOid];
      }
      const filter: Record<string, unknown> = { userId: { $in: scopeIds }, read: false };
      if (forCharacterId) {
        const charOid = parseObjectId(forCharacterId);
        if (!charOid) {
          return errorResponse(400, "Invalid character id");
        }
        const owningChar = await charactersCollection(db).findOne(
          { _id: charOid, userId: { $in: scopeIds } },
          { projection: { _id: 1 } }
        );
        if (!owningChar) {
          return errorResponse(400, "Character not in scope");
        }
        filter["metadata.recipientCharacterId"] = forCharacterId;
      }
      await notificationsCollection(db).updateMany(filter, { $set: { read: true } });
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    return handleRouteError(err);
  }
}

// DELETE /api/notifications — Deletes notifications owned by any bundled account
// Auth: requireBasicAuth
// Errors: 400, 401, 429
export async function DELETE(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/notifications:${auth.user.userId}`, 30, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, notificationsDeleteSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { id, ids, deleteAll } = parsed.data;

    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);

    const user = await usersCollection(db).findOne(
      { _id: userId },
      { projection: { _id: 1, notificationBundleUserIds: 1, notificationPreferences: 1 } }
    );
    if (!user) {
      return errorResponse(404, "User not found");
    }
    const bundleUserIds = getNotificationBundleUserIds(user);

    if (deleteAll) {
      await notificationsCollection(db).deleteMany({ userId: { $in: bundleUserIds }, read: true });
    } else if (ids && ids.length > 0) {
      const objectIds = ids
        .map((i) => parseObjectId(i))
        .filter((oid): oid is ObjectId => oid !== null);
      await notificationsCollection(db).deleteMany({
        _id: { $in: objectIds },
        userId: { $in: bundleUserIds },
      });
    } else if (id) {
      const notificationOid = parseObjectId(id);
      if (!notificationOid) {
        return errorResponse(400, "Invalid notification ID");
      }
      await notificationsCollection(db).deleteOne({
        _id: notificationOid,
        userId: { $in: bundleUserIds },
      });
    } else {
      return errorResponse(400, "No id, ids, or deleteAll specified");
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    return handleRouteError(err);
  }
}

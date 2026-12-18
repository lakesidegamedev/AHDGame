import { ObjectId, type Db } from "mongodb";
import { callOllamaChat, parseJsonObjectFromText } from "@/lib/ai/ollamaClient";
import { notificationsCollection } from "@/lib/db/repositories/notifications";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Notification } from "@/lib/db/types/notifications";
import type { User, UserNotificationSummary } from "@/lib/db/types/user";
import { categoryOf } from "@/lib/inbox/categories";
import { notificationLabel } from "@/lib/inbox/presentation";
import { isActionRequiredType } from "@/lib/inbox/priority";
import { getNotificationBundleUserIds } from "./notificationBundle";
import { notificationTypeFilter } from "./visibility";

export const SUMMARY_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const ACTIVE_LOGIN_WINDOW_MS = 24 * 60 * 60 * 1000;
const SUMMARY_LOCK_MS = 60 * 1000;
const LOOKBACK_MS = 48 * 60 * 60 * 1000;
const MAX_SOURCE_NOTIFICATIONS = 40;
const MAX_GROUPED_LINES = 20;
const MIN_ITEMS_FOR_LLM = 3;
const CRON_BATCH_LIMIT = 40;
const CRON_CONCURRENCY = 3;

interface GroupedSummaryItem {
  category: string;
  label: string;
  title: string;
  snippet: string;
  count: number;
  needsAction: boolean;
}

function sanitizeSummaryText(text: string, maxLen: number): string {
  const clean = text
    .split("\u2014")
    .join(", ")
    .split("\u2013")
    .join("-")
    .split("\n")
    .join(" ")
    .trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}...`;
}

function isRecentTimestamp(value: Date | string | null | undefined, now: Date): boolean {
  if (!value) return false;
  const ts = value instanceof Date ? value.getTime() : Date.parse(String(value));
  if (!Number.isFinite(ts)) return false;
  return now.getTime() - ts <= ACTIVE_LOGIN_WINDOW_MS;
}

export function isUserActiveInLast24h(
  lastLogin: Date | string | null | undefined,
  now = new Date(),
  lastActivity?: Date | string | null | undefined
): boolean {
  return isRecentTimestamp(lastLogin, now) || isRecentTimestamp(lastActivity, now);
}

export function isNotificationSummaryStale(
  summary: Pick<UserNotificationSummary, "nextRefreshAt"> | null | undefined,
  now = new Date()
): boolean {
  if (!summary?.nextRefreshAt) return true;
  const nextAt =
    summary.nextRefreshAt instanceof Date
      ? summary.nextRefreshAt.getTime()
      : Date.parse(String(summary.nextRefreshAt));
  if (!Number.isFinite(nextAt)) return true;
  return nextAt <= now.getTime();
}

function groupNotificationsForSummary(rows: Notification[]): {
  grouped: GroupedSummaryItem[];
  actionCount: number;
  unreadCount: number;
  fingerprint: string;
} {
  const map = new Map<string, GroupedSummaryItem>();
  let actionCount = 0;

  for (const row of rows) {
    const needsAction = isActionRequiredType(row.type);
    if (needsAction) actionCount += 1;
    const category = categoryOf(row.type);
    const label = notificationLabel(row.type);
    const title = sanitizeSummaryText(row.title, 110);
    const snippet = sanitizeSummaryText(row.message, 120);
    const key = `${category}|${row.type}|${title}`;
    const prior = map.get(key);
    const coalescedCount =
      typeof row.metadata?.coalescedCount === "number" && row.metadata.coalescedCount > 1
        ? row.metadata.coalescedCount
        : 1;
    if (prior) {
      prior.count += coalescedCount;
      if (needsAction) prior.needsAction = true;
    } else {
      map.set(key, {
        category,
        label,
        title,
        snippet,
        count: coalescedCount,
        needsAction,
      });
    }
  }

  const grouped = [...map.values()]
    .sort((a, b) => Number(b.needsAction) - Number(a.needsAction) || b.count - a.count)
    .slice(0, MAX_GROUPED_LINES);
  const newestId = rows[0]?._id?.toString() ?? "none";
  const unreadCount = rows.length;
  const fingerprint = `${unreadCount}:${actionCount}:${newestId}:${grouped
    .map((g) => `${g.title}(${g.count})`)
    .join("|")
    .slice(0, 120)}`;

  return { grouped, actionCount, unreadCount, fingerprint };
}

export function buildDeterministicNotificationSummary(
  rows: Notification[],
  now: Date
): UserNotificationSummary {
  const { grouped, actionCount, unreadCount, fingerprint } = groupNotificationsForSummary(rows);
  const nextRefreshAt = new Date(now.getTime() + SUMMARY_REFRESH_INTERVAL_MS);

  if (unreadCount === 0) {
    return {
      headline: "All caught up. No unread notifications right now.",
      bullets: [],
      actionCount: 0,
      unreadCount: 0,
      sourceFingerprint: fingerprint,
      model: "local",
      generatedAt: now,
      nextRefreshAt,
    };
  }

  const headline =
    actionCount > 0
      ? `${actionCount} item${actionCount === 1 ? "" : "s"} need your decision, plus ${Math.max(0, unreadCount - actionCount)} update${unreadCount - actionCount === 1 ? "" : "s"}.`
      : `${unreadCount} unread update${unreadCount === 1 ? "" : "s"} waiting in your inbox.`;

  const bullets = grouped.slice(0, 4).map((item) => {
    const prefix = item.needsAction ? "[Action] " : "";
    const countSuffix = item.count > 1 ? ` (x${item.count})` : "";
    return `${prefix}${item.title}${countSuffix}`;
  });

  return {
    headline,
    bullets,
    actionCount,
    unreadCount,
    sourceFingerprint: fingerprint,
    model: "local",
    generatedAt: now,
    nextRefreshAt,
  };
}

async function generateWithOllama(
  rows: Notification[],
  now: Date
): Promise<UserNotificationSummary> {
  const fallback = buildDeterministicNotificationSummary(rows, now);
  if (rows.length < MIN_ITEMS_FOR_LLM) {
    return fallback;
  }

  const { grouped, actionCount, unreadCount, fingerprint } = groupNotificationsForSummary(rows);
  const lines = grouped.map((item) => {
    const tag = item.needsAction ? "ACTION" : item.category.toUpperCase();
    const count = item.count > 1 ? ` (x${item.count})` : "";
    return `- [${tag}] ${item.title}${count}: ${item.snippet}`;
  });

  const completion = await callOllamaChat({
    maxTokens: 220,
    temperature: 0.2,
    messages: [
      {
        role: "system",
        content:
          "You summarize political strategy game notifications for a busy player. " +
          'Reply ONLY with valid JSON: {"headline":"...","bullets":["...","..."]}. ' +
          "Rules: plain English, 1 short headline under 100 chars, 2 to 4 concise bullets under 130 chars each, " +
          "put votes/decisions/deadlines first, group repeated events, avoid jargon, never use em dashes or en dashes.",
      },
      {
        role: "user",
        content: `Unread count: ${unreadCount} (${actionCount} need action)\nAlerts:\n${lines.join("\n")}`,
      },
    ],
  });

  if (!completion) return fallback;
  const parsed = parseJsonObjectFromText(completion.content);
  if (!parsed || typeof parsed.headline !== "string" || !Array.isArray(parsed.bullets)) {
    return fallback;
  }

  const headline = sanitizeSummaryText(parsed.headline, 120);
  const bullets = parsed.bullets
    .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    .slice(0, 4)
    .map((entry) => sanitizeSummaryText(entry, 160));

  if (!headline || bullets.length === 0) return fallback;

  return {
    headline,
    bullets,
    actionCount,
    unreadCount,
    sourceFingerprint: fingerprint,
    model: completion.model,
    generatedAt: now,
    nextRefreshAt: new Date(now.getTime() + SUMMARY_REFRESH_INTERVAL_MS),
  };
}

/**
 * Refreshes a player's notification summary when stale (past 6 hours or missing),
 * gated to accounts active in the last 24 hours. Skips LLM calls when unread
 * alerts are unchanged or trivial (0-2 items), resetting the 6h timer in all cases.
 */
export async function refreshNotificationSummaryIfStale(
  db: Db,
  userId: ObjectId,
  options: { now?: Date; reason?: "login" | "cron" | "view"; force?: boolean } = {}
): Promise<UserNotificationSummary | null> {
  const now = options.now ?? new Date();
  const users = usersCollection<User>(db);
  const user = await users.findOne(
    { _id: userId },
    {
      projection: {
        _id: 1,
        isBanned: 1,
        lastLogin: 1,
        lastActivity: 1,
        notificationBundleUserIds: 1,
        notificationPreferences: 1,
        notificationSummary: 1,
        notificationSummaryLockUntil: 1,
      },
    }
  );
  if (!user || user.isBanned) return null;

  const isLoginOrView = options.reason === "login" || options.reason === "view";
  if (!isLoginOrView && !isUserActiveInLast24h(user.lastLogin, now, user.lastActivity)) {
    return user.notificationSummary ?? null;
  }
  if (!options.force && !isNotificationSummaryStale(user.notificationSummary, now)) {
    return user.notificationSummary ?? null;
  }

  const lockUntil = new Date(now.getTime() + SUMMARY_LOCK_MS);
  const claimed = await users.findOneAndUpdate(
    {
      _id: userId,
      ...(options.force
        ? {}
        : {
            $or: [
              { notificationSummary: { $exists: false } },
              { "notificationSummary.nextRefreshAt": { $lte: now } },
            ],
          }),
      $and: [
        {
          $or: [
            { notificationSummaryLockUntil: { $exists: false } },
            { notificationSummaryLockUntil: { $lte: now } },
          ],
        },
      ],
    },
    { $set: { notificationSummaryLockUntil: lockUntil } },
    { returnDocument: "after", projection: { notificationSummary: 1 } }
  );
  if (!claimed) {
    return user.notificationSummary ?? null;
  }

  try {
    const bundleUserIds = getNotificationBundleUserIds(user);
    const visibility = notificationTypeFilter(user.notificationPreferences, now);
    const lookback = new Date(now.getTime() - LOOKBACK_MS);

    const unreadRows = await notificationsCollection(db)
      .find(
        {
          userId: { $in: bundleUserIds },
          ...visibility,
          read: false,
          archivedAt: { $exists: false },
          createdAt: { $gte: lookback },
          $or: [{ snoozedUntil: { $exists: false } }, { snoozedUntil: { $lte: now } }],
        },
        {
          projection: {
            _id: 1,
            userId: 1,
            type: 1,
            title: 1,
            message: 1,
            metadata: 1,
            createdAt: 1,
          },
          sort: { createdAt: -1, _id: -1 },
          limit: MAX_SOURCE_NOTIFICATIONS,
        }
      )
      .toArray();

    const { fingerprint, actionCount, unreadCount } = groupNotificationsForSummary(unreadRows);
    const existing = user.notificationSummary;
    const nextRefreshAt = new Date(now.getTime() + SUMMARY_REFRESH_INTERVAL_MS);

    let nextSummary: UserNotificationSummary;
    if (
      !options.force &&
      existing &&
      existing.sourceFingerprint === fingerprint &&
      existing.headline.trim().length > 0
    ) {
      nextSummary = {
        ...existing,
        actionCount,
        unreadCount,
        generatedAt: now,
        nextRefreshAt,
      };
    } else {
      nextSummary = await generateWithOllama(unreadRows, now);
    }

    await users.updateOne(
      { _id: userId },
      {
        $set: { notificationSummary: nextSummary },
        $unset: { notificationSummaryLockUntil: "" },
      }
    );
    return nextSummary;
  } catch (error) {
    await users
      .updateOne({ _id: userId }, { $unset: { notificationSummaryLockUntil: "" } })
      .catch(() => {});
    throw error;
  }
}

/**
 * Refreshes stale notification summaries in bounded batches for players who
 * logged in within the last 24 hours.
 */
export async function refreshActiveUsersNotificationSummaries(
  db: Db,
  now = new Date()
): Promise<{ checked: number; refreshed: number; failed: number }> {
  const cutoff = new Date(now.getTime() - ACTIVE_LOGIN_WINDOW_MS);
  const candidates = await usersCollection<Pick<User, "_id">>(db)
    .find(
      {
        isBanned: { $ne: true },
        $and: [
          {
            $or: [{ lastLogin: { $gte: cutoff } }, { lastActivity: { $gte: cutoff } }],
          },
          {
            $or: [
              { notificationSummary: { $exists: false } },
              { "notificationSummary.nextRefreshAt": { $lte: now } },
            ],
          },
        ],
      },
      {
        projection: { _id: 1 },
        sort: { lastActivity: -1, lastLogin: -1 },
        limit: CRON_BATCH_LIMIT,
      }
    )
    .toArray();

  let refreshed = 0;
  let failed = 0;

  for (let i = 0; i < candidates.length; i += CRON_CONCURRENCY) {
    const chunk = candidates.slice(i, i + CRON_CONCURRENCY);
    const settled = await Promise.allSettled(
      chunk.map((user) => refreshNotificationSummaryIfStale(db, user._id, { now, reason: "cron" }))
    );
    for (const outcome of settled) {
      if (outcome.status === "fulfilled" && outcome.value) refreshed += 1;
      else if (outcome.status === "rejected") failed += 1;
    }
  }

  return { checked: candidates.length, refreshed, failed };
}

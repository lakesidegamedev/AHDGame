import { type Db, ObjectId } from "mongodb";
import { inboxVoteFlags } from "./inboxVotes";
import { INBOX_NOTIFICATION_LIMIT } from "@/lib/inbox/limits";
import { getNotificationBundleUserIds } from "./notificationBundle";
import { withOwnedCorporations } from "./activeScope";
import { usersCollection } from "@/lib/db/repositories/users";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { notificationsCollection } from "@/lib/db/repositories/notifications";
import { characterScopeClause, resolveActiveCharacterScope } from "./characterScope";
import { currentPageActions } from "./currentPageActions";
import { notificationTypeFilter } from "./visibility";
import { PAGE_ALERT_TYPES, pageAlertDestination, type PageAlert } from "./pageAlerts";

async function loadAlertViewer(db: Db, userId: ObjectId) {
  const [user, characters] = await Promise.all([
    usersCollection(db).findOne(
      { _id: userId },
      {
        projection: {
          activeCharacterId: 1,
          activeCharacterType: 1,
          notificationPreferences: 1,
          notificationBundleUserIds: 1,
        },
      }
    ),
    charactersCollection(db)
      .find({ userId }, { projection: { createdAt: 1, countryId: 1, party: 1 } })
      .sort({ createdAt: 1 })
      .toArray(),
  ]);
  const active = characters.find((c) => user?.activeCharacterId?.equals(c._id)) ?? characters[0];
  if (!user || !active || user.notificationPreferences?.mutePageAlerts) return null;
  return { user, active, characters };
}

type AlertViewer = Awaited<ReturnType<typeof loadAlertViewer>>;

// Match the first Inbox page, including linked accounts in the page boundary.
// Only the active character can contribute a pending vote.
async function countInboxVotes(db: Db, viewer: AlertViewer) {
  if (!viewer || viewer.user.activeCharacterType === "imperial") return 0;
  const { user, active, characters } = viewer;
  const now = new Date();
  const scope = resolveActiveCharacterScope(characters, active._id);
  const clause = characterScopeClause(user._id, await withOwnedCorporations(db, scope));
  const rows = await notificationsCollection(db)
    .find(
      {
        userId: { $in: getNotificationBundleUserIds(user) },
        ...notificationTypeFilter(user.notificationPreferences, now),
        archivedAt: { $exists: false },
        $and: [
          ...(clause ? [clause] : []),
          { $or: [{ snoozedUntil: { $exists: false } }, { snoozedUntil: { $lte: now } }] },
        ],
      },
      { projection: { userId: 1, type: 1, createdAt: 1, metadata: 1 } }
    )
    .sort({ createdAt: -1, _id: -1 })
    .limit(INBOX_NOTIFICATION_LIMIT)
    .toArray();
  const flags = await inboxVoteFlags(db, rows, user._id, active, now);
  return [...flags.values()].filter(Boolean).length;
}

export async function profileVoteCount(db: Db, userId: ObjectId, characterId: ObjectId) {
  const viewer = await loadAlertViewer(db, userId);
  if (!viewer?.active._id.equals(characterId)) return 0;
  return countInboxVotes(db, viewer);
}

export async function loadDockAlerts(db: Db, userId: ObjectId) {
  const viewer = await loadAlertViewer(db, userId);
  const [alerts, pendingVotes] = await Promise.all([
    listPageAlerts(db, userId, viewer),
    countInboxVotes(db, viewer).catch(() => 0),
  ]);
  return { alerts, pendingVotes };
}

export async function loadPageAlerts(db: Db, userId: ObjectId, selected?: readonly ObjectId[]) {
  return listPageAlerts(db, userId, await loadAlertViewer(db, userId), selected);
}

async function listPageAlerts(
  db: Db,
  userId: ObjectId,
  viewer: AlertViewer,
  selected?: readonly ObjectId[]
): Promise<PageAlert[]> {
  if (!viewer) return [];
  const { user, active, characters } = viewer;
  const companies = await corporationsCollection(db)
    .find(
      { ceoId: active._id, ceoType: { $ne: "imperial" }, ceoVacant: { $ne: true } },
      { projection: { sequentialId: 1 } }
    )
    .toArray();
  const scope = resolveActiveCharacterScope(characters, active._id);
  const clause = characterScopeClause(
    userId,
    scope && { ...scope, corporationIds: companies.map((c) => c._id.toString()) }
  );
  const now = new Date();
  const hidden = notificationTypeFilter(user.notificationPreferences, now).type?.$nin;
  const rows = await notificationsCollection(db)
    .find(
      {
        userId,
        ...(selected ? { _id: { $in: [...selected] } } : {}),
        read: false,
        archivedAt: { $exists: false },
        type: { $in: [...PAGE_ALERT_TYPES].filter((type) => !hidden?.includes(type)) },
        $and: [
          ...(clause ? [clause] : []),
          { "metadata.recipientCharacterId": { $in: [null, "", active._id.toString()] } },
          { $or: [{ snoozedUntil: { $exists: false } }, { snoozedUntil: { $lte: now } }] },
          {
            $or: [
              { type: { $ne: "system" } },
              {
                "metadata.type": {
                  $in: [
                    "central_bank_chair_pending",
                    "executive_announcement",
                    "presidential_sponsorship_requested",
                    "cabinet_choice_offered",
                  ],
                },
              },
              { "metadata.stateId": { $exists: true }, "metadata.billId": { $exists: true } },
            ],
          },
        ],
      },
      { projection: { type: 1, title: 1, message: 1, metadata: 1, createdAt: 1 } }
    )
    .sort({ createdAt: -1, _id: -1 })
    .toArray();
  const current = await currentPageActions(db, rows, active, now);
  return current.flatMap((row) => {
    if (
      row.type === "corp_sector_attacked" &&
      characters.length > 1 &&
      !row.metadata?.recipientCharacterId &&
      !row.metadata?.defenderCorporationId &&
      !row.metadata?.corporationId
    )
      return [];
    const company =
      companies.find(
        (c) =>
          c._id.toString() === (row.metadata?.defenderCorporationId ?? row.metadata?.corporationId)
      ) ?? companies[0];
    const dest = pageAlertDestination(row, {
      country: active.countryId ?? "US",
      party: active.party,
      corporation: company && {
        id: company._id.toString(),
        pathId: String(company.sequentialId ?? company._id),
      },
    });
    return dest
      ? [
          {
            id: row._id.toString(),
            createdAt: row.createdAt?.toISOString(),
            type: row.type,
            title: row.title,
            message: row.message,
            ...dest,
          },
        ]
      : [];
  });
}

async function selectedAlertIds(
  db: Db,
  userId: ObjectId,
  page: string | undefined,
  selected: readonly string[]
) {
  const ids = selected.map((id) => new ObjectId(id));
  return (await loadPageAlerts(db, userId, ids))
    .filter((alert) => page === undefined || alert.page === page)
    .map((alert) => new ObjectId(alert.id));
}

export async function clearPageAlerts(
  db: Db,
  userId: ObjectId,
  page: string | undefined,
  selected: readonly string[]
) {
  const own = await selectedAlertIds(db, userId, page, selected);
  if (!own.length) return;
  await notificationsCollection(db).updateMany(
    { userId, read: false, _id: { $in: own } },
    { $set: { read: true } }
  );
}

export async function deletePageAlert(db: Db, userId: ObjectId, page: string, id: string) {
  const [own] = await selectedAlertIds(db, userId, page, [id]);
  if (own) await notificationsCollection(db).deleteOne({ userId, read: false, _id: own });
}

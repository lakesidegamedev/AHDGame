import type { Db, ObjectId } from "mongodb";
import { usersCollection } from "@/lib/db/repositories/users";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { notificationsCollection } from "@/lib/db/repositories/notifications";
import { characterScopeClause, resolveActiveCharacterScope } from "./characterScope";
import { notificationTypeFilter } from "./visibility";
import { PAGE_ALERT_TYPES, pageAlertDestination, type PageAlert } from "./pageAlerts";

export async function loadPageAlerts(db: Db, userId: ObjectId): Promise<PageAlert[]> {
  const [user, characters] = await Promise.all([
    usersCollection(db).findOne(
      { _id: userId },
      { projection: { activeCharacterId: 1, notificationPreferences: 1 } }
    ),
    charactersCollection(db)
      .find({ userId }, { projection: { createdAt: 1, countryId: 1, party: 1 } })
      .sort({ createdAt: 1 })
      .toArray(),
  ]);
  const active = characters.find((c) => user?.activeCharacterId?.equals(c._id)) ?? characters[0];
  if (!user || !active || user.notificationPreferences?.mutePageAlerts) return [];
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
        read: false,
        archivedAt: { $exists: false },
        type: { $in: [...PAGE_ALERT_TYPES].filter((type) => !hidden?.includes(type)) },
        $and: [
          ...(clause ? [clause] : []),
          { $or: [{ snoozedUntil: { $exists: false } }, { snoozedUntil: { $lte: now } }] },
          {
            $or: [
              { type: { $ne: "system" } },
              {
                "metadata.type": {
                  $in: [
                    "central_bank_chair_pending",
                    "executive_announcement",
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
  return rows.flatMap((row) => {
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

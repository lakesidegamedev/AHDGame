import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Notification, NotificationType } from "@/lib/db/types/notifications";
import { crisesCollection } from "@/lib/db/repositories/crises";
import { notificationsCollection } from "@/lib/db/repositories/notifications";

const TURN_ADVANCE_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const CRISIS_RESOLVED_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const TIMED_OPEN_MAX_AGE_MS = 72 * 60 * 60 * 1000;

const TIMED_EXPIRING_TYPES: ReadonlySet<NotificationType> = new Set([
  "election_opened",
  "leadership_election_opened",
  "national_leadership_election_opened",
  "committee_election_opened",
  "caucus_chair_election_opened",
  "corp_vote_opened",
  "corp_vote_reminder",
]);

/**
 * Finds unread notifications in the loaded page that no longer represent an
 * active decision or fresh turn signal (closed bills, resolved crises, or aged
 * turn-advance pings), marks them read in the database, and returns their IDs.
 */
export async function expireStaleNotifications(
  db: Db,
  rows: Notification[],
  votes: Map<string, boolean> | null,
  now: Date
): Promise<Set<string>> {
  const staleIds = new Set<string>();
  const crisisIds = new Map<string, string[]>();

  for (const row of rows) {
    if (row.read) continue;
    const id = row._id.toString();

    if (votes && votes.get(id) === false) {
      staleIds.add(id);
      continue;
    }

    const ageMs = now.getTime() - new Date(row.createdAt).getTime();
    if (row.type === "turn_advance" && ageMs >= TURN_ADVANCE_MAX_AGE_MS) {
      staleIds.add(id);
      continue;
    }
    if (row.type === "crisis_resolved" && ageMs >= CRISIS_RESOLVED_MAX_AGE_MS) {
      staleIds.add(id);
      continue;
    }
    if (TIMED_EXPIRING_TYPES.has(row.type) && ageMs >= TIMED_OPEN_MAX_AGE_MS) {
      staleIds.add(id);
      continue;
    }

    if (row.type === "crisis") {
      const crisisId = row.metadata?.crisisId;
      if (typeof crisisId === "string" && ObjectId.isValid(crisisId)) {
        const list = crisisIds.get(crisisId);
        if (list) list.push(id);
        else crisisIds.set(crisisId, [id]);
      }
    }
  }

  if (crisisIds.size > 0) {
    try {
      const resolved = await crisesCollection(db)
        .find(
          {
            _id: { $in: [...crisisIds.keys()].map((id) => new ObjectId(id)) },
            status: "resolved",
          },
          { projection: { _id: 1 } }
        )
        .toArray();
      for (const crisis of resolved) {
        for (const notifId of crisisIds.get(crisis._id.toString()) ?? []) {
          staleIds.add(notifId);
        }
      }
    } catch {
      // Best-effort lookup; skip gracefully in minimal test fixtures.
    }
  }

  if (staleIds.size > 0) {
    const objectIds = [...staleIds]
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));
    if (objectIds.length > 0) {
      notificationsCollection(db)
        .updateMany({ _id: { $in: objectIds }, read: false }, { $set: { read: true } })
        .catch(() => {});
    }
  }

  return staleIds;
}

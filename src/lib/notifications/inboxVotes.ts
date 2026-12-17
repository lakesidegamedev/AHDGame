import type { Db, ObjectId } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { Notification } from "@/lib/db/types/notifications";

function nationalBill(row: Notification) {
  if (row.metadata?.stateId) return;
  if (row.type === "bill_vote_open") return row.metadata?.billId;
  if (row.type === "party_whip_issued" && row.metadata?.targetType === "bill")
    return row.metadata.targetId;
}

// Only the active account's national votes participate. Other notifications
// keep the existing unread behavior, including mail from linked accounts.
export async function inboxVoteFlags(
  db: Db,
  rows: Notification[],
  userId: ObjectId,
  active: Pick<Character, "_id" | "countryId" | "party">,
  now: Date
) {
  const flags = new Map<string, boolean>();
  const candidates = rows.filter((row) => {
    if (!row.userId.equals(userId) || typeof nationalBill(row) !== "string") return false;
    flags.set(row._id.toString(), false);
    const recipient = row.metadata?.recipientCharacterId;
    return (
      (!recipient || recipient === active._id.toString()) &&
      !row.archivedAt &&
      (!row.snoozedUntil || row.snoozedUntil <= now)
    );
  });
  if (!candidates.length) return flags;
  const { currentPageActions } = await import("./currentPageActions");
  const current = await currentPageActions(db, candidates, active, now);
  // Eligibility already narrows each bill to this member's current voting round.
  // Keep the whip as the visible prompt if the party still needs an answer.
  const selected = new Map<string, Notification>();
  for (const row of current) {
    const id = nationalBill(row);
    if (typeof id !== "string") continue;
    const previous = selected.get(id);
    if (!previous || (previous.type !== "party_whip_issued" && row.type === "party_whip_issued"))
      selected.set(id, row);
  }
  for (const row of selected.values()) flags.set(row._id.toString(), true);
  return flags;
}

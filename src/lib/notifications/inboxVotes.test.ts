import { ObjectId } from "mongodb";
import { expect, it } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { loadDockAlerts, profileVoteCount } from "./loadPageAlerts";
import { inboxVoteFlags } from "./inboxVotes";
import type { Notification } from "@/lib/db/types/notifications";
import { needsInboxAction, notificationToInboxItem } from "@/lib/inbox/inboxItem";
import { billFromInbox, inboxReturn } from "@/lib/inbox/billReturn";

it("keeps a read vote pending and reconciles a vote from another device using current eligibility", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  const userId = new ObjectId(),
    characterId = new ObjectId(),
    billId = new ObjectId();
  const active = { _id: characterId, countryId: "US" as const, party: "" };
  memory.seed("electedOfficials", [
    { _id: new ObjectId(), characterId, countryId: "US", officeType: "senate" },
  ]);
  memory.seed("gameState", [{ _id: "current", currentTurn: 81 }]);
  const bill = {
    _id: billId,
    countryId: "US",
    status: "active",
    currentChamber: "senate",
    votingEndsOnTurn: 82,
  };
  const bills = memory.seed("bills", [bill]);
  const row: Notification = {
    _id: new ObjectId(),
    userId,
    read: true,
    title: "Vote",
    type: "bill_vote_open",
    message: "Review",
    createdAt: new Date(),
    metadata: { billId: billId.toString(), recipientCharacterId: characterId.toString() },
  };
  const duplicate = { ...row, _id: new ObjectId(), read: false };
  const other = { ...row, _id: new ObjectId(), userId: new ObjectId() };
  const snoozed = { ...row, _id: new ObjectId(), snoozedUntil: new Date(Date.now() + 10000) };
  const whip: Notification = {
    ...row,
    _id: new ObjectId(),
    type: "party_whip_issued",
    metadata: { targetType: "bill", targetId: billId.toString(), direction: "for" },
  };
  const flags = async (rows: Notification[]) =>
    inboxVoteFlags(db, rows, userId, active, new Date());
  const user = { _id: userId, activeCharacterId: characterId };
  const users = memory.seed("users", [user]);
  memory.seed("characters", [{ ...active, userId, createdAt: new Date(0) }]);
  const notifications = memory.seed("notifications", [
    { ...row },
    { ...duplicate, read: true },
    other,
    snoozed,
  ]);
  expect(await profileVoteCount(db, userId, characterId)).toBe(1);
  expect(await loadDockAlerts(db, userId)).toEqual({ alerts: [], pendingVotes: 1 });
  expect(await profileVoteCount(db, userId, new ObjectId())).toBe(0);
  users.docs[0] = { ...user, notificationPreferences: { mutedTypes: ["bill_vote_open"] } };
  expect(await profileVoteCount(db, userId, characterId)).toBe(0);
  users.docs[0] = { ...user, activeCharacterType: "imperial" };
  expect(await profileVoteCount(db, userId, characterId)).toBe(0);
  users.docs[0] = user;
  const previous = notifications.docs;
  const length = previous.length;
  memory.seed(
    "notifications",
    Array.from({ length: 100 }, (_, index) => ({
      ...row,
      _id: new ObjectId(),
      type: "crisis",
      createdAt: new Date(row.createdAt.getTime() + index + 1),
    }))
  );
  expect(await profileVoteCount(db, userId, characterId)).toBe(0);
  previous.splice(length);
  const open = await flags([row, duplicate, other, snoozed]);
  expect(open.get(row._id.toString())).toBe(true);
  expect(open.get(other._id.toString())).toBeUndefined();
  expect([...open.values()].filter(Boolean)).toHaveLength(1);
  const item = notificationToInboxItem(
    { ...row, _id: row._id.toString(), createdAt: row.createdAt.toISOString(), pendingVote: true },
    Date.now()
  );
  expect(item.unread).toBe(false);
  expect(needsInboxAction(item, false)).toBe(true);
  const grouped = await flags([row, whip]);
  expect(grouped.get(whip._id.toString())).toBe(true);
  expect(grouped.get(row._id.toString())).toBe(false);
  bills.docs[0] = { ...bill, votes: { [characterId.toString()]: "against" } };
  expect(await profileVoteCount(db, userId, characterId)).toBe(0);
  expect((await loadDockAlerts(db, userId)).pendingVotes).toBe(0);
  const answered = await flags([row, whip]);
  expect(answered.get(row._id.toString())).toBe(false);
  expect(answered.get(whip._id.toString())).toBe(true);
  bills.docs[0] = { ...bill, votingEndsOnTurn: 81 };
  expect([...(await flags([row, whip])).values()]).toEqual([false, false]);
});

it("limits return navigation to a local Inbox row, preserving category and section", () => {
  const id = new ObjectId().toString();
  const href = billFromInbox("/congress/bills/7", id, "action", "legislation");
  expect(inboxReturn(new URL(href, "https://example.test").searchParams)).toBe(
    "/notifications?fromBill=" + id + "&segment=action&category=legislation"
  );
  expect(inboxReturn(new URLSearchParams("inbox=https://example.test"))).toBeNull();
  expect(billFromInbox("/state/ny/legislature/bills/7", id, "action", "legislation")).toBe(
    "/state/ny/legislature/bills/7"
  );
});

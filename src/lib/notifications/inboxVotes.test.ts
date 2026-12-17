import { ObjectId } from "mongodb";
import { expect, it } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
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
  memory.seed("bills", [bill]);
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
  memory.seed("bills", [{ ...bill, votes: { [characterId.toString()]: "against" } }]);
  const answered = await flags([row, whip]);
  expect(answered.get(row._id.toString())).toBe(false);
  expect(answered.get(whip._id.toString())).toBe(true);
  memory.seed("bills", [{ ...bill, votingEndsOnTurn: 81 }]);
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

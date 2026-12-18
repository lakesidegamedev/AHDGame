import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import type { Notification } from "@/lib/db/types/notifications";
import { expireStaleNotifications } from "./staleExpiry";

describe("expireStaleNotifications", () => {
  it("expires closed votes, resolved crisis notices, and aged turn_advance alerts", async () => {
    const db = createMockDb();
    const now = new Date("2026-12-18T12:00:00Z");
    const closedVoteId = new ObjectId();
    const openVoteId = new ObjectId();
    const resolvedCrisisNotifId = new ObjectId();
    const activeCrisisNotifId = new ObjectId();
    const agedTurnId = new ObjectId();
    const resolvedCrisisId = new ObjectId();
    const activeCrisisId = new ObjectId();

    const rows: Notification[] = [
      {
        _id: closedVoteId,
        userId: new ObjectId(),
        type: "bill_vote_open",
        title: "Old vote",
        message: "Closed",
        read: false,
        createdAt: now,
      },
      {
        _id: openVoteId,
        userId: new ObjectId(),
        type: "bill_vote_open",
        title: "Live vote",
        message: "Open",
        read: false,
        createdAt: now,
      },
      {
        _id: resolvedCrisisNotifId,
        userId: new ObjectId(),
        type: "crisis",
        title: "Ended crisis",
        message: "Done",
        read: false,
        metadata: { crisisId: resolvedCrisisId.toString() },
        createdAt: now,
      },
      {
        _id: activeCrisisNotifId,
        userId: new ObjectId(),
        type: "crisis",
        title: "Live crisis",
        message: "Ongoing",
        read: false,
        metadata: { crisisId: activeCrisisId.toString() },
        createdAt: now,
      },
      {
        _id: agedTurnId,
        userId: new ObjectId(),
        type: "turn_advance",
        title: "Turn 700",
        message: "Advanced",
        read: false,
        createdAt: new Date(now.getTime() - 3 * 60 * 60 * 1000),
      },
    ];

    db.collection("crises").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: resolvedCrisisId }]),
    });

    const votes = new Map<string, boolean>([
      [closedVoteId.toString(), false],
      [openVoteId.toString(), true],
    ]);

    const expired = await expireStaleNotifications(db as unknown as Db, rows, votes, now);

    expect(expired.has(closedVoteId.toString())).toBe(true);
    expect(expired.has(openVoteId.toString())).toBe(false);
    expect(expired.has(resolvedCrisisNotifId.toString())).toBe(true);
    expect(expired.has(activeCrisisNotifId.toString())).toBe(false);
    expect(expired.has(agedTurnId.toString())).toBe(true);
    expect(db.collection("notifications").updateMany).toHaveBeenCalledOnce();
  });
});

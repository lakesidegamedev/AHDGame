import { ObjectId } from "mongodb";
import { expect, it } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { loadPageAlerts } from "./loadPageAlerts";

it("returns visible unread actions for the active user's character only", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  const userId = new ObjectId(),
    active = new ObjectId(),
    alt = new ObjectId();
  memory.seed("users", [
    { _id: userId, activeCharacterId: active, notificationPreferences: { mutedTypes: ["crisis"] } },
  ]);
  memory.seed(
    "characters",
    [active, alt].map((_id, i) => ({ _id, userId, countryId: "UK", createdAt: new Date(i) }))
  );
  const base = {
    userId,
    read: false,
    type: "bill_vote_open",
    message: "A vote is open",
    createdAt: new Date(),
    metadata: { billId: "bill", recipientCharacterId: active.toString() },
  };
  memory.seed(
    "notifications",
    [
      { ...base, title: "Voting open" },
      { ...base, title: "Read", read: true },
      { ...base, title: "Archived", archivedAt: new Date() },
      { ...base, title: "Snoozed", snoozedUntil: new Date(Date.now() + 60_000) },
      { ...base, title: "Muted crisis", type: "crisis" },
      { ...base, title: "Informational", type: "general_win" },
      { ...base, title: "Other player", userId: new ObjectId() },
      { ...base, title: "Other profile", metadata: { recipientCharacterId: alt.toString() } },
    ].map((row) => ({ ...row, _id: new ObjectId() }))
  );
  const alerts = await loadPageAlerts(db, userId);
  expect(alerts.map(({ page, title }) => ({ page, title }))).toEqual([
    { page: "/country/uk/legislature", title: "Voting open" },
  ]);
});

import { ObjectId } from "mongodb";
import { expect, it } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { clearPageAlerts, loadPageAlerts } from "./loadPageAlerts";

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
  const billId = new ObjectId();
  memory.seed("bills", [
    { _id: billId, countryId: "UK", currentChamber: "commons", status: "active" },
  ]);
  memory.seed("electedOfficials", [
    { _id: new ObjectId(), countryId: "UK", officeType: "commons", characterId: active },
  ]);
  const base = {
    userId,
    read: false,
    type: "bill_vote_open",
    message: "A vote is open",
    createdAt: new Date(),
    metadata: { billId: billId.toString(), recipientCharacterId: active.toString() },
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

it("removes finished, expired and personally answered decisions while preserving a whip the member still needs to answer", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  const userId = new ObjectId(),
    character = new ObjectId();
  memory.seed("users", [{ _id: userId, activeCharacterId: character }]);
  memory.seed("characters", [{ _id: character, userId, countryId: "US", createdAt: new Date(0) }]);
  memory.seed("electedOfficials", [
    { _id: new ObjectId(), characterId: character, countryId: "US", officeType: "senate" },
  ]);
  memory.seed("gameState", [{ _id: "current", currentTurn: 81 }]);
  const bills = [
    { title: "Open", status: "active", currentChamber: "senate", votingEndsOnTurn: 82 },
    { title: "Signed", status: "signed", currentChamber: "senate" },
    { title: "Expired", status: "active", currentChamber: "senate", votingEndsOnTurn: 81 },
    {
      title: "Answered",
      status: "active_both",
      currentChamber: "house",
      otherChamberVotes: { [character.toString()]: "against" },
    },
    { title: "Wrong chamber", status: "active", currentChamber: "house" },
    { title: "President only", status: "enrolled", currentChamber: "senate" },
  ].map((b) => ({ ...b, _id: new ObjectId(), countryId: "US" }));
  memory.seed("bills", bills);
  const own = bills.map((b) => ({
    _id: new ObjectId(),
    userId,
    read: false,
    type: b.status === "enrolled" ? "bill_enrolled" : "bill_vote_open",
    title: b.title,
    message: "Review",
    createdAt: new Date(),
    metadata: {
      billId: b._id.toString(),
      action: "sign_or_veto",
      recipientCharacterId: character.toString(),
    },
  }));
  const pendingWhip = {
    ...own[3],
    _id: new ObjectId(),
    title: "Follow whip",
    type: "party_whip_issued",
    metadata: {
      targetType: "bill",
      targetId: bills[3]._id.toString(),
      direction: "for",
      recipientCharacterId: character.toString(),
    },
  };
  memory.seed("notifications", [...own, pendingWhip]);
  expect((await loadPageAlerts(db, userId)).map((r) => r.title).sort()).toEqual([
    "Follow whip",
    "Open",
  ]);
});

it("clears only selected rows for this page and character, even across a bundled login", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  const userId = new ObjectId(),
    bundled = new ObjectId(),
    active = new ObjectId(),
    alt = new ObjectId();
  memory.seed("users", [
    { _id: userId, activeCharacterId: active, notificationBundleUserIds: [bundled] },
  ]);
  memory.seed(
    "characters",
    [active, alt].map((_id) => ({ _id, userId, countryId: "US", createdAt: new Date(0) }))
  );
  const base = {
    userId,
    read: false,
    type: "crisis",
    title: "Storm",
    message: "Review",
    createdAt: new Date(),
    metadata: { recipientCharacterId: active.toString() },
  };
  const rows = [
    base,
    { ...base },
    { ...base, userId: bundled },
    { ...base, metadata: { recipientCharacterId: alt.toString() } },
    { ...base, type: "world_event_offered" },
  ].map((r) => ({ ...r, _id: new ObjectId() }));
  memory.seed("notifications", rows);
  const ids = rows.filter((_, i) => i !== 1).map((r) => r._id.toString());
  await clearPageAlerts(db, userId, "/world/crises", ids);
  await clearPageAlerts(db, userId, "/world/crises", ids);
  expect(memory.collection("notifications").docs.map((row) => row.read)).toEqual([
    true,
    false,
    false,
    false,
    false,
  ]);
});

it("points a sector attack at the defender's company and excludes another character's attacks", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  const userId = new ObjectId(),
    active = new ObjectId(),
    alt = new ObjectId(),
    own = new ObjectId(),
    other = new ObjectId(),
    site = new ObjectId();
  memory.seed("users", [{ _id: userId, activeCharacterId: active }]);
  memory.seed(
    "characters",
    [active, alt].map((_id) => ({ _id, userId, countryId: "US", createdAt: new Date(0) }))
  );
  memory.seed("corporations", [
    { _id: own, sequentialId: 0, ceoId: active },
    { _id: other, sequentialId: 12, ceoId: alt },
  ]);
  const base = {
    userId,
    read: false,
    type: "corp_sector_attacked",
    title: "Sector attacked",
    message: "Review the damage",
    createdAt: new Date(),
  };
  memory.seed(
    "notifications",
    [
      { defenderCorporationId: String(own), sectorId: String(site) },
      { defenderCorporationId: String(other), sectorId: String(site) },
      { countryId: "US", stateId: "NY" },
    ].map((metadata) => ({ ...base, _id: new ObjectId(), metadata }))
  );
  expect(await loadPageAlerts(db, userId)).toMatchObject([
    { page: "/corporation/0", href: `/corporation/${own}/sector/${site}` },
  ]);
});

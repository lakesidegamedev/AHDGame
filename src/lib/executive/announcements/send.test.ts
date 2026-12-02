import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { sendAnnouncement } from "./send";

const head = vi.hoisted(() => ({ id: null as ObjectId | null }));
vi.mock("@/lib/api/headOfGovernment", () => ({
  getHeadOfGovernmentCharacterId: async () => head.id,
}));

function fixture() {
  const f = createTransactionalMemoryDb();
  const sender = new ObjectId();
  const recipient = new ObjectId();
  const foreign = new ObjectId();
  f.memory.seed("characters", [
    { _id: sender, userId: new ObjectId(), countryId: "UK", name: "Minister" },
    { _id: recipient, userId: new ObjectId(), countryId: "UK", name: "Resident" },
    { _id: foreign, userId: new ObjectId(), countryId: "US", name: "Foreign" },
    { _id: new ObjectId(), countryId: "UK", name: "Missing owner" },
    { _id: new ObjectId(), userId: "invalid", countryId: "UK", name: "Invalid owner" },
  ]);
  f.memory.seed("cabinetMembers", [
    { _id: new ObjectId(), countryId: "UK", characterId: sender, positionId: "tanaiste" },
  ]);
  return {
    ...f,
    sender,
    recipient,
    foreign,
    input: { countryId: "UK" as const, characterId: sender, title: "News", message: "Hello" },
  };
}

describe("country announcements", () => {
  it("delivers once to each character in the sender's country, with a per-sender 12 hour cooldown", async () => {
    const f = fixture();
    const now = new Date("2026-01-01T00:00:00Z");
    expect(
      await Promise.all([
        sendAnnouncement(f.db, f.input, now),
        sendAnnouncement(f.db, f.input, now),
      ])
    ).toEqual(["sent", "cooldown"]);
    const notifications = await f.db.collection("notifications").find({}).toArray();
    expect(notifications).toHaveLength(2);
    expect(notifications.map((n) => n.metadata.recipientCharacterId).sort()).toEqual(
      [f.sender.toString(), f.recipient.toString()].sort()
    );
    expect(
      await sendAnnouncement(f.db, f.input, new Date(now.getTime() + 12 * 60 * 60 * 1000))
    ).toBe("sent");
  });
  it("allows the head and vice president without a cabinet appointment", async () => {
    const f = fixture();
    await f.db.collection("cabinetMembers").deleteMany({});
    head.id = f.sender;
    expect(await sendAnnouncement(f.db, f.input)).toBe("sent");
    head.id = null;
    await f.db.collection("electedOfficials").insertOne({
      _id: new ObjectId(),
      countryId: "UK",
      characterId: f.recipient,
      officeType: "vicePresident",
    });
    expect(await sendAnnouncement(f.db, { ...f.input, characterId: f.recipient })).toBe("sent");
  });
  it("rejects foreign and former officials", async () => {
    const f = fixture();
    expect(await sendAnnouncement(f.db, { ...f.input, countryId: "US" })).toBe("forbidden");
    await f.db.collection("cabinetMembers").deleteMany({});
    expect(await sendAnnouncement(f.db, f.input)).toBe("forbidden");
    expect(await f.db.collection("notifications").countDocuments({})).toBe(0);
  });
  it("rolls back the cooldown if notification delivery fails", async () => {
    const f = fixture();
    const broken = withInjectedCrash(f.memory, {
      collection: "notifications",
      op: "insertMany",
      onCall: 1,
      afterWrite: true,
    }).db;
    await expect(sendAnnouncement(broken, f.input)).rejects.toThrow();
    expect(await f.db.collection("notifications").countDocuments({})).toBe(0);
    expect(await sendAnnouncement(f.db, f.input)).toBe("sent");
  });
});

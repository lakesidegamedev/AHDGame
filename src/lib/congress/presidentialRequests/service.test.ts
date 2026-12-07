import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withAtomicStatusResult } from "@/lib/api/withAtomicStatusResult";
import { loadPageAlerts } from "@/lib/notifications/loadPageAlerts";
import { createPresidentialRequest, sponsorPresidentialRequest } from "./service";

vi.mock("@/lib/legislature/commands/proposeNationalBill", () => ({
  proposeNationalBill: vi.fn(
    async (db: import("mongodb").Db, _country: string, user: { isAdmin?: boolean }) =>
      withAtomicStatusResult(db, async (tx) => {
        if (user.isAdmin) throw new Error("must not bypass proposal costs");
        const character = await tx.collection("characters").findOne({ name: "Member" });
        if (!character || character.actions < 1)
          return { status: 400, body: { error: "Not enough actions" } };
        await tx
          .collection("characters")
          .updateOne({ _id: character._id }, { $inc: { actions: -1 } });
        const billId = new ObjectId();
        await tx.collection("bills").insertOne({ _id: billId, title: "Bill" });
        return { status: 201, body: { billId: String(billId) } };
      })
  ),
}));
let f: ReturnType<typeof createTransactionalMemoryDb>,
  presidentUser: ObjectId,
  president: ObjectId,
  memberUser: ObjectId,
  member: ObjectId;
const input = {
  title: "Requested bill",
  summary: "A proposal",
  chamber: "house",
  category: "custom",
  provisions: [],
};
beforeEach(() => {
  vi.clearAllMocks();
  f = createTransactionalMemoryDb();
  presidentUser = new ObjectId();
  president = new ObjectId();
  memberUser = new ObjectId();
  member = new ObjectId();
  f.memory.seed("users", [
    { _id: presidentUser, activeCharacterId: president },
    { _id: memberUser, activeCharacterId: member },
  ]);
  f.memory.seed("characters", [
    { _id: president, userId: presidentUser, name: "President" },
    { _id: member, userId: memberUser, name: "Member", actions: 2 },
  ]);
  f.memory.seed("electedOfficials", [
    { _id: new ObjectId(), countryId: "US", officeType: "president", characterId: president },
    { _id: new ObjectId(), countryId: "US", officeType: "house", characterId: member },
  ]);
  f.memory.seed("presidentialBillRequests", []);
  f.memory.seed("bills", []);
});
const actor = (userId: ObjectId) => ({ userId: String(userId), isAdmin: false }) as never;
async function create() {
  return createPresidentialRequest(f.db, actor(presidentUser), "Requested bill", "A proposal");
}
describe("presidential requests", () => {
  it("requires the sitting President and creates no bill until sponsorship", async () => {
    expect(
      (await createPresidentialRequest(f.db, actor(memberUser), "Title", "Summary")).status
    ).toBe(403);
    expect((await create()).status).toBe(201);
    expect(f.memory.collection("bills").docs).toHaveLength(0);
  });
  it("atomically allows exactly one successful introduction under concurrent sponsorship", async () => {
    const request = await create();
    const id = new ObjectId(String("id" in request.body ? request.body.id : ""));
    expect(await loadPageAlerts(f.db, memberUser)).toMatchObject([
      { page: "/country/us/legislature", href: "/country/us/legislature?tab=bills" },
    ]);
    expect(await loadPageAlerts(f.db, presidentUser)).toHaveLength(0);
    const [a, b] = await Promise.all([
      sponsorPresidentialRequest(f.db, actor(memberUser), id, input),
      sponsorPresidentialRequest(f.db, actor(memberUser), id, input),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await loadPageAlerts(f.db, memberUser)).toHaveLength(0);
    expect(f.memory.collection("bills").docs).toHaveLength(1);
    expect(f.memory.collection("presidentialBillRequests").docs[0]).toMatchObject({
      status: "sponsored",
      billId: f.memory.collection("bills").docs[0]._id,
      sponsorId: member,
    });
    expect((await f.memory.collection("characters").findOne({ _id: member }))?.actions).toBe(1);
  });
  it("rolls back a bill result that lacks a durable link", async () => {
    const request = await create();
    const id = new ObjectId(String("id" in request.body ? request.body.id : ""));
    const { proposeNationalBill } = await import("@/lib/legislature/commands/proposeNationalBill");
    vi.mocked(proposeNationalBill).mockResolvedValueOnce({ status: 201, body: {} });
    expect((await sponsorPresidentialRequest(f.db, actor(memberUser), id, input)).status).toBe(500);
    expect(f.memory.collection("presidentialBillRequests").docs[0].status).toBe("open");
  });

  it("rolls a refused introduction back and leaves the request open", async () => {
    const request = await create();
    const id = new ObjectId(String("id" in request.body ? request.body.id : ""));
    await f.memory.collection("characters").updateOne({ _id: member }, { $set: { actions: 0 } });
    expect((await sponsorPresidentialRequest(f.db, actor(memberUser), id, input)).status).toBe(400);
    expect(f.memory.collection("presidentialBillRequests").docs[0].status).toBe("open");
    expect(f.memory.collection("bills").docs).toHaveLength(0);
    expect((await sponsorPresidentialRequest(f.db, actor(presidentUser), id, input)).status).toBe(
      403
    );
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuth: vi.fn() }));
vi.mock("@/lib/api/headOfGovernment", () => ({ getHeadOfGovernmentCharacterId: vi.fn() }));
vi.mock("@/lib/cabinet/directives/headFence", () => ({ fenceDirectiveHead: vi.fn() }));
vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({
  withAtomicEconomicCommand: (db: Db, work: (db: Db) => unknown) => work(db),
}));
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { fenceDirectiveHead } from "@/lib/cabinet/directives/headFence";
import { POST } from "./route";

const memberId = new ObjectId();
const minister = new ObjectId();
const head = new ObjectId();
const office = { source: "president", officeId: new ObjectId().toString() } as const;
const params = { params: Promise.resolve({ code: "us", positionId: "secretary_of_treasury" }) };
const request = (body: unknown) =>
  new Request("http://localhost/directives", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
let db: MockDb;

describe("cabinet directives", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("cabinetMembers");
    db.collection("cabinetDirectives");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { character: { _id: head }, isAdmin: false },
    } as never);
    vi.mocked(fenceDirectiveHead).mockResolvedValue(office);
    db.collectionMocks.cabinetMembers.findOne.mockResolvedValue({
      _id: memberId,
      characterId: minister,
    });
    db.collectionMocks.cabinetMembers.updateOne.mockResolvedValue({ matchedCount: 1 });
    db.collectionMocks.cabinetDirectives.countDocuments.mockResolvedValue(0);
  });
  it("only lets the current head issue a valid portfolio action", async () => {
    const body = {
      operation: "create",
      requestId: "be7a7abc-e5ad-4452-bd75-41d9914554c8",
      action: { kind: "tier", value: "expansionary" },
    };
    expect((await POST(request(body), params)).status).toBe(200);
    expect(db.collectionMocks.cabinetDirectives.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        countryId: "US",
        memberId,
        ministerCharacterId: minister,
        status: "proposed",
      })
    );
    vi.mocked(fenceDirectiveHead).mockResolvedValue(null);
    expect((await POST(request(body), params)).status).toBe(403);
    expect(db.collectionMocks.cabinetDirectives.insertOne).toHaveBeenCalledTimes(1);
  });
  it("rejects acceptance by another minister or after a government change", async () => {
    const id = new ObjectId();
    const body = { operation: "accept", id: id.toString() };
    expect((await POST(request(body), params)).status).toBe(403);
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { character: { _id: minister }, isAdmin: true },
    } as never);
    db.collectionMocks.cabinetDirectives.findOne.mockResolvedValue({
      _id: id,
      headCharacterId: head,
      headOffice: office,
    });
    vi.mocked(fenceDirectiveHead).mockResolvedValue(null);
    expect((await POST(request(body), params)).status).toBe(409);
    expect(db.collectionMocks.cabinetDirectives.updateOne).not.toHaveBeenCalled();
  });
  it("replays a matching creation without another directive", async () => {
    const action = { kind: "tier", value: "expansionary" };
    db.collectionMocks.cabinetDirectives.findOne.mockResolvedValue({
      headCharacterId: head,
      memberId,
      action,
    });
    const response = await POST(
      request({ operation: "create", requestId: "be7a7abc-e5ad-4452-bd75-41d9914554c8", action }),
      params
    );
    expect(response.status).toBe(200);
    expect(db.collectionMocks.cabinetDirectives.insertOne).not.toHaveBeenCalled();
  });
  it("replays acceptance without changing the directive", async () => {
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { character: { _id: minister }, isAdmin: false },
    } as never);
    db.collectionMocks.cabinetDirectives.findOne.mockResolvedValue({ status: "accepted" });
    const response = await POST(
      request({ operation: "accept", id: new ObjectId().toString() }),
      params
    );
    expect(response.status).toBe(200);
    expect(db.collectionMocks.cabinetDirectives.updateOne).not.toHaveBeenCalled();
  });
});

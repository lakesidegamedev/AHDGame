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
import { GET, POST } from "./route";
import { getHeadOfGovernmentCharacterId } from "@/lib/api/headOfGovernment";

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
    db.collection("cabinetSettings");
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
  it("rejects acceptance if the requested setting became active", async () => {
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { character: { _id: minister }, isAdmin: false },
    } as never);
    db.collectionMocks.cabinetDirectives.findOne.mockResolvedValue({
      status: "proposed",
      headCharacterId: head,
      headOffice: office,
      action: { kind: "tier", value: "expansionary" },
    });
    db.collectionMocks.cabinetSettings.findOne.mockResolvedValue({ tierSetting: "expansionary" });
    const response = await POST(
      request({ operation: "accept", id: new ObjectId().toString() }),
      params
    );
    expect(response.status).toBe(409);
    expect(db.collectionMocks.cabinetDirectives.updateOne).not.toHaveBeenCalled();
  });
  it("rejects creation when the requested setting is already active", async () => {
    db.collectionMocks.cabinetSettings.findOne.mockResolvedValue({ tierSetting: "expansionary" });
    const response = await POST(
      request({
        operation: "create",
        requestId: "be7a7abc-e5ad-4452-bd75-41d9914554c8",
        action: { kind: "tier", value: "expansionary" },
      }),
      params
    );
    expect(response.status).toBe(409);
    expect(db.collectionMocks.cabinetDirectives.insertOne).not.toHaveBeenCalled();
  });
  it("lists only directives pinned to the current term", async () => {
    vi.mocked(getHeadOfGovernmentCharacterId).mockResolvedValue(head);
    db.collectionMocks.cabinetDirectives.find.mockReturnValue({
      sort: () => ({ limit: () => ({ toArray: async () => [] }) }),
    });
    const response = await GET(new Request("http://localhost/directives"), params);
    expect(response.status).toBe(200);
    expect(db.collectionMocks.cabinetDirectives.find).toHaveBeenCalledWith(
      expect.objectContaining({ headCharacterId: head, headOffice: office, memberId })
    );
    expect(vi.mocked(fenceDirectiveHead)).toHaveBeenCalledWith(db, "US", head, false);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createAsyncIterableCursor, createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { GET, POST } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: vi.fn(),
}));
vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (db: Db, work: (db: Db) => unknown) => work(db),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: vi.fn(),
}));

let db: MockDb;
const own = new ObjectId();
const target = new ObjectId();
const params = { params: Promise.resolve({ id: own.toHexString() }) };
const request = (corporationId: string, action: string) =>
  new Request("http://localhost", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ corporationId, action }),
  });

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("corporations").findOne.mockResolvedValue({ _id: target });
  db.collection("gameState").findOneAndUpdate.mockResolvedValue({
    currentTurn: 9,
    isProcessing: false,
  });
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({ ok: true, user: { userId: "user" } } as never);
  const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({ ok: true, corporation: { _id: own } } as never);
  vi.mocked(requireCeo).mockReturnValue(null);
});

describe("trade blocks", () => {
  it("keeps the CEO list private and uncached", async () => {
    db.collection("corporations").find.mockReturnValue(createAsyncIterableCursor([]));
    const response = await GET(new Request("http://localhost"), params);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store, no-transform");
  });
  it("uses idempotent writes and advances the signing fence", async () => {
    expect((await POST(request(target.toHexString(), "block"), params)).status).toBe(200);
    expect(db.collection("corporations").updateOne).toHaveBeenCalledWith(
      { _id: own },
      {
        $addToSet: { blockedTradeCorporationIds: target.toHexString() },
        $unset: { inFlightTradePolicy: "" },
        $inc: { tradePolicyRevision: 1 },
      }
    );
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: { _id: own, blockedTradeCorporationIds: [target.toHexString()] },
    } as never);
    expect((await POST(request(target.toHexString(), "unblock"), params)).status).toBe(200);
    expect(db.collection("corporations").updateOne).toHaveBeenLastCalledWith(
      { _id: own },
      {
        $pull: { blockedTradeCorporationIds: target.toHexString() },
        $unset: { inFlightTradePolicy: "" },
        $inc: { tradePolicyRevision: 1 },
      }
    );
  });
  it("rejects self-blocks and unauthorized CEOs", async () => {
    expect((await POST(request(own.toHexString(), "block"), params)).status).toBe(400);
    const { requireCeo } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(requireCeo).mockReturnValue(new Response(null, { status: 403 }) as never);
    expect((await POST(request(target.toHexString(), "block"), params)).status).toBe(403);
    expect(db.collection("corporations").updateOne).not.toHaveBeenCalled();
  });
});

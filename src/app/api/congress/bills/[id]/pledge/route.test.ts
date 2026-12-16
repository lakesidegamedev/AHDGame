import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn() }));
vi.mock("@/lib/db/characterLookup", () => ({ getCharacterByUserId: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));

let db: MockDb;
const billId = new ObjectId();
const characterId = new ObjectId();

function request(body?: unknown) {
  return new Request(`http://localhost/api/congress/bills/${billId.toHexString()}/pledge`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

const params = { params: Promise.resolve({ id: billId.toHexString() }) };

function bill(overrides: Record<string, unknown> = {}) {
  return {
    _id: billId,
    status: "active",
    votes: { backer: "against" },
    pledges: { backer: { stance: "for", at: new Date() } },
    ...overrides,
  };
}

beforeEach(async () => {
  db = createMockDb();
  vi.clearAllMocks();
  db.collection("bills");
  db.collection("characters");
  db.collectionMocks["bills"]!.findOne.mockResolvedValue(bill());
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);
  const { getAuthUser } = await import("@/lib/auth");
  vi.mocked(getAuthUser).mockResolvedValue(null);
  const { getCharacterByUserId } = await import("@/lib/db/characterLookup");
  vi.mocked(getCharacterByUserId).mockResolvedValue({
    _id: characterId,
    name: "Member",
  } as never);
});

describe("GET /api/congress/bills/[id]/pledge", () => {
  it("returns the public tally and broken pledges", async () => {
    const { GET } = await import("./route");
    const response = await GET(request(), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      tally: { for: 1, against: 0, undecided: 0, total: 1 },
      broken: [{ characterId: "backer", stance: "for", vote: "against" }],
    });
  });
});

describe("POST /api/congress/bills/[id]/pledge", () => {
  it("records a public stance without changing the vote", async () => {
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({ userId: new ObjectId().toHexString() } as never);
    const { POST } = await import("./route");
    const response = await POST(request({ stance: "undecided" }), params);
    expect(response.status).toBe(200);
    expect(db.collectionMocks["bills"]!.updateOne).toHaveBeenCalledWith(
      { _id: billId, status: { $nin: expect.any(Array) } },
      {
        $set: {
          [`pledges.${characterId.toHexString()}`]: { stance: "undecided", at: expect.any(Date) },
        },
      }
    );
    expect(db.collectionMocks["bills"]!.updateOne.mock.calls[0][1].$set).not.toHaveProperty(
      "votes"
    );
  });

  it("rejects a pledge on a closed bill", async () => {
    db.collectionMocks["bills"]!.findOne.mockResolvedValue(bill({ status: "signed" }));
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({ userId: new ObjectId().toHexString() } as never);
    const { POST } = await import("./route");
    const response = await POST(request({ stance: "for" }), params);
    expect(response.status).toBe(409);
  });
});

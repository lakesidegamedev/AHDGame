import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(),
  getMongoClient: vi.fn(),
  resolveMongoDbName: vi.fn(),
}));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuth: vi.fn() }));
vi.mock("@/lib/gameState", () => ({ getGameStateCore: vi.fn() }));
vi.mock("@/lib/centralBank/helpers", () => ({
  getBankId: () => "US",
  getMonetaryPolicyScope: vi.fn().mockResolvedValue({ bankId: "US" }),
  resolveDefaultPrimeRate: vi.fn(() => 4),
}));
vi.mock("@/lib/currency/euro/service", () => ({ syncActiveEuroMonetaryPolicy: vi.fn() }));

import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { getGameStateCore } from "@/lib/gameState";
import { POST } from "./route";

const chair = new ObjectId();

describe("POST central-bank/policy-tools inflation target", () => {
  let db: MockDb;
  const change = () =>
    POST(
      new Request("http://x", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set_inflation_target", targetInflation: 2.5 }),
      }),
      { params: Promise.resolve({ code: "us" }) }
    );

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { isAdmin: false, character: { _id: chair } },
    } as never);
    vi.mocked(getGameStateCore).mockResolvedValue({ currentTurn: 500, currentYear: 2027 } as never);
    db.collection("centralBanks").findOne.mockResolvedValue({
      _id: "US",
      chairCharacterId: chair,
      primeRate: 4,
      lastTargetChangeTurn: 10,
    });
  });

  it("changes the target only if it is still the one that was read", async () => {
    db.collectionMocks.centralBanks!.updateOne.mockResolvedValue({ matchedCount: 1 });
    expect((await change()).status).toBe(200);
    expect(db.collectionMocks.centralBanks!.updateOne.mock.calls[0]![0]).toEqual({
      _id: "US",
      lastTargetChangeTurn: 10,
      chairCharacterId: chair,
    });
  });

  it("refuses the second of two simultaneous changes", async () => {
    db.collectionMocks.centralBanks!.updateOne.mockResolvedValue({ matchedCount: 0 });
    expect((await change()).status).toBe(409);
  });
});

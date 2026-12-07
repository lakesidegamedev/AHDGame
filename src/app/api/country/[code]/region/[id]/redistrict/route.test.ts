import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { POST } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireHumanSessionWithCharacter: vi.fn(async () => ({
    ok: true,
    user: { character: { _id: new ObjectId() } },
  })),
}));
vi.mock("@/lib/auth", () => ({ getAuthAdmin: vi.fn(async () => ({ isAdmin: true })) }));
vi.mock("@/lib/gameState", () => ({ getGameState: vi.fn(async () => ({ currentYear: 2000 })) }));
vi.mock("@/lib/redistricting/caps", () => ({ computeRedistrictCaps: vi.fn() }));
vi.mock("@/lib/redistricting/autoMap", () => ({
  effectiveRedistrictCaps: vi.fn(() => ({ canDraw: true })),
}));
vi.mock("@/lib/redistricting/legality", () => ({
  validateRedistrictMap: vi.fn(() => ({ legal: true })),
}));

describe("redistrict writes", () => {
  let db: MockDb;
  const ids = ["US_CA_1", "US_CA_2"];
  const before = [
    { left: 7, right: 7, grey: 2 },
    { left: 6, right: 8, grey: 2 },
  ];
  const proposed = [...before].reverse();

  beforeEach(() => {
    db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    db.collection("congressionalDistricts").find.mockReturnValue({
      sort: () => ({
        toArray: async () => ids.map((_id, index) => ({ _id, squares: before[index] })),
      }),
    });
  });

  function redraw() {
    return POST(
      new Request("https://example.com/api/redistrict", {
        method: "POST",
        body: JSON.stringify({ districts: proposed }),
      }),
      { params: Promise.resolve({ code: "us", id: "ca" }) }
    );
  }

  it("writes each district in order before recording the ledger", async () => {
    expect((await redraw()).status).toBe(200);
    const districts = db.collection("congressionalDistricts");
    const ledger = db.collection("redistrictLedger");
    expect(districts.bulkWrite).toHaveBeenCalledExactlyOnceWith(
      ids.map((_id, index) => ({
        updateOne: {
          filter: { _id },
          update: {
            $set: {
              squares: proposed[index],
              netLean: proposed[index].right - proposed[index].left,
              greyShare: proposed[index].grey / 16,
              source: "redraw",
              lastRedrawnCensus: 2000,
              updatedAt: expect.any(Date),
            },
          },
        },
      })),
      { ordered: true }
    );
    expect(districts.updateOne).not.toHaveBeenCalled();
    expect(ledger.insertOne).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ before, after: proposed })
    );
    expect(districts.bulkWrite).toHaveBeenCalledBefore(ledger.insertOne);
  });

  it("leaves the ledger unwritten when the district batch fails", async () => {
    db.collection("congressionalDistricts").bulkWrite.mockRejectedValue(new Error("write failed"));
    expect((await redraw()).status).toBe(500);
    expect(db.collection("redistrictLedger").insertOne).not.toHaveBeenCalled();
  });
});

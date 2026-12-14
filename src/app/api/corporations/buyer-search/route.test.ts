import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { PLAYER_RUN_CEO_FILTER } from "@/lib/corporations/playerRunCeo";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

let db: MockDb;

function req(query: string) {
  return new Request(`http://localhost/api/corporations/buyer-search?${query}`);
}

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("corporations");
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
});

describe("GET /api/corporations/buyer-search", () => {
  it("returns no results for a query shorter than 2 characters", async () => {
    const { GET } = await import("./route");
    const res = await GET(req("q=C"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ results: [] });
    expect(db.collectionMocks.corporations!.find).not.toHaveBeenCalled();
  });

  it("pins a case-insensitive exact ticker ahead of a full page of names without duplicates", async () => {
    const { GET } = await import("./route");
    const target = { _id: new ObjectId(), name: "Atlantic Energy", tickerSymbol: "ATL" };
    const names = Array.from({ length: 10 }, (_, i) => ({
      _id: new ObjectId(),
      name: "Atlas " + i,
    }));
    const corps = db.collectionMocks.corporations!;
    corps.findOne.mockResolvedValue(target);
    corps.find.mockReturnValue({
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValueOnce(names).mockResolvedValueOnce([names[0], target]),
    });
    const excluded = new ObjectId();
    const res = await GET(req("q=atl&exclude=" + excluded));
    expect(corps.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        tickerSymbol: "ATL",
        _id: { $ne: excluded },
        countryOwnerId: { $exists: false },
        $or: expect.any(Array),
      }),
      expect.anything()
    );
    const { results } = await res.json();
    expect(results).toHaveLength(10);
    expect(results[0].ticker).toBe("ATL");
    const second = await GET(req("q=ATL"));
    expect((await second.json()).results).toHaveLength(2);
  });

  it("treats a missing ceoType as a player-run seat (ticket 1105)", async () => {
    const { GET } = await import("./route");
    await GET(req("q=Creek"));
    expect(db.collectionMocks.corporations!.find).toHaveBeenCalledWith(
      expect.objectContaining({
        countryOwnerId: { $exists: false },
        $or: [
          ...PLAYER_RUN_CEO_FILTER.$or,
          {
            ceoType: "npp",
            caretakerCeo: { $exists: false },
            subsidiaryFormalizedAtTurn: { $exists: false },
          },
        ],
        name: { $regex: "Creek", $options: "i" },
      }),
      {
        projection: {
          _id: 1,
          name: 1,
          tickerSymbol: 1,
          countryId: 1,
          ceoType: 1,
          caretakerCeo: 1,
          countryOwnerId: 1,
          ownershipState: 1,
        },
      }
    );
  });

  it("returns a player-run private corp whose ceoType was never stamped", async () => {
    const creekId = new ObjectId();
    db.collectionMocks.corporations!.find.mockReturnValue({
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue([
        {
          _id: creekId,
          name: "Creek Energy",
          tickerSymbol: "CREEK",
          countryId: "US",
          // founding historically omitted ceoType; Mongo equality would miss this
        },
      ]),
    });

    const { GET } = await import("./route");
    const res = await GET(req("q=Creek"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      results: [
        {
          id: creekId.toString(),
          name: "Creek Energy",
          ticker: "CREEK",
          countryId: "US",
          nppRun: false,
        },
      ],
    });
  });

  it("flags genuinely AI-run matches for the auto-resolve flow (#217)", async () => {
    const nppId = new ObjectId();
    db.collectionMocks.corporations!.find.mockReturnValue({
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue([
        {
          _id: nppId,
          name: "Creek Automatons",
          tickerSymbol: "AUTO",
          countryId: "US",
          ceoType: "npp",
        },
      ]),
    });

    const { GET } = await import("./route");
    const res = await GET(req("q=Creek"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      results: [
        {
          id: nppId.toString(),
          name: "Creek Automatons",
          ticker: "AUTO",
          countryId: "US",
          nppRun: true,
        },
      ],
    });
  });

  it("does not flag caretaker-run player corps as AI-run", async () => {
    const caretakerId = new ObjectId();
    db.collectionMocks.corporations!.find.mockReturnValue({
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue([
        {
          _id: caretakerId,
          name: "Creek Caretaker",
          tickerSymbol: "CARE",
          countryId: "US",
          ceoType: "npp",
          caretakerCeo: { displacedCeoId: new ObjectId() },
        },
      ]),
    });

    const { GET } = await import("./route");
    const res = await GET(req("q=Creek"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      results: [
        {
          id: caretakerId.toString(),
          name: "Creek Caretaker",
          ticker: "CARE",
          countryId: "US",
          nppRun: false,
        },
      ],
    });
  });

  it("drops state-owned matches even if they passed the Mongo filter", async () => {
    db.collectionMocks.corporations!.find.mockReturnValue({
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue([
        {
          _id: new ObjectId(),
          name: "Creek State Power",
          tickerSymbol: "CSP",
          countryId: "US",
          countryOwnerId: "US",
          ceoType: "character",
        },
      ]),
    });

    const { GET } = await import("./route");
    const res = await GET(req("q=Creek"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ results: [] });
  });

  it("filters to independent active player-run corps when playerOnly and excludeSubsidiaries are set", async () => {
    const excludeA = new ObjectId();
    const excludeB = new ObjectId();
    const playerId = new ObjectId();
    const nppId = new ObjectId();
    const subId = new ObjectId();
    db.collectionMocks.corporations!.find.mockReturnValue({
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue([
        {
          _id: playerId,
          name: "Creek Holdings",
          tickerSymbol: "CRK",
          countryId: "US",
          ceoType: "character",
          userId: new ObjectId(),
        },
        {
          _id: nppId,
          name: "Creek AI Corp",
          tickerSymbol: "CAI",
          countryId: "US",
          ceoType: "npp",
        },
        {
          _id: subId,
          name: "Creek Sub",
          tickerSymbol: null,
          countryId: "US",
          ceoType: "character",
          userId: new ObjectId(),
          subsidiaryFormalizedAtTurn: 50,
        },
      ]),
    });

    const { GET } = await import("./route");
    const res = await GET(
      req(
        `q=Creek&exclude=${excludeA.toHexString()},${excludeB.toHexString()}&playerOnly=true&excludeSubsidiaries=true`
      )
    );
    expect(res.status).toBe(200);
    expect(db.collectionMocks.corporations!.find).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: { $nin: [excludeA, excludeB] },
        suspended: { $ne: true },
        ceoVacant: { $ne: true },
        subsidiaryFormalizedAtTurn: { $exists: false },
      }),
      expect.any(Object)
    );
    await expect(res.json()).resolves.toEqual({
      results: [
        {
          id: playerId.toString(),
          name: "Creek Holdings",
          ticker: "CRK",
          countryId: "US",
          nppRun: false,
        },
      ],
    });
  });
});

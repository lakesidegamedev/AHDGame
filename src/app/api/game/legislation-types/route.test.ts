import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { GET } from "./route";

const getDbMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/mongodb", () => ({ getDb: getDbMock }));
vi.mock("@/lib/politicalLegislation/estimates", () => ({
  attachPoliticalLegislationEstimates: vi.fn(async (_db, types) => types),
}));

describe("GET /api/game/legislation-types media ownership availability", () => {
  let db: MockDb;

  beforeEach(() => {
    db = createMockDb();
    for (const collection of [
      "gameState",
      "gameConfig",
      "legislationTypes",
      "corporateSectors",
      "bankMoneyMoves",
    ]) {
      db.collection(collection);
    }
    db.collectionMocks.gameState.findOne.mockResolvedValue(null);
    db.collectionMocks.legislationTypes.find.mockReturnValue({
      sort: () => ({
        toArray: async () => [
          {
            _id: "us_media_communications",
            name: "Media and Communications Regulation Act",
            countryScope: "us",
          },
          { _id: "us_income_tax", name: "Income Tax Act", countryScope: "us" },
        ],
      }),
    } as never);
    getDbMock.mockResolvedValue(db);
  });

  it("normalizes Wales to its persisted wls legislation scope", async () => {
    await GET(new Request("http://localhost/api/game/legislation-types?country=wal&nocache=1"));
    expect(db.collectionMocks.legislationTypes.find).toHaveBeenCalledWith(
      expect.objectContaining({ countryScope: "wls" }),
      expect.objectContaining({
        projection: expect.objectContaining({ countryScope: 1, policyOptions: 1 }),
      })
    );
  });

  it("keeps the tax metadata needed to filter legacy laws in the minimal catalog", async () => {
    db.collectionMocks.legislationTypes.find.mockReturnValueOnce({
      sort: () => ({
        toArray: async () => [
          {
            _id: "us_media_communications",
            name: "Media and Communications Regulation Act",
            countryScope: "us",
          },
          {
            _id: "us_income_tax",
            name: "Income Tax Act",
            countryScope: "us",
            taxRateChange: { scope: "federal", taxType: "incomeTax" },
          },
        ],
      }),
    } as never);

    const response = await GET(
      new Request("http://localhost/api/game/legislation-types?country=us&minimal=1&nocache=1")
    );

    expect(db.collectionMocks.legislationTypes.find).toHaveBeenCalledWith(expect.anything(), {
      projection: {
        _id: 1,
        name: 1,
        policyDomain: 1,
        positions: 1,
        "taxRateChange.taxType": 1,
        "taxSlider.taxType": 1,
      },
    });
    expect(await response.json()).toEqual([
      { _id: "us_media_communications", name: "Media and Communications Regulation Act" },
    ]);
  });

  it("keeps existing law choices and avoids market reads when disabled", async () => {
    db.collectionMocks.gameState.findOne.mockResolvedValue({
      _id: "current",
      mediaRegulationSnapshot: {
        enabled: false,
        marketSystemMode: "clearing",
        commandEconomyEnabled: false,
      },
    });

    const response = await GET(
      new Request("http://localhost/api/game/legislation-types?country=us&nocache=1")
    );
    const types = (await response.json()) as Array<{ _id: string }>;

    expect(types.map((type) => type._id)).toContain("us_media_communications");
    expect(db.collectionMocks.corporateSectors.find).not.toHaveBeenCalled();
    expect(db.collectionMocks.gameConfig.findOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.bankMoneyMoves.find).not.toHaveBeenCalled();
    expect(db.collectionMocks.gameState.findOne).toHaveBeenCalledOnce();
  });

  it("hides ownership legislation below measured concentration", async () => {
    db.collectionMocks.gameState.findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 100,
      currentYear: 1991,
      mediaRegulationSnapshot: {
        enabled: true,
        marketSystemMode: "clearing",
        commandEconomyEnabled: false,
      },
    });
    db.collectionMocks.corporateSectors.find.mockReturnValue({ toArray: async () => [] } as never);

    const response = await GET(
      new Request("http://localhost/api/game/legislation-types?country=us&nocache=1")
    );
    const types = (await response.json()) as Array<{ _id: string }>;

    expect(types.map((type) => type._id)).not.toContain("us_media_communications");
    expect(types.map((type) => type._id)).toContain("us_income_tax");
    expect(db.collectionMocks.corporateSectors.find).toHaveBeenCalledOnce();
  });
});

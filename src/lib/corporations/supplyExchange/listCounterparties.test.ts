import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createAsyncIterableCursor, createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: vi.fn(),
}));

let db: MockDb;
const selfCorpId = new ObjectId();
const apexCorpId = new ObjectId();

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("corporateSectors");
  db.collection("corporations");

  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: "ceo-user" },
  } as never);
  const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({
    ok: true,
    corporation: { _id: selfCorpId, userId: "ceo-user" },
  } as never);
  vi.mocked(requireCeo).mockReturnValue(null);
});

describe("listSupplyContractCounterparties", () => {
  it("lists producing counterparties with sell-through and NPP glut hint for buyer role", async () => {
    db.collectionMocks.corporateSectors.find.mockReturnValue(
      createAsyncIterableCursor([
        {
          corporationId: apexCorpId,
          countryId: "US",
          sectorType: "manufacturing",
          outputUnitsByCommodity: { consumer_goods: 900 },
          producedUnits: 900,
          soldUnits: 600,
          sellToRetailPool: true,
        },
      ])
    );
    db.collectionMocks.corporations.find.mockReturnValue(
      createAsyncIterableCursor([
        {
          _id: apexCorpId,
          name: "Apex Goods",
          tickerSymbol: "APEX",
          countryId: "US",
          ceoType: "npp",
        },
      ])
    );

    const { listSupplyContractCounterparties } = await import("./listCounterparties");
    const res = await listSupplyContractCounterparties(
      new Request(
        `http://localhost/api/corporations/${selfCorpId}/supply-agreements?view=counterparties&role=buyer&commodity=consumer_goods`
      ),
      { params: Promise.resolve({ id: selfCorpId.toString() }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.counterparties).toHaveLength(1);
    expect(body.counterparties[0]).toMatchObject({
      corpId: apexCorpId.toString(),
      name: "Apex Goods",
      ticker: "APEX",
      isNpp: true,
      estimatedUnitsPerDay: 900,
      sellToRetailPool: true,
      glutDiscountLikelyAccepted: true,
    });
  });

  it("rejects unknown commodity parameters", async () => {
    const { listSupplyContractCounterparties } = await import("./listCounterparties");
    const res = await listSupplyContractCounterparties(
      new Request(
        `http://localhost/api/corporations/${selfCorpId}/supply-agreements?view=counterparties&commodity=unobtanium`
      ),
      { params: Promise.resolve({ id: selfCorpId.toString() }) }
    );
    expect(res.status).toBe(400);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { PARENT_DIRECTED_PRICING_PROTECTION_TURNS } from "@/lib/constants/sectorStrategyTypes";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/corporations/resolveQuery")>(
    "@/lib/api/corporations/resolveQuery"
  );
  return { ...actual, resolveCorporation: vi.fn() };
});
vi.mock("@/lib/corporations/subsidiaries/authorization", () => ({
  directingParentCorporationId: vi.fn(),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/market/featureFlag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/market/featureFlag")>()),
  getMarketSystemMode: vi.fn().mockResolvedValue("plants"),
}));

let db: MockDb;
const SUB_ID = new ObjectId();
const PARENT_ID = new ObjectId();
const SECTOR_ID = new ObjectId();
const SUB_CEO_USER = new ObjectId();
const PARENT_CEO_USER = new ObjectId();
const CURRENT_TURN = 968;

const subsidiary = {
  _id: SUB_ID,
  name: "Managed Subco",
  countryId: "US",
  type: "real_estate",
  ceoType: "npp",
  userId: SUB_CEO_USER,
  ceoId: new ObjectId(),
  subsidiaryFormalizedAtTurn: 10,
};

const sector = {
  _id: SECTOR_ID,
  corporationId: SUB_ID,
  countryId: "US",
  stateId: "US-WY",
  sectorType: "real_estate",
  pricingMode: "costPlus",
  pricingPosture: 0,
};

async function wire(callerUserId: ObjectId, directingParent: ObjectId | null) {
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: callerUserId.toString() },
  } as never);
  const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({ ok: true, corporation: subsidiary } as never);
  const { directingParentCorporationId } =
    await import("@/lib/corporations/subsidiaries/authorization");
  vi.mocked(directingParentCorporationId).mockResolvedValue(directingParent);
  db.collectionMocks.corporateSectors.findOne.mockResolvedValue(sector);
  db.collectionMocks.corporateSectors.updateOne.mockResolvedValue({ matchedCount: 1 });
  db.collectionMocks.gameState.findOne.mockResolvedValue({
    _id: "current",
    currentTurn: CURRENT_TURN,
  });
}

const params = Promise.resolve({ id: SUB_ID.toString(), sectorId: SECTOR_ID.toString() });
const request = (body: object) =>
  new Request("http://localhost/api/corporations/1/sectors/2/pricing", {
    method: "POST",
    body: JSON.stringify(body),
  });

function sectorSet() {
  return (
    db.collectionMocks.corporateSectors.updateOne.mock.calls[0][1] as {
      $set: Record<string, unknown>;
    }
  ).$set;
}

describe("parent-directed sector pricing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    for (const c of ["corporateSectors", "gameState", "gameConfig"]) db.collection(c);
  });

  it("lets the controlling parent's CEO override pricing and stamps protection turns", async () => {
    await wire(PARENT_CEO_USER, PARENT_ID);
    const { setSectorPricing } = await import("./setSectorPricing");
    const res = await setSectorPricing(request({ pricingPosture: 0, pricingMode: "market" }), {
      params,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { pricingProtectedUntilTurn?: number };
    expect(body.pricingProtectedUntilTurn).toBe(
      CURRENT_TURN + PARENT_DIRECTED_PRICING_PROTECTION_TURNS
    );
    const set = sectorSet();
    expect(set.pricingMode).toBe("market");
    expect(set.pricingPosture).toBe(0);
    expect(set.parentDirectedPricing).toEqual({
      byCorporationId: PARENT_ID,
      byUserId: PARENT_CEO_USER,
      pricingMode: "market",
      pricingPosture: 0,
      atTurn: CURRENT_TURN,
      untilTurn: CURRENT_TURN + PARENT_DIRECTED_PRICING_PROTECTION_TURNS,
    });
  });

  it("supports switching back to automatic market pricing with parent protection", async () => {
    await wire(PARENT_CEO_USER, PARENT_ID);
    const { setSectorPricing } = await import("./setSectorPricing");
    const res = await setSectorPricing(
      request({ pricingPosture: null, pricingMode: "market", autoPricingStance: "balanced" }),
      { params }
    );
    expect(res.status).toBe(200);
    expect(sectorSet().parentDirectedPricing).toEqual({
      byCorporationId: PARENT_ID,
      byUserId: PARENT_CEO_USER,
      pricingMode: "market",
      pricingPosture: null,
      atTurn: CURRENT_TURN,
      untilTurn: CURRENT_TURN + PARENT_DIRECTED_PRICING_PROTECTION_TURNS,
    });
  });

  it("refuses a shareholder that does not control the subsidiary", async () => {
    await wire(new ObjectId(), null);
    const { setSectorPricing } = await import("./setSectorPricing");
    const res = await setSectorPricing(request({ pricingPosture: 0, pricingMode: "market" }), {
      params,
    });
    expect(res.status).toBe(403);
    expect(db.collectionMocks.corporateSectors.findOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
  });

  it("keeps the subsidiary's own CEO path unstamped", async () => {
    await wire(SUB_CEO_USER, PARENT_ID);
    const { setSectorPricing } = await import("./setSectorPricing");
    const res = await setSectorPricing(request({ pricingPosture: 0.1, pricingMode: "market" }), {
      params,
    });
    expect(res.status).toBe(200);
    const { directingParentCorporationId } =
      await import("@/lib/corporations/subsidiaries/authorization");
    expect(directingParentCorporationId).not.toHaveBeenCalled();
    expect(sectorSet().parentDirectedPricing).toBeUndefined();
  });
});

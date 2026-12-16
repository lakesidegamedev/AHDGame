import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bulkSetSectorOperations } from "./bulkSetSectorOperations";

const mock = vi.hoisted(() => ({
  findSites: vi.fn(),
  abandon: vi.fn(),
  bankImpact: vi.fn(),
  requireCeo: vi.fn(),
  quote: vi.fn(),
  retool: vi.fn(),
  corporation: { _id: undefined as unknown, liquidCapital: 10_000 },
}));

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn().mockResolvedValue({}) }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: vi.fn().mockResolvedValue({ ok: true, user: { userId: "ceo" } }),
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn().mockResolvedValue({ ok: true, corporation: mock.corporation }),
  requireCeo: mock.requireCeo,
}));
vi.mock("@/lib/api/corporations/requireSpendableCash", () => ({
  requireSpendableCorporateCash: vi.fn().mockReturnValue(null),
}));
vi.mock("@/lib/api/rateLimit", () => ({ checkRateLimit: vi.fn().mockReturnValue({ ok: true }) }));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/db/repositories/corporateSectors", () => ({
  corporateSectorsCollection: () => ({ find: mock.findSites }),
}));
vi.mock("@/lib/db/repositories/corporations", () => ({
  corporationsCollection: () => ({
    findOne: vi.fn().mockResolvedValue(mock.corporation),
  }),
}));
vi.mock("@/lib/db/repositories/states", () => ({
  statesCollection: () => ({
    find: () => ({
      project: () => ({
        toArray: async () => [{ _id: "TX", name: "Texas" }],
      }),
    }),
  }),
}));
vi.mock("@/lib/db/repositories/gameState", () => ({
  gameStateCollection: () => ({ findOne: async () => ({ currentTurn: 10 }) }),
}));
vi.mock("@/lib/market/featureFlag", () => ({
  getMarketSystemModeForDb: async () => "plants",
  marketAtLeast: () => true,
}));
vi.mock("@/lib/currency/corporationCapital", () => ({
  getCorpFxRate: async () => 1,
  anchorToCorpLiquidCapital: (amount: number) => amount,
}));
vi.mock("@/lib/banking/capacityAllocation", () => ({
  bulkAbandonBankImpact: mock.bankImpact,
}));
vi.mock("./turnGuard", () => ({ rejectWhileTurnProcessing: async () => null }));
vi.mock("./abandonSector", () => ({ abandonOwnedSector: mock.abandon }));
vi.mock("./quoteSectorRetool", () => ({ quoteSectorRetool: mock.quote }));
vi.mock("./setSectorStrategy", () => ({ retoolOwnedSector: mock.retool }));

const siteId = new ObjectId();
const blockedId = new ObjectId();
const site = {
  _id: siteId,
  displayName: "Austin branch",
  stateId: "TX",
  sectorType: "financial",
  capitalStock: 5,
  buildQueue: [],
};
const blocked = {
  ...site,
  _id: blockedId,
  displayName: "Mortgaged branch",
  constructionFinancing: { status: "active", escrowLocal: 50 },
};

function request(body: object) {
  return bulkSetSectorOperations(
    new Request("http://local/bulk", { method: "POST", body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: "1" }) }
  );
}

describe("CEO bulk site actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.corporation._id = new ObjectId();
    mock.findSites.mockReturnValue({ toArray: async () => [site, blocked] });
    mock.requireCeo.mockReturnValue(null);
    mock.bankImpact.mockResolvedValue({
      ceilingBefore: 100,
      ceilingAfter: 30,
      lastFinancialSector: false,
      deposits: 50,
    });
    mock.abandon.mockResolvedValue(NextResponse.json({ success: true }));
    mock.retool.mockResolvedValue(NextResponse.json({ success: true }));
    mock.quote.mockResolvedValue({ ok: true, quote: { retoolCost: 25 }, corpFxRate: 1 });
  });

  it("reviews each site and applies the ready sites with one confirmation", async () => {
    const body = { action: "abandon", sectorIds: [siteId, blockedId, siteId] };
    const preview = await (await request(body)).json();

    expect(preview.rows).toMatchObject([
      { name: "Austin branch", region: "Texas", status: "ready", hasBuiltCapacity: true },
      { name: "Mortgaged branch", status: "blocked" },
    ]);
    expect(preview.bankImpact).toMatchObject({ ceilingBefore: 100, ceilingAfter: 30 });
    expect(mock.bankImpact).toHaveBeenCalledWith({}, mock.corporation, [site]);
    expect(mock.abandon).not.toHaveBeenCalled();

    const applied = await (await request({ ...body, confirmation: preview.confirmation })).json();
    expect(applied.rows.map((row: { status: string }) => row.status)).toEqual([
      "applied",
      "blocked",
    ]);
    expect(mock.abandon).toHaveBeenCalledExactlyOnceWith({}, mock.corporation, siteId);
  });

  it("requires a fresh confirmation if the bank impact changes", async () => {
    const body = { action: "abandon", sectorIds: [siteId] };
    const preview = await (await request(body)).json();
    mock.bankImpact.mockResolvedValue({ ceilingBefore: 100, ceilingAfter: 0 });

    const response = await request({ ...body, confirmation: preview.confirmation });
    expect(response.status).toBe(409);
    expect(mock.abandon).not.toHaveBeenCalled();
  });

  it("passes the reviewed retool price to the existing retool operation", async () => {
    const body = { action: "strategy", sectorIds: [siteId], strategyId: "standard" };
    const preview = await (await request(body)).json();
    expect(preview.rows[0]).toMatchObject({ status: "ready", retoolCostLocal: 25 });
    expect(mock.retool).not.toHaveBeenCalled();

    const response = await request({ ...body, confirmation: preview.confirmation });
    expect(response.status).toBe(200);
    expect(mock.retool).toHaveBeenCalledExactlyOnceWith(
      {},
      mock.corporation,
      siteId,
      "standard",
      undefined,
      25
    );
  });

  it("refuses a request from a non-CEO before reading any selected sites", async () => {
    mock.requireCeo.mockReturnValue(NextResponse.json({}, { status: 403 }));
    const response = await request({ action: "abandon", sectorIds: [siteId] });
    expect(response.status).toBe(403);
    expect(mock.findSites).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuth: vi.fn() }));
vi.mock("@/lib/gameState", () => ({ getGameStateCore: vi.fn() }));

const { getDb } = await import("@/lib/mongodb");
const { requireAuth } = await import("@/lib/api/requireAuth");
const { getGameStateCore } = await import("@/lib/gameState");

const ROUTE = "@/app/api/corporations/[id]/defence-contracts/[contractId]/route";

const CORP_ID = new ObjectId();
const CONTRACT_ID = new ObjectId();
const CEO_USER_ID = new ObjectId();
const SECTOR_ID = new ObjectId();

function req(body: unknown) {
  return new Request("http://localhost/api/corporations/x/defence-contracts/y", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const params = {
  params: Promise.resolve({ id: CORP_ID.toString(), contractId: CONTRACT_ID.toString() }),
};

describe("POST corporations/[id]/defence-contracts/[contractId]", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { userId: CEO_USER_ID, isAdmin: false },
    } as never);

    vi.mocked(getGameStateCore).mockResolvedValue({
      currentTurn: 5,
      preset: "1953-default",
    } as never);

    db.collection("corporations");
    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: CORP_ID,
      sequentialId: 453,
      userId: CEO_USER_ID,
      name: "Lockmartin",
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    db.collection("federalBudget").findOne.mockResolvedValue({
      countryId: "US",
      currencyCode: "USD",
    });
    db.collection("defenceContracts");
    db.collectionMocks.defenceContracts.findOne.mockResolvedValue({
      _id: CONTRACT_ID,
      corporationId: CORP_ID,
      countryId: "US",
      component: "ground",
      sectorId: SECTOR_ID,
      status: "pending",
    });
    // Accepting now asks the SAME fill question the minister's award and the delivery sweep
    // ask, so a CEO cannot accept an order onto a plant that has been re-tooled off it.
    db.collection("corporateSectors");
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: SECTOR_ID,
      corporationId: CORP_ID,
      sectorType: "defense",
      strategyId: "heavy_armor",
      countryId: "US",
      revenue: 10_000_000,
    });
    db.collectionMocks.defenceContracts.updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    } as never);
  });

  // Corp pages address /api/corporations/[id] by sequentialId (Lockheed is 453).
  // Parsing that param as ObjectId is what surfaces "Invalid id" on Accept.
  it("accepts a pending offer when the corporation is addressed by sequentialId", async () => {
    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "accept" }), {
      params: Promise.resolve({ id: "453", contractId: CONTRACT_ID.toString() }),
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ success: true, status: "active" });
    const [filter] = db.collectionMocks.defenceContracts.findOne.mock.calls[0];
    expect(filter).toMatchObject({ _id: CONTRACT_ID, corporationId: CORP_ID });
  });

  it("accepts a pending offer, making it active", async () => {
    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "accept" }), params);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ success: true, status: "active" });
    const [filter, update] = db.collectionMocks.defenceContracts.updateOne.mock.calls[0];
    // Guarded on `pending`, so a double-click or a race with the minister's cancel resolves
    // to one winner rather than reviving a withdrawn order.
    expect(filter).toMatchObject({ status: "pending" });
    expect((update as { $set: { status: string } }).$set.status).toBe("active");
  });

  it("declines a pending offer", async () => {
    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "decline" }), params);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ status: "declined" });
    const [, update] = db.collectionMocks.defenceContracts.updateOne.mock.calls[0];
    expect((update as { $set: { status: string } }).$set.status).toBe("declined");
  });

  // The supplier's lever is theirs alone — a government cannot answer on their behalf, and
  // no other player can answer for them.
  it("refuses someone who is not the CEO", async () => {
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { userId: new ObjectId(), isAdmin: false },
    } as never);

    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "accept" }), params);

    expect(res.status).toBe(403);
    expect(db.collectionMocks.defenceContracts.updateOne).not.toHaveBeenCalled();
  });

  // Without the corporation scope on the lookup, any CEO could answer another corp's offer
  // by pasting its contract id.
  it("refuses a contract belonging to another corporation", async () => {
    db.collectionMocks.defenceContracts.findOne.mockResolvedValue(null);

    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "accept" }), params);

    expect(res.status).toBe(404);
    const [filter] = db.collectionMocks.defenceContracts.findOne.mock.calls[0];
    expect(filter).toMatchObject({ corporationId: CORP_ID });
    expect(db.collectionMocks.defenceContracts.updateOne).not.toHaveBeenCalled();
  });

  it("409s on an offer that is no longer pending", async () => {
    db.collectionMocks.defenceContracts.findOne.mockResolvedValue({
      _id: CONTRACT_ID,
      corporationId: CORP_ID,
      status: "active",
    });

    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "accept" }), params);

    expect(res.status).toBe(409);
    expect(db.collectionMocks.defenceContracts.updateOne).not.toHaveBeenCalled();
  });

  // The read said pending but the guarded write lost — the minister cancelled in between.
  it("409s when the guarded write loses the race", async () => {
    db.collectionMocks.defenceContracts.updateOne.mockResolvedValue({
      matchedCount: 0,
      modifiedCount: 0,
    } as never);

    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "accept" }), params);

    expect(res.status).toBe(409);
  });

  // Kill switch: accepting turns a pending offer into a billing order, so it is frozen. The
  // pending offer is left untouched - the freeze does not withdraw it.
  it("refuses to accept while defence procurement is frozen", async () => {
    db.collection("gameState");
    db.collectionMocks.gameState.findOne.mockResolvedValue({
      _id: "current",
      defenceProcurementPaused: true,
    });

    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "accept" }), params);

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/frozen/i);
    expect(db.collectionMocks.defenceContracts.updateOne).not.toHaveBeenCalled();
  });

  // Declining only clears the board, so a CEO can still walk away from an offer while frozen.
  it("still lets a CEO decline while defence procurement is frozen", async () => {
    db.collection("gameState");
    db.collectionMocks.gameState.findOne.mockResolvedValue({
      _id: "current",
      defenceProcurementPaused: true,
    });

    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "decline" }), params);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ status: "declined" });
  });

  it("rejects an action that is neither accept nor decline", async () => {
    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "renegotiate" }), params);

    expect(res.status).toBe(400);
    expect(db.collectionMocks.defenceContracts.updateOne).not.toHaveBeenCalled();
  });

  it("404s for a corporation that does not exist", async () => {
    db.collectionMocks.corporations.findOne.mockResolvedValue(null);

    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "accept" }), params);

    expect(res.status).toBe(404);
  });

  it("lets an admin answer on a corporation's behalf", async () => {
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { userId: new ObjectId(), isAdmin: true },
    } as never);

    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "accept" }), params);

    expect(res.status).toBe(200);
  });

  // Awardable must mean deliverable, from BOTH ends. A CEO who re-tools between the offer and
  // the click must not be able to accept an order the sweep will refuse forever: accepting it
  // would hold the country's appropriation committed against materiel that can never arrive.
  it("refuses to accept onto a plant re-tooled off the contracted component", async () => {
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: SECTOR_ID,
      corporationId: CORP_ID,
      sectorType: "defense",
      strategyId: "naval_systems",
      countryId: "US",
      revenue: 10_000_000,
    });
    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "accept" }), params);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(
      "This plant's current production line does not supply the component this order requires."
    );
    expect(db.collectionMocks.defenceContracts.updateOne).not.toHaveBeenCalled();
  });

  // Declining is not a new obligation, so it must never be blocked by an eligibility problem.
  // A CEO has to be able to clear a dead offer off their board.
  it("still lets a CEO decline an offer its plant can no longer fill", async () => {
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue(null);
    const { POST } = await import(ROUTE);
    const res = await POST(req({ action: "decline" }), params);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ status: "declined" });
  });
});

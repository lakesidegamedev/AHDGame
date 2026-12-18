import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { assertMergerClearance } from "@/lib/corporations/mergerReview/gate";
import type { MergerReview } from "@/lib/db/types/mergerReview";
import { runHostileTakeover } from "./hostileTakeover";
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/mechanicalLaws/guards", () => ({
  assertForeignControlAllowed: vi.fn().mockResolvedValue(null),
  assertSubsidiaryWithinCap: vi.fn().mockResolvedValue(null),
  wouldGainControl: vi.fn().mockReturnValue(false),
}));
vi.mock("../acquisitions/referenceValuation", () => ({
  referenceValuation: vi.fn().mockResolvedValue({ minimumPriceAnchor: 0, portfolioAnchor: 0 }),
}));
vi.mock("@/lib/corporations/operatingReserveGuard", () => ({
  checkCorpPurchaseReserve: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock("@/lib/currency/featureFlag", () => ({ isForexEnabled: vi.fn().mockResolvedValue(false) }));
vi.mock("@/lib/corporations/mergerReview/gate", () => ({
  assertMergerClearance: vi.fn().mockResolvedValue({ ok: true }),
  acquisitionsBarredByDivestiture: () => null,
}));
function fixture() {
  const f = createTransactionalMemoryDb();
  const userId = new ObjectId();
  const parentId = new ObjectId(),
    targetId = new ObjectId(),
    ceoId = new ObjectId(),
    holderId = new ObjectId();
  f.memory.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
  f.memory.seed("exchangeRates", [{ _id: "US", currencyCode: "USD", rate: 1 }]);
  f.memory.seed("corporations", [
    {
      _id: parentId,
      sequentialId: 2,
      userId,
      name: "Synthetic acquirer",
      countryId: "US",
      headquartersState: "TX",
      liquidCurrencyCode: "USD",
      liquidCapital: 10000,
      ceoId,
      ceoType: "player",
      totalShares: 100,
      sharePrice: 10,
      publicFloat: 0,
      shareholders: [{ characterId: ceoId, shares: 100 }],
    },
    {
      _id: targetId,
      sequentialId: 1,
      userId,
      name: "Synthetic target",
      countryId: "US",
      headquartersState: "TX",
      liquidCurrencyCode: "USD",
      liquidCapital: 1000,
      ceoId,
      ceoType: "player",
      totalShares: 100,
      sharePrice: 10,
      publicFloat: 0,
      shareholders: [
        { corporationId: parentId, shares: 90 },
        { characterId: holderId, shares: 10 },
      ],
    },
  ]);
  f.memory.seed("characters", [
    { _id: ceoId, cashOnHand: 0, countryId: "US" },
    { _id: holderId, cashOnHand: 0, countryId: "US" },
  ]);
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: userId.toHexString(), activeCharacterId: ceoId.toHexString() },
  } as never);
  const request = () =>
    new Request("http://localhost/api/corporations/1/hostile-takeover", {
      method: "POST",
      body: JSON.stringify({
        parentCorporationId: parentId.toHexString(),
        overrideOperatingReserve: true,
      }),
    });
  return { ...f, parentId, targetId, holderId, request };
}
beforeEach(() => vi.clearAllMocks());
it.each([false, true])(
  "rolls back minority payouts and the acquirer refund when the final target deletion fails, afterWrite=%s",
  async (afterWrite) => {
    const f = fixture();
    const fault = withInjectedCrash(f.memory, {
      collection: "corporations",
      op: "deleteOne",
      onCall: 1,
      afterWrite,
    });
    vi.mocked(getDb).mockResolvedValue(fault.db);
    const response = await runHostileTakeover(f.request(), {
      params: Promise.resolve({ id: "1" }),
    });
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(500);
    expect(fault.crashed).toBe(true);
    expect(f.memory.collection("corporations").docs).toHaveLength(2);
    expect(
      (await f.db.collection("corporations").findOne({ _id: f.parentId }))!.liquidCapital
    ).toBe(10000);
    expect((await f.db.collection("characters").findOne({ _id: f.holderId }))!.cashOnHand).toBe(0);
    vi.mocked(getDb).mockResolvedValue(f.db);
    const retry = await runHostileTakeover(f.request(), { params: Promise.resolve({ id: "1" }) });
    expect(await retry.json()).toMatchObject({ success: true });
    const parent = await f.db.collection("corporations").findOne({ _id: f.parentId });
    const holder = await f.db.collection("characters").findOne({ _id: f.holderId });
    expect(Number(parent!.liquidCapital) + Number(holder!.cashOnHand)).toBe(11000);
    expect(f.memory.collection("corporations").docs).toHaveLength(1);
  }
);

it("refuses a restricted host site before the takeover transfers money or property", async () => {
  const f = fixture();
  f.memory.seed("states", [{ _id: "CA", countryId: "US" }]);
  const siteId = new ObjectId();
  f.memory.seed("corporateSectors", [
    {
      _id: siteId,
      corporationId: f.targetId,
      stateId: "CA",
      countryId: "US",
      sectorType: "energy",
    },
  ]);
  const { foreignOperationsRestrictionId } =
    await import("@/lib/corporations/foreignOperations/store");
  f.memory.seed("foreignOperationsRestrictions", [
    {
      _id: foreignOperationsRestrictionId("US", "energy", f.parentId),
      hostCountryId: "US",
      corporationId: f.parentId,
      sectorType: "energy",
      createdBy: new ObjectId(),
      createdTurn: 1,
    },
  ]);
  vi.mocked(getDb).mockResolvedValue(f.db);
  const response = await runHostileTakeover(f.request(), { params: Promise.resolve({ id: "1" }) });
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(403);
  expect((await f.db.collection("corporations").findOne({ _id: f.parentId }))!.liquidCapital).toBe(
    10000
  );
  expect(
    (await f.db.collection("corporateSectors").findOne({ _id: siteId }))!.corporationId
  ).toEqual(f.targetId);
});

it("persists a new referral while refusing to execute the takeover", async () => {
  const f = fixture();
  vi.mocked(getDb).mockResolvedValue(f.db);
  const review = {
    _id: new ObjectId(),
    acquirerCorporationId: f.parentId,
    targetCorporationId: f.targetId,
    status: "pending",
  } satisfies Partial<MergerReview>;
  vi.mocked(assertMergerClearance).mockImplementationOnce(async (db) => {
    await db.collection("mergerReviews").insertOne(review);
    return {
      ok: false,
      status: 409,
      error: "Referred for review",
      review: review as MergerReview,
      referred: true,
    };
  });

  const response = await runHostileTakeover(f.request(), { params: Promise.resolve({ id: "1" }) });
  expect(response.status).toBe(409);
  expect(f.memory.collection("mergerReviews").docs).toEqual([review]);
  expect(f.memory.collection("corporations").docs.map((corp) => corp.liquidCapital)).toEqual([
    10000, 1000,
  ]);
  expect(f.memory.collection("characters").docs.map((character) => character.cashOnHand)).toEqual([
    0, 0,
  ]);
});

const PENDING_MERGE_TRANSITION = (fromCorpId: string, toCorpId: string) => ({
  id: "597b9a8f-0726-4a5a-9964-419519104e28",
  kind: "merge" as const,
  fromCorpId,
  toCorpId,
  fromName: "Synthetic target",
  toName: "Synthetic acquirer",
  dealMode: "cash" as const,
  twoBanks: false,
  startedTurn: 10,
  endsTurn: 34,
  totalTurns: 24,
  marginPenaltyPts: -10,
  upfrontFeeAnchor: 1000,
  buyoutPaidAnchor: 0,
  advisoryPerTurnAnchor: 10,
});

it("refuses a hostile takeover while the parent has a timed group merger in flight", async () => {
  const f = fixture();
  await f.memory.collection("corporations").updateOne(
    { _id: f.parentId },
    {
      $set: {
        pendingGroupTransitions: [
          PENDING_MERGE_TRANSITION(f.targetId.toHexString(), f.parentId.toHexString()),
        ],
      },
    }
  );
  vi.mocked(getDb).mockResolvedValue(f.db);
  const response = await runHostileTakeover(f.request(), { params: Promise.resolve({ id: "1" }) });
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(409);
  expect((await response.json()).error).toBe(
    "One of these corporations already has a merger or sector transfer in progress."
  );
  expect(f.memory.collection("corporations").docs).toHaveLength(2);
  expect((await f.db.collection("corporations").findOne({ _id: f.parentId }))!.liquidCapital).toBe(
    10000
  );
  expect((await f.db.collection("characters").findOne({ _id: f.holderId }))!.cashOnHand).toBe(0);
});

it("refuses a hostile takeover when another corporation holds a transition covering the parent", async () => {
  const f = fixture();
  await f.memory.collection("corporations").insertOne({
    _id: new ObjectId(),
    sequentialId: 3,
    userId: new ObjectId(),
    name: "Synthetic group parent",
    countryId: "US",
    headquartersState: "TX",
    liquidCurrencyCode: "USD",
    liquidCapital: 0,
    totalShares: 100,
    sharePrice: 1,
    publicFloat: 0,
    shareholders: [],
    pendingGroupTransitions: [
      PENDING_MERGE_TRANSITION(f.parentId.toHexString(), "6b114f2f0ee304cd1ab888ef"),
    ],
  });
  vi.mocked(getDb).mockResolvedValue(f.db);
  const response = await runHostileTakeover(f.request(), { params: Promise.resolve({ id: "1" }) });
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(409);
  expect(f.memory.collection("corporations").docs).toHaveLength(3);
});

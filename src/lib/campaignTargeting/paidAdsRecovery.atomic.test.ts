import { it, expect, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { purchaseStandingAds } from "./standingCommands";
import { AD_ACTION_COST } from "./rules";
vi.mock("@/lib/time/gameTime", () => ({ getGameTime: async () => ({ currentTurn: 10 }) }));
vi.mock("./regions", () => ({
  assertStandingAdRegion: async () => [{ _id: "CA", name: "California" }],
}));
vi.mock("./adQuote", () => ({
  quoteAdAudience: async (
    _db: unknown,
    _country: unknown,
    _state: unknown,
    _policies: unknown,
    _ads: unknown,
    revision: number
  ) => ({
    currentTurn: 10,
    revision,
    forex: false,
    rate: 1,
    maxCount: 10,
    targets: [{ dimension: "race", bucket: "white", cost: 100, maxCount: 10 }],
  }),
}));
it("rolls back a landed manager-funded ad and rejects a competing stale quote without another charge", async () => {
  const f = createTransactionalMemoryDb();
  const owner = {
    _id: new ObjectId(),
    countryId: "US",
    actions: 100,
    funds: 1000,
    targetedAds: [],
    targetedAdsRevision: 0,
  } as unknown as Character;
  const payer = { ...owner, _id: new ObjectId() };
  f.memory.seed("characters", [{ ...owner }, { ...payer }]);
  const request = {
    stateId: "CA",
    dimension: "race" as const,
    bucket: "white",
    count: 1,
    quote: { turn: 10, cost: 100, revision: 0 },
  };
  const run = (db = f.db) => purchaseStandingAds(db, owner, payer, request);
  const crash = withInjectedCrash(f.memory, {
    collection: "characters",
    op: "updateOne",
    onCall: 1,
    afterWrite: true,
    matches: (args) => String((args[0] as { _id: unknown })._id) === String(owner._id),
  });
  await expect(run(crash.db)).rejects.toThrow();
  expect((await f.db.collection("characters").findOne({ _id: payer._id }))?.funds).toBe(1000);
  expect((await f.db.collection("characters").findOne({ _id: owner._id }))?.targetedAds).toEqual(
    []
  );
  const results = await Promise.allSettled([run(), run()]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const account = await f.db.collection("characters").findOne({ _id: payer._id });
  expect(account?.funds).toBe(900);
  expect(account?.actions).toBe(100 - AD_ACTION_COST);
  const effect = await f.db.collection("characters").findOne({ _id: owner._id });
  expect(effect?.targetedAdsRevision).toBe(1);
  expect(effect?.targetedAds).toHaveLength(1);
});

it("funds an order from current actions when the signed-in snapshot is stale", async () => {
  const f = createTransactionalMemoryDb();
  const payer = { _id: new ObjectId(), countryId: "US", actions: 0, funds: 1000 } as Character;
  f.memory.seed("characters", [{ ...payer, actions: 1 }]);
  f.memory.seed("gameConfig", [{ _id: "default", politicalMediaMarketEnabled: true }]);
  const request = {
    stateId: "CA",
    dimension: "race" as const,
    bucket: "white",
    count: 1,
    quote: { turn: 10, cost: 100, revision: 0 },
  };
  expect(await purchaseStandingAds(f.db, payer, payer, request)).toMatchObject({ pending: true });
  await expect(purchaseStandingAds(f.db, payer, payer, request)).rejects.toThrow("needs 1 action.");
  expect(await f.db.collection("characters").findOne({ _id: payer._id })).toMatchObject({
    actions: 0,
    funds: 900,
  });
});

it.each([true, false])(
  "spends only eligible campaign resources with market enabled=%s",
  async (market) => {
    const f = createTransactionalMemoryDb();
    const payer = { _id: new ObjectId(), countryId: "US", actions: 0, funds: 0 } as Character;
    const campaignId = new ObjectId(),
      electionId = new ObjectId();
    f.memory.seed("characters", [{ ...payer }]);
    f.memory.seed("gameConfig", [{ _id: "default", politicalMediaMarketEnabled: market }]);
    f.memory.seed("campaigns", [
      { _id: campaignId, candidateId: payer._id, electionId, funds: 300, actions: 2 },
    ]);
    f.memory.seed("electionCandidates", [
      { _id: new ObjectId(), characterId: payer._id, electionId, status: "active" },
    ]);
    f.memory.seed("elections", [
      {
        _id: electionId,
        countryId: "US",
        electionType: "president",
        state: "US",
        status: "active",
        endTurn: 12,
      },
    ]);
    const request = {
      fundingCampaignId: campaignId.toString(),
      stateId: "CA",
      dimension: "race" as const,
      bucket: "white",
      count: 1,
      quote: { turn: 10, cost: 100, revision: 0 },
    };
    await expect(
      purchaseStandingAds(f.db, payer, payer, {
        ...request,
        fundingCampaignId: new ObjectId().toString(),
      })
    ).rejects.toThrow("cannot fund");
    const result = await purchaseStandingAds(f.db, payer, payer, request);
    const campaign = () => f.db.collection("campaigns").findOne({ _id: campaignId });
    expect(await campaign()).toMatchObject({ actions: 1, funds: 200 });
    if (market && "orderId" in result && result.orderId) {
      const { savePoliticalMediaSettlementPlan, settlePoliticalMediaOrder } =
        await import("@/lib/politicalMedia/journal");
      await savePoliticalMediaSettlementPlan(f.db, result.orderId, {
        plannedTurn: 11,
        deliveredAnchor: 0,
        unfilledAnchor: 100,
        deliveredUnits: 0,
        sellers: [],
      });
      await settlePoliticalMediaOrder(f.db, result.orderId, 11);
      expect(await campaign()).toMatchObject({ actions: 1, funds: 300 });
    } else expect(market).toBe(false);
    expect(await f.db.collection("characters").findOne({ _id: payer._id })).toMatchObject({
      actions: 0,
      funds: 0,
    });
    await f.db.collection("elections").updateOne({ _id: electionId }, { $set: { endTurn: 10 } });
    await expect(
      purchaseStandingAds(f.db, payer, payer, {
        ...request,
        quote: { ...request.quote, revision: market ? 0 : 1 },
      })
    ).rejects.toThrow("cannot fund");
  }
);

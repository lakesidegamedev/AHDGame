import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { getGdpBaseline } from "@/lib/utils/fundGeneration";
import { USE_GROWTH_INCREMENT } from "@/lib/stats/statsConstants";
import { fundraiseYieldAnchor } from "@/lib/actions/rules";

vi.mock("@/lib/gameState", () => ({
  getGameState: vi.fn().mockResolvedValue({ currentTurn: 7, preset: undefined }),
}));
vi.mock("@/lib/currency/featureFlag", () => ({
  isForexEnabled: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/lib/achievements/triggers", () => ({
  checkActionAchievements: vi.fn().mockResolvedValue(undefined),
  checkFundsAchievements: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAuditBulk: vi.fn() }));
vi.mock("@/lib/campaigns/nationalGdpBasis", async () => {
  const { gdpBaselinePerCapita } = await import("@/lib/campaigns/rules/gdpBaseline");
  const { getGameState } = await import("@/lib/gameState");
  return {
    loadNationalGdpPerCapita: vi.fn(async (_db: unknown, countryId: string) =>
      gdpBaselinePerCapita(countryId, (await getGameState())?.preset)
    ),
  };
});
vi.mock("@/lib/mediaEditorial/slant", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/mediaEditorial/slant")>();
  return {
    ...actual,
    loadStateSlant: vi.fn().mockResolvedValue({ economic: 0, social: 0, strength: 1 }),
  };
});

import { executeCharacterAction } from "./executeAction";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { checkActionAchievements, checkFundsAchievements } from "@/lib/achievements/triggers";
import { recordAuditBulk } from "@/lib/audit/recordAudit";
import { loadStateSlant } from "@/lib/mediaEditorial/slant";

function wrapDb(raw: ReturnType<typeof createInMemoryDb>) {
  let findOneAndUpdateSpy: ReturnType<typeof vi.fn> | undefined;
  let insertManySpy: ReturnType<typeof vi.fn> | undefined;
  const wrapped = {
    collection: (name: string) => {
      const col = raw.collection(name);
      if (name === "characters") {
        findOneAndUpdateSpy ??= vi.fn(col.findOneAndUpdate.bind(col));
        return Object.assign(Object.create(col), { findOneAndUpdate: findOneAndUpdateSpy });
      }
      if (name === "actionLogs") {
        insertManySpy ??= vi.fn(col.insertMany.bind(col));
        return Object.assign(Object.create(col), { insertMany: insertManySpy });
      }
      return col;
    },
  } as unknown as Db;
  return {
    db: wrapped,
    getFindOneAndUpdateSpy: () => findOneAndUpdateSpy,
    getInsertManySpy: () => insertManySpy,
  };
}

async function seedWorld(
  raw: ReturnType<typeof createInMemoryDb>,
  character: Character,
  options?: { mediaEditorialEnabled?: boolean; countryId?: string }
) {
  const countryId = options?.countryId ?? character.countryId ?? "US";
  await raw.collection("characters").insertOne({ ...character } as never);
  await raw.collection("gameConfig").insertOne({
    _id: "default",
    mediaEditorialEnabled: options?.mediaEditorialEnabled ?? false,
    politicalMediaMarketEnabled: false,
  } as never);
  await raw.collection("states").insertOne({
    _id: character.homeState,
    name: "Test State",
    countryId,
    gdp: getGdpBaseline(countryId),
    population: 1_000_000,
  } as never);
}

function makeCharacter(overrides: Partial<Character> = {}): Character {
  return {
    _id: new ObjectId(),
    name: "Batch Tester",
    countryId: "US",
    homeState: "US-NY",
    party: "6",
    actions: 50,
    funds: 10_000_000,
    cashOnHand: 500_000,
    donorBaseLevel: 5,
    favorability: 20,
    infamy: 10,
    politicalInfluence: 10,
    stats: { charisma: 5.5, intellect: 5.5, fundraising: 5.5, debate: 5, energy: 5 },
    policies: { economic: 0, social: 0 },
    ...overrides,
  } as unknown as Character;
}

describe("executeCharacterAction batched atomic writes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isForexEnabled).mockResolvedValue(false);
    vi.mocked(loadStateSlant).mockResolvedValue({ economic: 0, social: 0, strength: 1 });
  });

  afterEach(() => vi.restoreAllMocks());

  it("keeps single actions on the direct unguarded path with one write", async () => {
    const raw = createInMemoryDb();
    const character = makeCharacter({ politicalInfluence: 10 });
    await seedWorld(raw, character);
    const { db, getFindOneAndUpdateSpy } = wrapDb(raw);

    const res = await executeCharacterAction(db, {
      character,
      characterQuery: { _id: character._id },
      actionType: "campaign",
      count: 1,
      actor: { userId: new ObjectId(), username: "solo" },
    });

    expect(res.ok).toBe(true);
    const spy = getFindOneAndUpdateSpy()!;
    expect(spy).toHaveBeenCalledTimes(1);
    const filter = spy.mock.calls[0]![0] as Record<string, unknown>;
    expect("politicalInfluence" in filter).toBe(false);
    expect(checkActionAchievements).toHaveBeenCalledTimes(1);
    expect(checkFundsAchievements).toHaveBeenCalledTimes(1);
  });

  it("collapses a 10x fundraise batch with forex into one atomic write", async () => {
    vi.mocked(isForexEnabled).mockResolvedValue(true);
    const raw = createInMemoryDb();
    const character = makeCharacter({
      countryId: "NG",
      homeState: "NG-SW",
      actions: 30,
      funds: 0,
      currencyBalances: { campaign: 1_000_000, personal: {} },
    } as unknown as Partial<Character>);
    await seedWorld(raw, character, { countryId: "NG" });
    const { db, getFindOneAndUpdateSpy, getInsertManySpy } = wrapDb(raw);
    const userId = new ObjectId();

    const res = await executeCharacterAction(db, {
      character,
      characterQuery: { _id: character._id },
      actionType: "fundraise",
      count: 10,
      actor: { userId, username: "raiser" },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(getFindOneAndUpdateSpy()).toHaveBeenCalledTimes(1);
    expect(getInsertManySpy()).toHaveBeenCalledTimes(1);
    const singleYieldAnchor = fundraiseYieldAnchor(
      {
        donorBaseLevel: character.donorBaseLevel,
        politicalInfluence: character.politicalInfluence,
        fundraising: character.stats?.fundraising,
      },
      1
    );
    const expectedCampaignLocal = 1_000_000 + singleYieldAnchor * 1550 * 10;
    const stored = await raw.collection("characters").findOne({ _id: character._id });
    expect(stored?.actions).toBe(0);
    expect((stored?.currencyBalances as { campaign: number }).campaign).toBeCloseTo(
      expectedCampaignLocal,
      6
    );
    expect((stored?.statXp as { fundraising: number; energy: number }).fundraising).toBeCloseTo(
      USE_GROWTH_INCREMENT * 10,
      10
    );
    expect((stored?.statXp as { fundraising: number; energy: number }).energy).toBeCloseTo(
      USE_GROWTH_INCREMENT * 10,
      10
    );
    expect(vi.mocked(recordAuditBulk)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordAuditBulk).mock.calls[0]![0]).toHaveLength(10);
    expect(checkActionAchievements).toHaveBeenCalledTimes(1);
    expect(checkFundsAchievements).toHaveBeenCalledTimes(1);
    expect(vi.mocked(checkFundsAchievements).mock.calls[0]![2]).toBeCloseTo(
      expectedCampaignLocal / 1550,
      6
    );
  });

  it("stops a batched campaign at the 100% influence cap in one write", async () => {
    const raw = createInMemoryDb();
    const character = makeCharacter({ politicalInfluence: 99.8, actions: 40 });
    await seedWorld(raw, character);
    const { db, getFindOneAndUpdateSpy } = wrapDb(raw);

    const res = await executeCharacterAction(db, {
      character,
      characterQuery: { _id: character._id },
      actionType: "campaign",
      count: 5,
      actor: { userId: new ObjectId(), username: "capper" },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(getFindOneAndUpdateSpy()).toHaveBeenCalledTimes(1);
    const stored = await raw.collection("characters").findOne({ _id: character._id });
    expect(stored?.politicalInfluence).toBe(100);
    expect(res.message).toMatch(/^Stopped after \d+ of 5:/);
    const logs = await raw.collection("actionLogs").find({}).toArray();
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.length).toBeLessThan(5);
  });

  it("clamps favorability to 100 and loads newsroom slant once for batched advertise", async () => {
    const raw = createInMemoryDb();
    const character = makeCharacter({ favorability: 96, actions: 50, funds: 50_000_000 });
    await seedWorld(raw, character, { mediaEditorialEnabled: true });
    const { db, getFindOneAndUpdateSpy } = wrapDb(raw);

    const res = await executeCharacterAction(db, {
      character,
      characterQuery: { _id: character._id },
      actionType: "advertise",
      count: 5,
      actor: { userId: new ObjectId(), username: "advertiser" },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(getFindOneAndUpdateSpy()).toHaveBeenCalledTimes(1);
    expect(loadStateSlant).toHaveBeenCalledTimes(1);
    const stored = await raw.collection("characters").findOne({ _id: character._id });
    expect(stored?.favorability).toBe(100);
    expect((stored?.statXp as { charisma: number; energy: number }).charisma).toBeCloseTo(
      USE_GROWTH_INCREMENT * 5,
      10
    );
  });

  it("handles batched buildDonorBase escalation and mid-batch funds exhaustion", async () => {
    const raw = createInMemoryDb();
    const character = makeCharacter({ donorBaseLevel: 1, actions: 50, funds: 15_000 });
    await seedWorld(raw, character);
    const { db, getFindOneAndUpdateSpy } = wrapDb(raw);

    const res = await executeCharacterAction(db, {
      character,
      characterQuery: { _id: character._id },
      actionType: "buildDonorBase",
      count: 5,
      actor: { userId: new ObjectId(), username: "builder" },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(getFindOneAndUpdateSpy()).toHaveBeenCalledTimes(1);
    expect(res.message).toMatch(/^Stopped after \d+ of 5:/);
    const stored = await raw.collection("characters").findOne({ _id: character._id });
    expect((stored?.donorBaseLevel as number) > 1).toBe(true);
    expect((stored?.funds as number) >= 0).toBe(true);
  });

  it("rolls debatePrep sequentially, clamps at 10, and skips statXp in one write", async () => {
    const raw = createInMemoryDb();
    const character = makeCharacter({
      actions: 10,
      stats: { charisma: 5, intellect: 5, fundraising: 5, debate: 8, energy: 5 },
    } as unknown as Partial<Character>);
    await seedWorld(raw, character);
    const { db, getFindOneAndUpdateSpy } = wrapDb(raw);
    const rolls = [0, 0.99, 0, 0, 0.99];
    let idx = 0;

    const res = await executeCharacterAction(db, {
      character,
      characterQuery: { _id: character._id },
      actionType: "debatePrep",
      count: 5,
      actor: { userId: new ObjectId(), username: "debater" },
      rng: () => rolls[idx++] ?? 0.99,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(idx).toBe(5);
    expect(getFindOneAndUpdateSpy()).toHaveBeenCalledTimes(1);
    const stored = await raw.collection("characters").findOne({ _id: character._id });
    expect((stored?.stats as { debate: number }).debate).toBe(10);
    expect(stored?.actions).toBe(5);
    expect(stored?.statXp).toBeUndefined();
    const logs = await raw.collection("actionLogs").find({}).toArray();
    expect(logs).toHaveLength(5);
    expect((logs[0]?.result as { message: string }).message).toContain("improved (+1)");
    expect((logs[1]?.result as { message: string }).message).toContain("no breakthrough");
  });

  it("omits stats.debate when every roll in a batched debatePrep fails", async () => {
    const raw = createInMemoryDb();
    const character = makeCharacter({
      actions: 10,
      stats: { charisma: 5, intellect: 5, fundraising: 5, debate: 5, energy: 5 },
    } as unknown as Partial<Character>);
    await seedWorld(raw, character);
    const { db, getFindOneAndUpdateSpy } = wrapDb(raw);

    const res = await executeCharacterAction(db, {
      character,
      characterQuery: { _id: character._id },
      actionType: "debatePrep",
      count: 3,
      actor: { userId: null },
      rng: () => 0.99,
    });

    expect(res.ok).toBe(true);
    const spy = getFindOneAndUpdateSpy()!;
    expect(spy).toHaveBeenCalledTimes(1);
    const pipeline = spy.mock.calls[0]![1] as [{ $set: Record<string, unknown> }];
    expect("stats.debate" in pipeline[0].$set).toBe(false);
    const stored = await raw.collection("characters").findOne({ _id: character._id });
    expect((stored?.stats as { debate: number }).debate).toBe(5);
    expect(stored?.actions).toBe(7);
  });

  it("updates both personal and campaign balances and clamps infamy for batched convertCash", async () => {
    vi.mocked(isForexEnabled).mockResolvedValue(true);
    const raw = createInMemoryDb();
    const character = makeCharacter({
      actions: 20,
      infamy: 99,
      currencyBalances: { campaign: 1000, personal: { USD: 500_000 } },
    } as unknown as Partial<Character>);
    await seedWorld(raw, character);
    const { db, getFindOneAndUpdateSpy } = wrapDb(raw);

    const res = await executeCharacterAction(db, {
      character,
      characterQuery: { _id: character._id },
      actionType: "convertCash",
      convertAmount: 200_000,
      count: 3,
      actor: { userId: new ObjectId(), username: "donor" },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(getFindOneAndUpdateSpy()).toHaveBeenCalledTimes(1);
    expect(res.message).toMatch(/^Stopped after 2 of 3:/);
    const stored = await raw.collection("characters").findOne({ _id: character._id });
    const balances = stored?.currencyBalances as { campaign: number; personal: { USD: number } };
    expect(balances.personal.USD).toBe(100_000);
    expect(balances.campaign).toBe(201_000);
    expect(stored?.actions).toBe(16);
    expect(stored?.infamy).toBe(100);
  });

  it("skips player logs, audit, and achievements on the NPP path", async () => {
    const raw = createInMemoryDb();
    const character = makeCharacter({ actions: 20 });
    await seedWorld(raw, character);
    const { db, getFindOneAndUpdateSpy, getInsertManySpy } = wrapDb(raw);

    const res = await executeCharacterAction(db, {
      character,
      characterQuery: { _id: character._id },
      actionType: "fundraise",
      count: 5,
      actor: { userId: null },
    });

    expect(res.ok).toBe(true);
    expect(getFindOneAndUpdateSpy()).toHaveBeenCalledTimes(1);
    expect(getInsertManySpy()).toBeUndefined();
    expect(recordAuditBulk).not.toHaveBeenCalled();
    expect(checkActionAchievements).not.toHaveBeenCalled();
    expect(checkFundsAchievements).not.toHaveBeenCalled();
  });

  it("returns 409 without logging when AP or pricing state raced concurrently", async () => {
    const raw = createInMemoryDb();
    const character = makeCharacter({ politicalInfluence: 20, actions: 30 });
    await seedWorld(raw, character);
    // Simulate another request advancing politicalInfluence before the atomic write.
    await raw
      .collection("characters")
      .updateOne({ _id: character._id }, { $set: { politicalInfluence: 25 } });
    const { db, getFindOneAndUpdateSpy, getInsertManySpy } = wrapDb(raw);

    const res = await executeCharacterAction(db, {
      character,
      characterQuery: { _id: character._id },
      actionType: "campaign",
      count: 5,
      actor: { userId: new ObjectId(), username: "racer" },
    });

    expect(res).toEqual({
      ok: false,
      error: "Your available resources changed before the action completed. Please try again.",
      status: 409,
      code: "resources_changed",
    });
    expect(getFindOneAndUpdateSpy()).toHaveBeenCalledTimes(1);
    expect(getInsertManySpy()).toBeUndefined();
    expect(recordAuditBulk).not.toHaveBeenCalled();
    expect(checkActionAchievements).not.toHaveBeenCalled();
    const stored = await raw.collection("characters").findOne({ _id: character._id });
    expect(stored?.actions).toBe(30);
    expect(stored?.politicalInfluence).toBe(25);
  });

  it("matches missing DB fields when guarding a zero starting pricing field", async () => {
    const raw = createInMemoryDb();
    const character = makeCharacter({ politicalInfluence: 0, actions: 20 });
    await seedWorld(raw, character);
    await raw
      .collection("characters")
      .updateOne({ _id: character._id }, { $unset: { politicalInfluence: "" } });
    const { db, getFindOneAndUpdateSpy } = wrapDb(raw);

    const res = await executeCharacterAction(db, {
      character,
      characterQuery: { _id: character._id },
      actionType: "campaign",
      count: 3,
      actor: { userId: null },
    });

    expect(res.ok).toBe(true);
    expect(getFindOneAndUpdateSpy()).toHaveBeenCalledTimes(1);
    const stored = await raw.collection("characters").findOne({ _id: character._id });
    expect((stored?.politicalInfluence as number) > 0).toBe(true);
  });
});

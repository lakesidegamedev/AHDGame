import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { ObjectId, type Db } from "mongodb";
// Static import so the route module graph transforms at collect time instead
// of inside the first test's timeout.
import { GET } from "./route";
import {
  calculateFavorabilityAboveThresholdPenalty,
  calculateNetNationalInfluencePerTurn,
  calculatePoliticalInfluenceDecay,
} from "@shared/constants/formulas";

// National GDP per capita is a database read; pin it to the era baseline so
// these tests keep exercising the pre-existing scalar of exactly 1.0.
vi.mock("@/lib/campaigns/nationalGdpBasis", async () => {
  const { gdpBaselinePerCapita } = await import("@/lib/campaigns/rules/gdpBaseline");
  return {
    loadNationalGdpPerCapita: vi.fn(async (_db: unknown, countryId: string) =>
      gdpBaselinePerCapita(countryId)
    ),
  };
});
vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: vi.fn(),
}));

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(),
}));

interface RecordedOp {
  collection: string;
  op: "findOne" | "find" | "aggregate" | "countDocuments";
  filter?: unknown;
  options?: unknown;
}

interface FakeSeed {
  findOne?: Record<string, unknown> | null;
  find?: Record<string, unknown>[];
  aggregate?: Record<string, unknown>[];
  count?: number;
}

function createFakeDb(seeds: Record<string, FakeSeed>, ops: RecordedOp[]): Db {
  const collection = (name: string) => ({
    findOne: async (filter?: unknown, options?: unknown) => {
      ops.push({ collection: name, op: "findOne", filter, options });
      return (seeds[name]?.findOne ?? null) as never;
    },
    find: (filter?: unknown, options?: unknown) => {
      ops.push({ collection: name, op: "find", filter, options });
      const rows = (seeds[name]?.find ?? []) as never[];
      const cursor = {
        project: () => cursor,
        sort: () => cursor,
        limit: () => cursor,
        toArray: async () => rows,
      };
      return cursor;
    },
    countDocuments: async (filter?: unknown) => {
      ops.push({ collection: name, op: "countDocuments", filter });
      return seeds[name]?.count ?? 0;
    },
    aggregate: () => {
      ops.push({ collection: name, op: "aggregate" });
      const rows = (seeds[name]?.aggregate ?? []) as never[];
      return { toArray: async () => rows };
    },
  });
  return { collection } as unknown as Db;
}

const ENRICHMENT_COLLECTIONS = [
  "corporations",
  "bonds",
  "unionOrganizers",
  "unions",
  "corporateSectors",
  "gameState",
  "centralBanks",
  "gameConfig",
  "cabinetMembers",
  "electionCandidates",
  "elections",
  "electionVoteTallies",
  "corporationHistory",
  "stockExchangeSnapshots",
];

function seedIndependentCharacter(userId: ObjectId): Record<string, FakeSeed> {
  const characterId = new ObjectId();
  return {
    users: {
      findOne: { _id: userId, activeCharacterType: "standard" },
    },
    characters: {
      findOne: {
        _id: characterId,
        userId,
        name: "Test Character",
        homeState: "CA",
        countryId: "US",
        party: "independent",
        actions: 10,
        funds: 100,
        cashOnHand: 50,
        donorBaseLevel: 0,
        politicalInfluence: 0,
        favorability: 0,
        currentOffice: null,
        policies: { economic: 0, social: 0 },
        partyInfluence: 0,
        stats: { energy: 100 },
      },
    },
    states: {
      findOne: { _id: "CA", countryId: "US", population: 1000000, gdp: 1000000 },
    },
    gameState: { findOne: { _id: "current", preset: "2019-default" } },
    exchangeRates: { find: [] },
  };
}

describe("GET /api/client-status", () => {
  it.each([
    ["SCO", "LOT"],
    ["WAL", "CDF"],
    ["IE", "NIR"],
  ])("returns status bar income after conversion to %s", async (countryId, homeState) => {
    const userId = new ObjectId();
    const seeds = seedIndependentCharacter(userId);
    seeds.characters.findOne = {
      ...seeds.characters.findOne,
      countryId,
      homeState,
    };
    seeds.states.findOne = {
      _id: homeState,
      countryId,
      population: 1000000,
      gdp: 30000,
    };
    seeds.gameState.findOne = { _id: "current", preset: "1991-default" };
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toHexString() },
    } as never);
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(createFakeDb(seeds, []));

    const response = await GET(new Request("http://localhost/api/client-status?layout=standard"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.name).toBe("Test Character");
    expect(body.campaignIncomeBreakdown).toBeTruthy();
    expect(Number.isFinite(body.campaignIncomeBreakdown.netPerTurn)).toBe(true);
  });

  it("returns the shared auth failure response for banned or revoked sessions", async () => {
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Authentication required" }, { status: 401 }),
    });

    const { getDb } = await import("@/lib/mongodb");
    const response = await GET(new Request("http://localhost/api/client-status"));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Authentication required" });
    expect(getDb).not.toHaveBeenCalled();
  });

  it("reads garnishments for the last completed turn only when a character has credit", async () => {
    const userId = new ObjectId();
    const seeds = seedIndependentCharacter(userId);
    seeds.characters.findOne = { ...seeds.characters.findOne, lineOfCredit: { balances: {} } };
    seeds.gameState.findOne = {
      _id: "current",
      preset: "2019-default",
      currentTurn: 12,
      isProcessing: true,
    };
    seeds.locLedger = {
      find: [
        { meta: { garnishmentSource: "ceo_dividend", garnishedInternal: 125 } },
        { meta: { garnishmentSource: "ceo_dividend", garnishedInternal: 125 } },
        { meta: { garnishmentSource: "bond_coupon", garnishedInternal: 40 } },
      ],
    };
    const operations: RecordedOp[] = [];
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toHexString() },
    } as never);
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(createFakeDb(seeds, operations));
    const response = await GET(new Request("http://localhost/api/client-status?layout=standard"));
    expect(response.status).toBe(200);
    expect((await response.json()).garnishmentLastTurn).toBe(165);
    expect(operations.find((op) => op.collection === "locLedger")?.filter).toEqual({
      characterId: seeds.characters.findOne!._id,
      type: "garnishment",
      turn: 12,
      "meta.garnishmentSource": { $in: ["ceo_dividend", "bond_coupon"] },
    });
    operations.length = 0;
    seeds.characters.findOne = { ...seeds.characters.findOne, lineOfCredit: undefined };
    const noCredit = await GET(new Request("http://localhost/api/client-status?layout=standard"));
    expect((await noCredit.json()).garnishmentLastTurn).toBe(0);
    expect(operations.some((op) => op.collection === "locLedger")).toBe(false);
  });

  it("reports dividends only when they were paid on the latest turn", async () => {
    const userId = new ObjectId();
    const seeds = seedIndependentCharacter(userId);
    seeds.gameState.findOne = {
      _id: "current",
      preset: "2019-default",
      currentTurn: 12,
    };
    seeds.financialTxLog = {
      findOne: { turn: 11 },
      find: [{ turn: 11, amount: 95, anchorAmount: 95 }],
    };
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toHexString() },
    } as never);
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(createFakeDb(seeds, []));

    const stale = await GET(new Request("http://localhost/api/client-status?layout=standard"));
    expect((await stale.json()).dividendIncome).toBe(0);

    seeds.financialTxLog = {
      findOne: { turn: 12 },
      find: [{ turn: 12, amount: 95, anchorAmount: 95 }],
    };
    const fresh = await GET(new Request("http://localhost/api/client-status?layout=standard"));
    expect((await fresh.json()).dividendIncome).toBe(95);
  });

  describe("layout-gated query fanout (#2167)", () => {
    let ops: RecordedOp[];

    beforeEach(async () => {
      ops = [];
      const { resetCorpFxRateCacheForTests } = await import("@/lib/currency/corporationCapital");
      resetCorpFxRateCacheForTests();
    });

    async function getWithLayout(layout: string) {
      const userId = new ObjectId();
      const { requireBasicAuth } = await import("@/lib/api/requireAuth");
      vi.mocked(requireBasicAuth).mockResolvedValue({
        ok: true,
        user: { userId: userId.toHexString() },
      } as never);
      const { getDb } = await import("@/lib/mongodb");
      vi.mocked(getDb).mockResolvedValue(createFakeDb(seedIndependentCharacter(userId), ops));
      const response = await GET(
        new Request(`http://localhost/api/client-status?layout=${layout}`)
      );
      return { response, body: (await response.json()) as Record<string, unknown> };
    }

    it("projects the user lookup instead of reading the full user document", async () => {
      const { response } = await getWithLayout("minimal");
      expect(response.status).toBe(200);
      const userOps = ops.filter((op) => op.collection === "users" && op.op === "findOne");
      expect(userOps).toHaveLength(1);
      const projection = (userOps[0].options as { projection?: Record<string, unknown> })
        ?.projection;
      expect(projection).toBeDefined();
      expect(projection).toMatchObject({ activeCharacterId: 1 });
    });

    it("minimal layout skips every enrichment collection", async () => {
      const { response, body } = await getWithLayout("minimal");
      expect(response.status).toBe(200);
      expect(body.name).toBe("Test Character");
      const touched = new Set(
        ops
          .filter((op) => ENRICHMENT_COLLECTIONS.includes(op.collection))
          .map((op) => op.collection)
      );
      // The authoritative turn is core state even in the minimal layout.
      expect([...touched]).toEqual(["gameState"]);
    });

    it("minimal layout returns core fields with null enrichment", async () => {
      const { body } = await getWithLayout("minimal");
      expect(body.actions).toBe(10);
      expect(body.funds).toBe(100);
      expect(body.cashOnHand).toBe(50);
      expect(body.personalHomeLiquid).toBe(50);
      expect(body.campaignIncomeBreakdown).toBeNull();
      expect(body.corpNav).toBeNull();
      expect(body.electionStats).toBeNull();
      expect(body.dividendIncome).toBe(0);
      expect(body.bondIncome).toBe(0);
    });

    it("projects the selected character with all liquid currencies and revalidates the response", async () => {
      const userId = new ObjectId();
      const seeds = seedIndependentCharacter(userId);
      const character = seeds.characters.findOne!;
      seeds.users.findOne = { ...seeds.users.findOne, activeCharacterId: character._id };
      seeds.characters.findOne = {
        ...character,
        avatarUrl: "/avatar.png",
        countryId: "UK",
        currencyBalances: { campaign: 75, personal: { USD: 80, GBP: 30 }, savings: { USD: 42 } },
        donorBaseLevel: 3,
        politicalInfluence: 14,
        favorability: 7,
      };
      seeds.exchangeRates.find = [
        { _id: "US", currencyCode: "USD", rate: 2 },
        { _id: "UK", currencyCode: "GBP", rate: 0.5 },
      ];
      const { requireBasicAuth } = await import("@/lib/api/requireAuth");
      vi.mocked(requireBasicAuth).mockResolvedValue({
        ok: true,
        user: { userId: userId.toHexString() },
      } as never);
      const { getDb } = await import("@/lib/mongodb");
      vi.mocked(getDb).mockResolvedValue(createFakeDb(seeds, ops));

      const url = "http://localhost/api/client-status?layout=minimal";
      const response = await GET(new Request(url));
      expect(response.status).toBe(200);
      expect(ops.filter((op) => op.collection === "characters")).toEqual([
        {
          collection: "characters",
          op: "findOne",
          filter: { _id: character._id, userId },
          options: {
            projection: {
              _id: 1,
              name: 1,
              avatarUrl: 1,
              actions: 1,
              "stats.energy": 1,
              funds: 1,
              cashOnHand: 1,
              countryId: 1,
              "currencyBalances.campaign": 1,
              "currencyBalances.personal": 1,
              donorBaseLevel: 1,
              politicalInfluence: 1,
              favorability: 1,
            },
          },
        },
      ]);
      expect(await response.json()).toMatchObject({
        characterId: String(character._id),
        avatarUrl: "/avatar.png",
        actionCap: 250,
        hoardThreshold: 125,
        funds: 75,
        campaignFundsStored: 75,
        cashOnHand: 100,
        personalHomeLiquid: 30,
        homeCurrency: "GBP",
        donorBaseLevel: 3,
        politicalInfluence: 14,
        favorability: 7,
      });

      const etag = response.headers.get("etag");
      expect(etag).toBeTruthy();
      const revalidated = await GET(new Request(url, { headers: { "If-None-Match": etag! } }));
      expect(revalidated.status).toBe(304);
      expect(revalidated.headers.get("etag")).toBe(etag);
    });

    it("imperial dividend/bond lookups stay scoped to the imperial holder", async () => {
      const imperialId = new ObjectId();
      const userId = new ObjectId();
      const { requireBasicAuth } = await import("@/lib/api/requireAuth");
      vi.mocked(requireBasicAuth).mockResolvedValue({
        ok: true,
        user: { userId: userId.toHexString() },
      } as never);
      const { getDb } = await import("@/lib/mongodb");
      vi.mocked(getDb).mockResolvedValue(
        createFakeDb(
          {
            users: {
              findOne: {
                _id: userId,
                activeCharacterType: "imperial",
                activeImperialCharacterId: imperialId,
              },
            },
            imperialCharacters: {
              findOne: { _id: imperialId, userId, name: "Imperial Test" },
            },
            exchangeRates: { find: [] },
          },
          ops
        )
      );
      const response = await GET(new Request("http://localhost/api/client-status?layout=full"));
      expect(response.status).toBe(200);
      const corpFinds = ops.filter((op) => op.collection === "corporations" && op.op === "find");
      expect(corpFinds).toHaveLength(1);
      expect(corpFinds[0].filter).toMatchObject({
        "shareholders.imperialCharacterId": imperialId,
      });
      const bondFinds = ops.filter((op) => op.collection === "bonds" && op.op === "find");
      expect(bondFinds).toHaveLength(1);
      expect(bondFinds[0].filter).toMatchObject({
        "holders.imperialCharacterId": imperialId,
      });
    });

    it("minimal imperial layout skips dividend and bond lookups", async () => {
      const imperialId = new ObjectId();
      const userId = new ObjectId();
      const { requireBasicAuth } = await import("@/lib/api/requireAuth");
      vi.mocked(requireBasicAuth).mockResolvedValue({
        ok: true,
        user: { userId: userId.toHexString() },
      } as never);
      const { getDb } = await import("@/lib/mongodb");
      vi.mocked(getDb).mockResolvedValue(
        createFakeDb(
          {
            users: {
              findOne: {
                _id: userId,
                activeCharacterType: "imperial",
                activeImperialCharacterId: imperialId,
              },
            },
            imperialCharacters: {
              findOne: { _id: imperialId, userId, name: "Imperial Test" },
            },
            exchangeRates: { find: [] },
          },
          ops
        )
      );
      const response = await GET(new Request("http://localhost/api/client-status?layout=minimal"));
      expect(response.status).toBe(200);
      const touched = new Set(ops.map((op) => op.collection));
      expect(touched.has("corporations")).toBe(false);
      expect(touched.has("bonds")).toBe(false);
      expect(touched.has("corporationHistory")).toBe(false);
    });

    it("standard layout keeps enrichment but skips election and corp-market reads", async () => {
      const { response, body } = await getWithLayout("standard");
      expect(response.status).toBe(200);
      expect(body.campaignIncomeBreakdown).not.toBeNull();
      const touched = new Set(ops.map((op) => op.collection));
      for (const skipped of [
        "electionCandidates",
        "elections",
        "electionVoteTallies",
        "corporationHistory",
        "stockExchangeSnapshots",
      ]) {
        expect(touched.has(skipped)).toBe(false);
      }
      // Dividend/bond income still served for the standard personal-cash tooltip.
      expect(touched.has("corporations")).toBe(true);
      expect(touched.has("bonds")).toBe(true);
    });
  });
  describe("phone widget extras", () => {
    async function getWidgets(query: string, seed: (userId: ObjectId) => Record<string, FakeSeed>) {
      const ops: RecordedOp[] = [];
      const userId = new ObjectId();
      const { requireBasicAuth } = await import("@/lib/api/requireAuth");
      vi.mocked(requireBasicAuth).mockResolvedValue({
        ok: true,
        user: { userId: userId.toHexString() },
      } as never);
      const { getDb } = await import("@/lib/mongodb");
      vi.mocked(getDb).mockResolvedValue(createFakeDb(seed(userId), ops));
      const response = await GET(new Request(`http://localhost/api/client-status?${query}`));
      return { ops, body: (await response.json()) as Record<string, unknown> };
    }
    const clocked = (userId: ObjectId, preferences: Record<string, unknown> = {}) => ({
      ...seedIndependentCharacter(userId),
      users: {
        findOne: {
          _id: userId,
          activeCharacterType: "standard",
          notificationPreferences: preferences,
        },
      },
      gameState: {
        findOne: {
          _id: "current",
          currentTurn: 50,
          startingYear: 1953,
          isActive: true,
          nextScheduledTurn: new Date("2026-10-09T22:00:00Z"),
        },
      },
      notifications: { count: 3 },
      playerMail: { count: 2 },
    });

    it("are left out of the web status bar poll", async () => {
      const { ops, body } = await getWidgets("layout=full", clocked);
      expect(body).not.toHaveProperty("inbox");
      expect(body).not.toHaveProperty("turn");
      expect(ops.some((op) => op.op === "countDocuments")).toBe(false);
    });

    it("add the turn clock and the navbar's inbox counts on request", async () => {
      const { body } = await getWidgets("layout=minimal&widgets=1", clocked);
      expect(body.inbox).toEqual({ unread: 3, mail: 2 });
      expect(body.turn).toMatchObject({
        current: 50,
        nextAt: "2026-10-09T22:00:00.000Z",
        active: true,
      });
      expect(typeof (body.turn as { date: unknown }).date).toBe("string");
    });

    const leading = (userId: ObjectId) => {
      const base = clocked(userId);
      const character = (base as Record<string, FakeSeed>).characters!.findOne!;
      const candidateId = new ObjectId();
      const electionId = new ObjectId();
      return {
        ...base,
        characters: {
          findOne: {
            ...character,
            politicalInfluence: 40,
            politicalInfluenceDecayMultiplier: 2,
            favorability: 70,
            infamy: 30,
            governmentFavorabilityDrain: 0.375,
            nationalInfluence: 12.5,
            // Written by the last action refresh: the Speaker tier.
            positionNiBonus: 2,
          },
        },
        corporations: {
          findOne: {
            _id: new ObjectId(),
            sequentialId: 7,
            name: "Example Corp",
            countryId: "US",
            liquidCurrencyCode: "USD",
            sharePrice: 20,
            totalShares: 1000,
            liquidCapital: 500,
            marketingStrength: 3,
          },
          find: [],
        },
        // Newest first, as the route's sort returns them.
        corporationHistory: {
          find: [
            {
              turn: 50,
              currencyCode: "USD",
              fxRateAtWrite: 1,
              sharePrice: 20,
              marketCap: 20_000,
              liquidCapital: 500,
              marketingStrength: 3,
            },
            {
              turn: 49,
              currencyCode: "USD",
              fxRateAtWrite: 1,
              sharePrice: 18,
              marketCap: 18_000,
              liquidCapital: 600,
              marketingStrength: 3,
            },
          ],
        },
        electionCandidates: {
          findOne: { _id: candidateId, electionId, characterId: character._id, status: "active" },
        },
        elections: {
          findOne: { _id: electionId, electionType: "senate", countryId: "US", state: "CA" },
        },
        electionVoteTallies: {
          findOne: {
            electionId,
            totalVotes: { [candidateId.toString()]: 60, other: 40 },
            turnSnapshots: [
              { turn: 49, sharesPct: { [candidateId.toString()]: 55 } },
              { turn: 50, sharesPct: { [candidateId.toString()]: 60 } },
            ],
          },
        },
      };
    };

    it("add market cap, national influence and per-turn changes on request", async () => {
      const { body } = await getWidgets("layout=full&widgets=1", leading);
      expect(body.nationalInfluence).toBe(12.5);
      expect((body.corpNav as { marketCap: unknown }).marketCap).toBe(20_000);
      const perTurn = body.perTurn as Record<string, number | null>;
      expect(perTurn.sharePrice).toBe(2);
      expect(perTurn.marketCap).toBe(2_000);
      expect(perTurn.liquidCapital).toBe(-100);
      expect(perTurn.voteShare).toBe(5);
      expect(perTurn.politicalInfluence).toBeCloseTo(-calculatePoliticalInfluenceDecay(40, 2));
      expect(perTurn.nationalInfluence).toBeCloseTo(
        calculateNetNationalInfluencePerTurn(12.5, 40, 2)
      );
      expect(perTurn.favorability).toBeCloseTo(
        -(calculateFavorabilityAboveThresholdPenalty(70) + 0.5 + 0.375)
      );
      expect(perTurn.funds).toBe(
        (body.campaignIncomeBreakdown as { netPerTurn: number }).netPerTurn
      );
    });

    it("keep the web status bar payload and queries unchanged", async () => {
      const { ops, body } = await getWidgets("layout=full", leading);
      expect(body).not.toHaveProperty("perTurn");
      expect(body).not.toHaveProperty("nationalInfluence");
      expect(body.corpNav).not.toHaveProperty("marketCap");
      expect(ops.some((op) => op.collection === "congressLeaders")).toBe(false);
      expect(ops.some((op) => op.collection === "supremeCourtSeats")).toBe(false);
    });

    it("leave market cap and changes unknown without the data", async () => {
      const { body } = await getWidgets("layout=full&widgets=1", (userId) => ({
        ...leading(userId),
        corporations: {
          findOne: { _id: new ObjectId(), sequentialId: 7, name: "Old Corp", sharePrice: 20 },
          find: [],
        },
        corporationHistory: { find: [] },
        electionCandidates: { findOne: null },
      }));
      expect((body.corpNav as { marketCap: unknown }).marketCap).toBeNull();
      const perTurn = body.perTurn as Record<string, number | null>;
      expect(perTurn.sharePrice).toBeNull();
      expect(perTurn.marketCap).toBeNull();
      expect(perTurn.voteShare).toBeNull();
    });

    it("respect muted mail and inbox mutes", async () => {
      const { ops, body } = await getWidgets("layout=minimal&widgets=1", (userId) =>
        clocked(userId, { muteMail: true, mutedTypes: ["general_win"] })
      );
      expect(body.inbox).toEqual({ unread: 3, mail: 0 });
      expect(ops.some((op) => op.collection === "playerMail")).toBe(false);
      const unread = ops.find((op) => op.collection === "notifications");
      expect(unread?.filter).toMatchObject({ type: { $nin: ["general_win"] }, read: false });
    });
  });
});

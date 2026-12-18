import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { PoliticalParty } from "@/lib/db/types/party";
import { getPartyDetail, loadPartyLeaders } from "./partyDetail";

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
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn() }));

describe("getPartyDetail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("batches officer character and ban-status reads", async () => {
    const db = createMockDb();
    const activeId = new ObjectId();
    const bannedId = new ObjectId();
    const activeUserId = new ObjectId();
    const bannedUserId = new ObjectId();
    db.collection("characters");
    db.collection("users");
    db.collectionMocks.characters!.find.mockReturnValue({
      toArray: async () => [
        {
          _id: activeId,
          userId: activeUserId,
          sequentialId: 1,
          name: "Active chair",
          avatarUrl: null,
        },
        {
          _id: bannedId,
          userId: bannedUserId,
          sequentialId: 2,
          name: "Banned treasurer",
          avatarUrl: null,
        },
      ],
    });
    db.collectionMocks.users!.find.mockReturnValue({
      toArray: async () => [
        {
          _id: activeUserId,
          isBanned: false,
          patreonProfileBorder: "gold-gradient",
          patreonHighlightColor: "#d4a24c",
          patreonTier: "supporter-plus",
          patreonExpiresAt: null,
        },
        { _id: bannedUserId, isBanned: true },
      ],
    });

    const leaders = await loadPartyLeaders(db as unknown as Db, [activeId, activeId, bannedId]);

    expect(leaders.size).toBe(1);
    expect(leaders.get(activeId.toString())).toMatchObject({
      name: "Active chair",
      borderKey: "gold-gradient",
      tintColor: "#d4a24c",
    });
    expect(leaders.has(bannedId.toString())).toBe(false);
    expect(db.collectionMocks.characters!.find).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.users!.find).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.characters!.find.mock.calls[0][0]._id.$in).toHaveLength(2);
  });

  it("includes NPP home states when building the revenue estimate", async () => {
    const db: MockDb = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    const party = {
      _id: new ObjectId(),
      sequentialId: 2,
      countryId: "US",
      name: "Republican Party",
      abbreviation: "REP",
      color: "#ff0000",
      economicPosition: 4,
      socialPosition: 5,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      committeeIds: [],
      treasury: 1_000_000,
      nationalTaxRate: 33,
      politicalStrength: 0,
      isDefault: true,
      createdAt: new Date(),
      logoUrl: null,
    } as unknown as PoliticalParty;

    db.collection("characters");
    db.collection("users");
    db.collection("npps");
    db.collection("states");
    db.collection("partyBudget");
    db.collection("gameConfig");

    db.collectionMocks["characters"]!.find.mockReturnValue({
      sort: () => ({
        toArray: async () => [
          {
            _id: new ObjectId(),
            sequentialId: 1,
            name: "Player One",
            userId: new ObjectId(),
            homeState: "PA",
            donorBaseLevel: 0,
            currentOffice: null,
            partyInfluence: 0,
            policies: { economic: 4, social: 5 },
            countryId: "US",
          },
        ],
      }),
    });

    const memberUserId = new ObjectId();
    db.collectionMocks["characters"]!.find.mockReturnValueOnce({
      sort: () => ({
        toArray: async () => [
          {
            _id: new ObjectId(),
            sequentialId: 1,
            name: "Player One",
            userId: memberUserId,
            homeState: "PA",
            donorBaseLevel: 0,
            currentOffice: null,
            partyInfluence: 0,
            policies: { economic: 4, social: 5 },
            countryId: "US",
          },
        ],
      }),
    });
    db.collectionMocks["users"]!.find.mockReturnValue({
      project: () => ({
        toArray: async () => [{ _id: memberUserId, isBanned: false }],
      }),
    });

    db.collectionMocks["npps"]!.find.mockReturnValue({
      sort: () => ({
        toArray: async () => [
          {
            _id: new ObjectId(),
            sequentialId: 100,
            name: "NPP One",
            policies: { economic: -2, social: 1 },
            homeState: "TX",
            currentOffice: null,
            party: "2",
            countryId: "US",
            retiredAt: null,
          },
        ],
      }),
    });

    db.collectionMocks["states"]!.find.mockReturnValue({
      toArray: async () => [
        { _id: "PA", population: 100_000 },
        { _id: "TX", population: 100_000 },
      ],
    });

    db.collectionMocks["partyBudget"]!.findOne.mockResolvedValue({
      _id: new ObjectId(),
      partyId: "2",
      countryId: "US",
      scope: "national",
      gotvBudgetPercent: 25,
      suppressionBudgetPercent: 0,
      transferReserveAmount: 0,
      memberSupportReserveAmount: 0,
      nppRecruitmentReserveAmount: 0,
      treasuryPreset: "custom",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // NPP economy enabled so NPP income counts (this case asserts the NPP path).
    db.collectionMocks["gameConfig"]!.findOne.mockResolvedValue({ nppEconomyEnabled: true });

    const detail = await getPartyDetail(db as unknown as Db, party);
    expect(detail.members.find((member) => member.name === "Player One")).toMatchObject({
      economicPosition: 4,
      socialPosition: 5,
    });
    expect(detail.members.find((member) => member.name === "NPP One")).toMatchObject({
      economicPosition: -2,
      socialPosition: 1,
    });

    // Player (PA, pop 100k, GDP absent → scalar 1.0, matching the turn
    // processor's raw state.gdp): small-tier $5,000, tax 33% = 1,650.
    // NPP (TX, pop 100k, funds 0): local-only log curve — logScale ~1,056 x 50%
    // = 528 x diminishing(0)=1.0 = 528 gross; tax 33% = 174. (No FX: funds are
    // local in all countries.) Total = 1,650 + 174 = 1,824; GOTV at 25% = 456.
    expect(detail.expectedHourlyIncome).toBe(1824);
    expect(detail.gotvEstimatedSpend).toBe(456);
  });

  it("excludes NPP income when the NPP economy is disabled (no phantom revenue)", async () => {
    const db: MockDb = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    const party = {
      _id: new ObjectId(),
      sequentialId: 2,
      countryId: "US",
      name: "Republican Party",
      abbreviation: "REP",
      color: "#ff0000",
      economicPosition: 4,
      socialPosition: 5,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      committeeIds: [],
      treasury: 1_000_000,
      nationalTaxRate: 33,
      politicalStrength: 0,
      isDefault: true,
      createdAt: new Date(),
      logoUrl: null,
    } as unknown as PoliticalParty;

    db.collection("characters");
    db.collection("users");
    db.collection("npps");
    db.collection("states");
    db.collection("partyBudget");
    db.collection("gameConfig");

    const memberUserId = new ObjectId();
    db.collectionMocks["characters"]!.find.mockReturnValue({
      sort: () => ({
        toArray: async () => [
          {
            _id: new ObjectId(),
            sequentialId: 1,
            name: "Player One",
            userId: memberUserId,
            homeState: "PA",
            donorBaseLevel: 0,
            currentOffice: null,
            partyInfluence: 0,
            policies: { economic: 4, social: 5 },
            countryId: "US",
          },
        ],
      }),
    });
    db.collectionMocks["users"]!.find.mockReturnValue({
      project: () => ({ toArray: async () => [{ _id: memberUserId, isBanned: false }] }),
    });
    db.collectionMocks["npps"]!.find.mockReturnValue({
      sort: () => ({
        toArray: async () => [
          {
            _id: new ObjectId(),
            sequentialId: 100,
            name: "NPP One",
            homeState: "TX",
            currentOffice: null,
            party: "2",
            countryId: "US",
            retiredAt: null,
          },
        ],
      }),
    });
    db.collectionMocks["states"]!.find.mockReturnValue({
      toArray: async () => [
        { _id: "PA", population: 100_000 },
        { _id: "TX", population: 100_000 },
      ],
    });
    db.collectionMocks["partyBudget"]!.findOne.mockResolvedValue({
      _id: new ObjectId(),
      partyId: "2",
      countryId: "US",
      scope: "national",
      gotvBudgetPercent: 25,
      suppressionBudgetPercent: 0,
      treasuryPreset: "custom",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    // NPP economy DISABLED → NPP contributes $0, matching the turn processor.
    db.collectionMocks["gameConfig"]!.findOne.mockResolvedValue({ nppEconomyEnabled: false });

    const detail = await getPartyDetail(db as unknown as Db, party);

    // Player only: $5,000 x tax 33% = 1,650. NPP excluded (economy off).
    // GOTV at 25% of 1,650 = 412.
    expect(detail.expectedHourlyIncome).toBe(1650);
    expect(detail.gotvEstimatedSpend).toBe(412);
  });

  it("hides players inactive for more than 96 turns from the membership roster", async () => {
    const db: MockDb = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    const party = {
      _id: new ObjectId(),
      sequentialId: 2,
      countryId: "US",
      name: "Republican Party",
      abbreviation: "REP",
      color: "#ff0000",
      economicPosition: 4,
      socialPosition: 5,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      committeeIds: [],
      treasury: 0,
      nationalTaxRate: 0,
      politicalStrength: 0,
      isDefault: true,
      createdAt: new Date(),
      logoUrl: null,
    } as unknown as PoliticalParty;

    db.collection("characters");
    db.collection("users");
    db.collection("npps");
    db.collection("states");
    db.collection("partyBudget");
    db.collection("gameConfig");

    const TURN_MS = 60 * 60 * 1000;
    const inactiveUserId = new ObjectId();
    db.collectionMocks["characters"]!.find.mockReturnValue({
      sort: () => ({
        toArray: async () => [
          {
            _id: new ObjectId(),
            sequentialId: 1,
            name: "Ghost Player",
            userId: inactiveUserId,
            homeState: "PA",
            donorBaseLevel: 0,
            currentOffice: null,
            partyInfluence: 0,
            policies: { economic: 4, social: 5 },
            countryId: "US",
          },
        ],
      }),
    });
    // Not banned, but last active 200 turns ago → inactive.
    db.collectionMocks["users"]!.find.mockReturnValue({
      project: () => ({
        toArray: async () => [
          {
            _id: inactiveUserId,
            isBanned: false,
            lastActivity: new Date(Date.now() - 200 * TURN_MS),
          },
        ],
      }),
    });
    db.collectionMocks["npps"]!.find.mockReturnValue({
      sort: () => ({
        toArray: async () => [
          {
            _id: new ObjectId(),
            sequentialId: 100,
            name: "NPP One",
            homeState: "TX",
            currentOffice: null,
            party: "2",
            countryId: "US",
            retiredAt: null,
          },
        ],
      }),
    });
    db.collectionMocks["states"]!.find.mockReturnValue({
      toArray: async () => [
        { _id: "PA", population: 100_000 },
        { _id: "TX", population: 100_000 },
      ],
    });
    db.collectionMocks["partyBudget"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["gameConfig"]!.findOne.mockResolvedValue(null);

    const detail = await getPartyDetail(db as unknown as Db, party);
    const memberNames = detail.members.map((m) => m.name);
    expect(memberNames).not.toContain("Ghost Player");
    expect(memberNames).toContain("NPP One");
  });

  it("passes lastPurgeAtTurn and currentTurn through to PartyData", async () => {
    const db: MockDb = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    const { getCurrentTurn } = await import("@/lib/turn/currentTurn");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    vi.mocked(getCurrentTurn).mockResolvedValue(42);

    const party = {
      _id: new ObjectId(),
      sequentialId: 3,
      countryId: "US",
      name: "Test Party",
      abbreviation: "TST",
      color: "#aabbcc",
      economicPosition: 0,
      socialPosition: 0,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      committeeIds: [],
      treasury: 0,
      nationalTaxRate: 0,
      politicalStrength: 0,
      isDefault: false,
      lastPurgeAtTurn: 38,
      createdAt: new Date(),
    } as unknown as PoliticalParty;

    db.collection("characters");
    db.collection("users");
    db.collection("npps");
    db.collection("states");
    db.collection("partyBudget");
    db.collection("gameConfig");

    db.collectionMocks["characters"]!.find.mockReturnValue({
      sort: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks["users"]!.find.mockReturnValue({
      project: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks["npps"]!.find.mockReturnValue({
      sort: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks["states"]!.find.mockReturnValue({ toArray: async () => [] });
    db.collectionMocks["partyBudget"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["gameConfig"]!.findOne.mockResolvedValue(null);

    const result = await getPartyDetail(db as unknown as Db, party);

    expect(result.lastPurgeAtTurn).toBe(38);
    expect(result.currentTurn).toBe(42);
  });

  it("resolves effectivePsCap to the Minor-tier cap (not the full national cap)", async () => {
    const db: MockDb = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    // Minor party with 2 earned regions → cap = 100 + 10×2 = 120 (NOT 280).
    const minor = {
      _id: new ObjectId(),
      sequentialId: 7,
      countryId: "US",
      name: "Democratic Socialists",
      abbreviation: "DSA",
      color: "#aa1133",
      economicPosition: 0,
      socialPosition: 0,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      committeeIds: [],
      treasury: 0,
      nationalTaxRate: 0,
      politicalStrength: 130,
      isDefault: false,
      tier: "minor",
      psCapEarnedRegions: ["CA", "TX"],
      createdAt: new Date(),
    } as unknown as PoliticalParty;

    db.collection("characters");
    db.collection("users");
    db.collection("npps");
    db.collection("states");
    db.collection("partyBudget");
    db.collection("gameConfig");
    db.collectionMocks["characters"]!.find.mockReturnValue({
      sort: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks["users"]!.find.mockReturnValue({
      project: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks["npps"]!.find.mockReturnValue({
      sort: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks["states"]!.find.mockReturnValue({ toArray: async () => [] });
    db.collectionMocks["partyBudget"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["gameConfig"]!.findOne.mockResolvedValue(null);

    const result = await getPartyDetail(db as unknown as Db, minor);

    expect(result.tier).toBe("minor");
    expect(result.effectivePsCap).toBe(120);
  });

  // Ticket #1265: the treasury controls divide national spend estimates by
  // the country's own region count, so partyDetail must supply it (matching
  // the turn engine's divisor, including legacy country-less docs as US).
  it("exposes the country turnout region count for per-region estimates", async () => {
    const db: MockDb = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    const party = {
      _id: new ObjectId(),
      sequentialId: 1,
      countryId: "UK",
      name: "Labour Party",
      abbreviation: "LAB",
      color: "#ff0000",
      economicPosition: -2,
      socialPosition: -1,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      committeeIds: [],
      treasury: 1_000_000,
      nationalTaxRate: 0,
      politicalStrength: 0,
      isDefault: true,
      createdAt: new Date(),
      logoUrl: null,
    } as unknown as PoliticalParty;

    db.collection("characters");
    db.collection("users");
    db.collection("npps");
    db.collection("states");
    db.collection("partyBudget");
    db.collection("gameConfig");
    db.collection("stateDemographicTurnout");
    db.collectionMocks["characters"]!.find.mockReturnValue({
      sort: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks["users"]!.find.mockReturnValue({
      project: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks["npps"]!.find.mockReturnValue({
      sort: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks["states"]!.find.mockReturnValue({ toArray: async () => [] });
    db.collectionMocks["partyBudget"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["gameConfig"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["stateDemographicTurnout"]!.countDocuments.mockResolvedValue(12);

    const result = await getPartyDetail(db as unknown as Db, party);

    expect(result.regionCount).toBe(12);
    // Non-US countries query their own docs only (no legacy $or).
    expect(db.collectionMocks["stateDemographicTurnout"]!.countDocuments).toHaveBeenCalledWith({
      countryId: "UK",
    });
  });

  it("counts legacy country-less turnout docs as US regions", async () => {
    const db: MockDb = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    const party = {
      _id: new ObjectId(),
      sequentialId: 1,
      countryId: "US",
      name: "DEM",
      abbreviation: "DEM",
      color: "#0000ff",
      economicPosition: 0,
      socialPosition: 0,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      committeeIds: [],
      treasury: 0,
      nationalTaxRate: 0,
      politicalStrength: 0,
      isDefault: true,
      createdAt: new Date(),
      logoUrl: null,
    } as unknown as PoliticalParty;

    db.collection("characters");
    db.collection("users");
    db.collection("npps");
    db.collection("states");
    db.collection("partyBudget");
    db.collection("gameConfig");
    db.collection("stateDemographicTurnout");
    db.collectionMocks["characters"]!.find.mockReturnValue({
      sort: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks["users"]!.find.mockReturnValue({
      project: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks["npps"]!.find.mockReturnValue({
      sort: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks["states"]!.find.mockReturnValue({ toArray: async () => [] });
    db.collectionMocks["partyBudget"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["gameConfig"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["stateDemographicTurnout"]!.countDocuments.mockResolvedValue(51);

    const result = await getPartyDetail(db as unknown as Db, party);

    expect(result.regionCount).toBe(51);
    expect(db.collectionMocks["stateDemographicTurnout"]!.countDocuments).toHaveBeenCalledWith({
      $or: [{ countryId: "US" }, { countryId: null }, { countryId: { $exists: false } }],
    });
  });

  // Growth frontier surfaced for the Join control. Exercises the real
  // partyFrontier module, so the reported regions match what the join route
  // will actually enforce.
  describe("frontierRegions", () => {
    function makeParty(): PoliticalParty {
      return {
        _id: new ObjectId(),
        sequentialId: 7,
        countryId: "US",
        name: "Northeast Labor Party",
        abbreviation: "NLP",
        color: "#0000ff",
        economicPosition: 0,
        socialPosition: 0,
        chairId: null,
        viceChairId: null,
        treasurerId: null,
        committeeIds: [],
        treasury: 0,
        nationalTaxRate: 0,
        politicalStrength: 0,
        isDefault: false,
        createdAt: new Date(),
        logoUrl: null,
      } as unknown as PoliticalParty;
    }

    async function detailWithPresence(presence: string[], adjacencyEnabled = true) {
      const db: MockDb = createMockDb();
      const { getDb } = await import("@/lib/mongodb");
      vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
      // createMockDb registers a collection lazily on first access.
      db.collection("characters");
      db.collection("users");
      db.collection("npps");
      db.collection("states");
      db.collection("electedOfficials");
      db.collection("partyBudget");
      db.collection("gameConfig");
      db.collectionMocks["gameConfig"]!.findOne.mockResolvedValue({
        partyAdjacencyEnabled: adjacencyEnabled,
      });
      db.collectionMocks["states"]!.find.mockReturnValue({
        toArray: async () => [{ _id: "NY" }, { _id: "PA" }, { _id: "CA" }],
      });
      db.collectionMocks["characters"]!.distinct.mockResolvedValue(presence);
      return getPartyDetail(db as unknown as Db, makeParty());
    }

    it("reports presence plus one adjacency hop, sorted", async () => {
      const detail = await detailWithPresence(["NY"]);
      expect(detail.frontierRegions).toContain("NY");
      expect(detail.frontierRegions).toContain("PA");
      expect(detail.frontierRegions).not.toContain("CA");
    });

    it("reports every domestic region for the Join control when adjacency is disabled", async () => {
      const detail = await detailWithPresence(["NY"], false);
      expect(detail.frontierRegions).toEqual(["CA", "NY", "PA"]);
    });

    it("reports null for a party with no presence anywhere, meaning unrestricted", async () => {
      const detail = await detailWithPresence([]);
      expect(detail.frontierRegions).toBeNull();
    });
  });
});

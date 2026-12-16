import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/stockExchange/rules/exchangeRegistry", () => ({
  getExchangeApiKey: vi.fn().mockReturnValue("nyse"),
}));

vi.mock("@/lib/db/collections/governmentFormation", () => ({
  getGovernmentFormationsCollection: vi.fn(),
}));

describe("queryCountrySummary", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    ["electedOfficials", "politicalParties", "governmentFormations"].forEach((n) =>
      db.collection(n)
    );
  });

  it("returns null for unknown country code", async () => {
    const { queryCountrySummary } = await import("./economy");
    const result = await queryCountrySummary(db as unknown as Db, "XX" as never);
    expect(result).toBeNull();
  });

  it("returns country name and governmentType for a known country", async () => {
    const { getGovernmentFormationsCollection } =
      await import("@/lib/db/collections/governmentFormation");
    vi.mocked(getGovernmentFormationsCollection).mockReturnValue({
      findOne: vi.fn().mockResolvedValue(null),
    } as never);

    db.collectionMocks.electedOfficials!.findOne.mockResolvedValue(null);
    db.collectionMocks.politicalParties!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    } as never);
    db.collectionMocks.electedOfficials!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    } as never);

    const { queryCountrySummary } = await import("./economy");
    const result = await queryCountrySummary(db as unknown as Db, "US");

    expect(result).not.toBeNull();
    expect(result!.countryId).toBe("US");
    expect(typeof result!.name).toBe("string");
    expect(typeof result!.governmentType).toBe("string");
  });
});

describe("queryCountryEconomy", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    ["centralBanks", "stockExchangeSnapshots", "federalBudget"].forEach((n) => db.collection(n));
  });

  it("returns null for unknown country", async () => {
    const { queryCountryEconomy } = await import("./economy");
    const result = await queryCountryEconomy(db as unknown as Db, "XX" as never);
    expect(result).toBeNull();
  });

  it("prefers the budget's economicFactors.inflationRate over the bank chart series", async () => {
    // `centralBanks.inflationHistory` is a per-turn COPY of the budget field
    // (interestRateSnapshot.ts), so the budget is the source. The bank value
    // here is deliberately wrong so this fails if the copy is read again.
    db.collectionMocks.centralBanks!.findOne.mockResolvedValue({
      _id: "US",
      countryId: "US",
      inflationHistory: [{ turn: 1, rate: 9.9 }],
      interestRateHistory: [],
      gdpGrowthHistory: [],
    });
    db.collectionMocks.federalBudget!.findOne.mockResolvedValue({
      economicFactors: { inflationRate: 0.15 },
    });
    db.collectionMocks.stockExchangeSnapshots!.findOne.mockResolvedValue(null);
    db.collectionMocks.states = db.collection("states");

    const { queryCountryEconomy } = await import("./economy");
    const result = await queryCountryEconomy(db as unknown as Db, "US");

    expect(result!.inflation).toBe(0.15);
  });

  it("adds authoritative fiscal and regional macro data", async () => {
    db.collectionMocks.centralBanks!.findOne.mockResolvedValue(null);
    db.collectionMocks.stockExchangeSnapshots!.findOne.mockResolvedValue(null);
    db.collectionMocks.federalBudget!.findOne.mockResolvedValue({
      countryId: "US",
      currencyCode: "USD",
      gdp: 99,
      gdpSmoothed: 1_000_000_000,
      debt: { principal: 500_000_000 },
      debtToGdpRatio: 0.5,
      creditRating: "AAA",
      revenue: { total: 120_000_000 },
      spending: { total: 100_000_000 },
      economicFactors: { inflationRate: 2 },
      investorConfidence: 73,
    });
    db.collection("states").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { population: 600_000, gdp: 600 },
        { population: 400_000, gdp: 400 },
      ]),
    } as never);

    const { queryCountryEconomy } = await import("./economy");
    const result = await queryCountryEconomy(db as unknown as Db, "US");

    expect(result).toMatchObject({
      currencyCode: "USD",
      population: 1_000_000,
      gdp: 1_000_000_000,
      gdpPerCapita: 1000,
      budgetBalance: 20_000_000,
      budgetBalancePctGdp: 2,
      investorConfidence: 73,
      debt: { principal: 500_000_000, debtToGdpRatio: 0.5, creditRating: "AAA" },
    });
  });

  it("falls back to the bank history when the budget carries no rate", async () => {
    db.collectionMocks.centralBanks!.findOne.mockResolvedValue({
      _id: "US",
      countryId: "US",
      inflationHistory: [{ turn: 1, rate: 2.2 }],
      interestRateHistory: [],
      gdpGrowthHistory: [],
    });
    db.collectionMocks.federalBudget!.findOne.mockResolvedValue({});
    db.collectionMocks.stockExchangeSnapshots!.findOne.mockResolvedValue(null);

    const { queryCountryEconomy } = await import("./economy");
    const result = await queryCountryEconomy(db as unknown as Db, "US");

    expect(result!.inflation).toBe(2.2);
  });

  it("prefers the live budget growth figure over the hourly history", async () => {
    db.collectionMocks.centralBanks!.findOne.mockResolvedValue({
      _id: "US",
      countryId: "US",
      inflationHistory: [],
      interestRateHistory: [],
      gdpGrowthHistory: [{ turn: 1, rate: 1.5 }],
    });
    db.collectionMocks.federalBudget!.findOne.mockResolvedValue({
      economicFactors: { gdpGrowth: 1.62 },
    });
    db.collectionMocks.stockExchangeSnapshots!.findOne.mockResolvedValue(null);

    const { queryCountryEconomy } = await import("./economy");
    const withBudget = await queryCountryEconomy(db as unknown as Db, "US");
    expect(withBudget!.gdpGrowth).toBe(1.62);

    db.collectionMocks.federalBudget!.findOne.mockResolvedValue({});
    const withoutBudget = await queryCountryEconomy(db as unknown as Db, "US");
    expect(withoutBudget!.gdpGrowth).toBe(1.5);
  });

  it("returns the budget rate for a country that has no central bank", async () => {
    // BAL, BLR and UKR each hold a budget but no centralBanks document, so the
    // old bank-only read returned null while the site showed a real rate.
    db.collectionMocks.centralBanks!.findOne.mockResolvedValue(null);
    db.collectionMocks.federalBudget!.findOne.mockResolvedValue({
      economicFactors: { inflationRate: 0.5 },
    });
    db.collectionMocks.stockExchangeSnapshots!.findOne.mockResolvedValue(null);

    const { queryCountryEconomy } = await import("./economy");
    const result = await queryCountryEconomy(db as unknown as Db, "US");

    expect(result!.inflation).toBe(0.5);
  });

  it("caps rateHistory at 12 entries", async () => {
    db.collectionMocks.centralBanks!.findOne.mockResolvedValue({
      _id: "US",
      countryId: "US",
      primeRate: 4.5,
      chairCharacterName: "Dr. Janet",
      chairCharacterId: null,
      interestRateHistory: Array.from({ length: 20 }, (_, i) => ({ turn: i + 1, rate: 4.0 })),
      inflationHistory: Array.from({ length: 20 }, (_, i) => ({ turn: i + 1, rate: 2.0 })),
      gdpGrowthHistory: Array.from({ length: 20 }, (_, i) => ({ turn: i + 1, rate: 1.5 })),
    });
    db.collectionMocks.stockExchangeSnapshots!.findOne.mockResolvedValue(null);

    const { queryCountryEconomy } = await import("./economy");
    const result = await queryCountryEconomy(db as unknown as Db, "US");

    expect(result).not.toBeNull();
    expect(result!.rateHistory.length).toBeLessThanOrEqual(12);
    expect(result!.inflationHistory.length).toBeLessThanOrEqual(12);
    expect(result!.gdpGrowthHistory.length).toBeLessThanOrEqual(12);
  });

  it("computes totalMarketCap from snapshot listings", async () => {
    db.collectionMocks.centralBanks!.findOne.mockResolvedValue({
      _id: "US",
      countryId: "US",
      primeRate: 5.0,
      chairCharacterName: null,
      chairCharacterId: null,
      interestRateHistory: [],
      inflationHistory: [],
      gdpGrowthHistory: [],
    });
    db.collectionMocks.stockExchangeSnapshots!.findOne.mockResolvedValue({
      _id: "nyse",
      exchangeName: "NYSE",
      listings: [
        { marketCap: 1000, priceChange1h: 1.0, priceChange24h: 2.0 },
        { marketCap: 2000, priceChange1h: 0.5, priceChange24h: -1.0 },
      ],
    });

    const { queryCountryEconomy } = await import("./economy");
    const result = await queryCountryEconomy(db as unknown as Db, "US");

    expect(result!.stockMarket.totalMarketCap).toBe(3000);
  });
});

describe("queryLegislature", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    ["electedOfficials", "politicalParties", "bills"].forEach((n) => db.collection(n));
  });

  it("returns null for unknown country", async () => {
    const { queryLegislature } = await import("./economy");
    const result = await queryLegislature(db as unknown as Db, "XX" as never);
    expect(result).toBeNull();
  });

  it("reads Bulgaria's chamber name and size from the 1991 transition state", async () => {
    db.collection("gameState").findOne.mockResolvedValue({ preset: "1991-default" });
    db.collection("countryGameStates").findOne.mockResolvedValue({ _id: "BG" });
    const { queryLegislature } = await import("./economy");
    const grand = await queryLegislature(db as unknown as Db, "BG");
    expect(grand).toMatchObject({ chamber: "Grand National Assembly", totalSeats: 400 });

    db.collection("countryGameStates").findOne.mockResolvedValue({
      _id: "BG",
      bgOrdinaryAssemblySinceTurn: 41,
    });
    const ordinary = await queryLegislature(db as unknown as Db, "BG");
    expect(ordinary).toMatchObject({ chamber: "National Assembly", totalSeats: 240 });
  });

  it("limits pendingBills and recentlyPassed to 5 each", async () => {
    db.collectionMocks.electedOfficials!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    } as never);
    db.collectionMocks.politicalParties!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    } as never);

    const pendingBills = Array.from({ length: 5 }, (_, i) => ({
      _id: `bill${i}`,
      title: `Pending Bill ${i}`,
      sponsorName: "Jane",
      status: "committee",
      countryId: "US",
      proposedAt: new Date("2025-01-01"),
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
    }));
    const passedBills = Array.from({ length: 5 }, (_, i) => ({
      _id: `pbill${i}`,
      title: `Passed Bill ${i}`,
      sponsorName: "Jane",
      status: "enacted",
      countryId: "US",
      enactedAt: new Date("2025-01-01"),
      votesFor: 260,
      votesAgainst: 175,
      votesAbstain: 0,
    }));

    db.collectionMocks
      .bills!.find.mockReturnValueOnce({
        sort: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        toArray: vi.fn().mockResolvedValue(pendingBills),
      } as never)
      .mockReturnValueOnce({
        sort: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        toArray: vi.fn().mockResolvedValue(passedBills),
      } as never);

    const { queryLegislature } = await import("./economy");
    const result = await queryLegislature(db as unknown as Db, "US");

    expect(result).not.toBeNull();
    expect(result!.pendingBills.length).toBeLessThanOrEqual(5);
    expect(result!.recentlyPassed.length).toBeLessThanOrEqual(5);
  });
});

describe("Bulgarian public mandate presentation", () => {
  it.each([
    [undefined, undefined, 400, "Grand National Assembly", undefined, undefined],
    [26, undefined, 400, "Continued National Assembly", 26, undefined],
    [26, 41, 240, "National Assembly", 26, 27],
    [undefined, undefined, 400, "Caretaker National Assembly", 26, undefined],
    [26, undefined, 400, "Caretaker National Assembly", 26, 27],
  ] as const)(
    "shows continuation%s and ordinary%s with%s weighted mandates",
    async (continuation, ordinary, seats, name, constitution, dissolution) => {
      const db = createInMemoryDb();
      db.seed("gameState", [{ _id: "current", preset: "1991-default", currentTurn: 42 }]);
      db.seed("countryGameStates", [
        {
          _id: "BG",
          ...(continuation != null ? { bgGrandAssemblyContinuationSinceTurn: continuation } : {}),
          ...(ordinary != null ? { bgOrdinaryAssemblySinceTurn: ordinary } : {}),
          ...(constitution != null ? { bgConstitution1991SinceTurn: constitution } : {}),
          ...(dissolution != null ? { bgGrandAssemblyDissolutionSinceTurn: dissolution } : {}),
        },
      ]);
      db.seed("countryState", [{ _id: "BG", governmentType: "parliamentaryRepublic" }]);
      db.seed("states", [{ _id: "BG_TEST", countryId: "BG", houseDistricts: seats }]);
      db.seed("electedOfficials", [
        {
          _id: new ObjectId(),
          countryId: "BG",
          officeType: "assemblyDeputy",
          party: "1",
          seatsHeld: seats - 1,
          nppId: new ObjectId(),
        },
        {
          _id: new ObjectId(),
          countryId: "BG",
          officeType: "assemblyDeputy",
          party: "2",
          seatsHeld: 1,
          characterId: new ObjectId(),
        },
        {
          _id: new ObjectId(),
          countryId: "BG",
          officeType: "president",
          party: "3",
          seatsHeld: 100,
          nppId: new ObjectId(),
        },
      ]);
      db.seed("politicalParties", [
        { _id: new ObjectId(), countryId: "BG", sequentialId: "1", name: "Synthetic majority" },
        { _id: new ObjectId(), countryId: "BG", sequentialId: "2", name: "Synthetic deputy" },
      ]);
      const { getGovernmentFormationsCollection } =
        await import("@/lib/db/collections/governmentFormation");
      vi.mocked(getGovernmentFormationsCollection).mockReturnValue({
        findOne: vi.fn().mockResolvedValue(null),
      } as never);
      const { queryLegislature, queryCountrySummary } = await import("./economy");
      const legislature = await queryLegislature(db as unknown as Db, "BG");
      expect(legislature).toMatchObject({ chamber: name, totalSeats: seats });
      expect(legislature!.composition.map((row) => row.seats)).toEqual([seats - 1, 1]);
      const summary = await queryCountrySummary(db as unknown as Db, "BG");
      expect(summary!.legislatureComposition.map((row) => row.seats)).toEqual([seats - 1, 1]);
      expect(summary!.legislatureComposition[0].seatPct).toBe(seats === 400 ? 99.8 : 99.6);
    }
  );
});

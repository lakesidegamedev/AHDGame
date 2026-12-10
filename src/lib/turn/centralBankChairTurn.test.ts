import { processCentralBankChairTurn } from "./centralBankChairTurn";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(),
}));

// Mock countries config
// Partial mock: only COUNTRY_CONFIGS is stubbed, everything else falls through
// to the real module. A bare factory silently drops every other export, which
// broke this file when `getCountryDisplayName` was added and picked up by
// `worldEntityManifest` (#3745).
vi.mock("@/lib/constants/countries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/constants/countries")>();
  return {
    ...actual,
    // Override only the US central-bank shape this suite asserts on. The other
    // countries stay real: a bare factory dropped every other export (breaking
    // this file when `getCountryDisplayName` was added, #3745), and replacing
    // COUNTRY_CONFIGS wholesale desynced it from the real COUNTRY_ORDER that
    // `worldEntityManifest` walks.
    COUNTRY_CONFIGS: {
      ...actual.COUNTRY_CONFIGS,
      US: {
        ...actual.COUNTRY_CONFIGS.US,
        id: "US",
        governmentType: "presidential",
        centralBank: { name: "Federal Reserve", defaultPrimeRate: 3 },
      },
    },
  };
});

vi.mock("@/lib/constants/nationalScope", () => ({
  getNationalDocId: (countryId: string) =>
    countryId === "US" ? "federal" : `${countryId.toLowerCase()}_national`,
}));

// Spy on the NPP auto-rate module so we can assert it is invoked for npp chairs
// and NOT invoked for character chairs.
const processNppChairAutoRateMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/nppAutonomy/nppChairAutoRate", () => ({
  processNppChairAutoRate: processNppChairAutoRateMock,
  processNppCurrencyDefence: vi.fn(async () => "none"),
}));

describe("processCentralBankChairTurn", () => {
  const chairCharacterId = new ObjectId();

  let testBanks: unknown[] = [];
  let testBudgetInflation = 2.0;
  let testGdpGrowth = 2.0;

  const collectionMocks = new Map<
    string,
    {
      find: ReturnType<typeof vi.fn>;
      findOne: ReturnType<typeof vi.fn>;
      updateOne: ReturnType<typeof vi.fn>;
      bulkWrite: ReturnType<typeof vi.fn>;
    }
  >();

  function getCollectionMock(name: string) {
    if (!collectionMocks.has(name)) {
      collectionMocks.set(name, {
        find: vi.fn(),
        findOne: vi.fn().mockResolvedValue(null),
        updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
        bulkWrite: vi.fn().mockResolvedValue({ ok: 1 }),
      });
    }
    return collectionMocks.get(name)!;
  }

  let mockDb: Record<string, unknown>;

  beforeEach(() => {
    vi.clearAllMocks();
    collectionMocks.clear();
    processNppChairAutoRateMock.mockResolvedValue(undefined);
    getCollectionMock("states").find.mockReturnValue({ toArray: async () => [] });
    testBudgetInflation = 2.0;
    testGdpGrowth = 2.0;
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        chairCharacterId,
        chairCharacterName: "Test Chair",
        primeRate: 3.0,
        chairInfamy: 0,
      },
    ];

    getCollectionMock("centralBanks").find.mockImplementation((filter: Record<string, unknown>) => {
      if (Object.keys(filter).length === 0) {
        return { project: vi.fn().mockReturnThis(), toArray: vi.fn().mockResolvedValue(testBanks) };
      }
      return { project: vi.fn().mockReturnThis(), toArray: vi.fn().mockResolvedValue([]) };
    });
    getCollectionMock("centralBanks").bulkWrite.mockImplementation((ops: Array<unknown>) =>
      Promise.resolve({ ok: 1, matchedCount: ops.length, modifiedCount: ops.length })
    );
    getCollectionMock("characters").bulkWrite.mockImplementation((ops: Array<unknown>) =>
      Promise.resolve({ ok: 1, matchedCount: ops.length, modifiedCount: ops.length })
    );

    getCollectionMock("federalBudget").find.mockImplementation(
      (filter: Record<string, unknown>) => {
        if (filter._id && typeof filter._id === "object" && "$in" in filter._id) {
          const ids = (filter._id as { $in: string[] }).$in;
          if (ids.includes("federal")) {
            return {
              toArray: vi
                .fn()
                .mockResolvedValue([
                  { _id: "federal", economicFactors: { inflationRate: testBudgetInflation } },
                ]),
            };
          }
        }
        return { toArray: vi.fn().mockResolvedValue([]) };
      }
    );

    // SP5: national economic rollups are read from macroMetrics.
    getCollectionMock("macroMetrics").find.mockImplementation((filter: Record<string, unknown>) => {
      if (filter._id && typeof filter._id === "object" && "$in" in filter._id) {
        const ids = (filter._id as { $in: string[] }).$in;
        if (ids.some((id) => id === "federal" || id.endsWith("_national"))) {
          return {
            toArray: vi
              .fn()
              .mockResolvedValue([
                { _id: "federal", economic: { gdpGrowth: { value: testGdpGrowth } } },
              ]),
          };
        }
      }
      return { toArray: vi.fn().mockResolvedValue([]) };
    });

    mockDb = {
      collection: vi.fn().mockImplementation((name: string) => getCollectionMock(name)),
    };
  });

  it("does not change infamy at target inflation and target growth", async () => {
    const result = await processCentralBankChairTurn(mockDb as never, 100);

    expect(result.banksProcessed).toBe(1);
    expect(result.chairsPenalized).toBe(0);
    expect(result.bankWritesMatched).toBe(1);
    expect(result.bankWritesModified).toBe(1);

    const centralBanksMock = getCollectionMock("centralBanks");
    expect(centralBanksMock.bulkWrite).toHaveBeenCalledTimes(1);
    const [bankOps] = centralBanksMock.bulkWrite.mock.calls[0] as [
      Array<{ updateOne: { filter: { _id: string }; update: { $set: { chairInfamy: number } } } }>,
    ];
    const bankUpdate = bankOps[0].updateOne;
    expect(bankUpdate.filter._id).toBe("US");
    expect(bankUpdate.update.$set.chairInfamy).toBeCloseTo(0, 2);

    // An unpenalized chair gets no character write: the chair's national
    // influence is the cabinet tier, granted by the action refresh.
    const charMock = getCollectionMock("characters");
    expect(charMock.bulkWrite).not.toHaveBeenCalled();
  });

  it("pays resolve relief for the modern neutral rate at target CPI", async () => {
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        chairCharacterId,
        primeRate: 3,
        chairInfamy: 20,
        resolveStreak: 2,
      },
    ];

    await processCentralBankChairTurn(mockDb as never, 100);

    const [bankOps] = getCollectionMock("centralBanks").bulkWrite.mock.calls[0] as [
      Array<{
        updateOne: {
          update: { $set: { chairInfamy: number; resolveStreak: number } };
        };
      }>,
    ];
    expect(bankOps[0].updateOne.update.$set.resolveStreak).toBe(0);
    expect(bankOps[0].updateOne.update.$set.chairInfamy).toBeCloseTo(12.783333, 2);
  });

  it("does not pay resolve relief for a below-neutral rate at target CPI", async () => {
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        chairCharacterId,
        primeRate: 2.5,
        chairInfamy: 20,
        resolveStreak: 2,
      },
    ];
    await processCentralBankChairTurn(mockDb as never, 101);
    const [bankOps] = getCollectionMock("centralBanks").bulkWrite.mock.calls[0] as [
      Array<{
        updateOne: {
          update: { $set: { chairInfamy: number; resolveStreak: number } };
        };
      }>,
    ];
    expect(bankOps[0].updateOne.update.$set.resolveStreak).toBe(0);
    expect(bankOps[0].updateOne.update.$set.chairInfamy).toBeCloseTo(18.783333, 2);
  });

  it("holds shared-authority scrutiny and streak when a currency member is missing", async () => {
    const { getEraMonetaryBaseline } = await import("@/lib/constants/monetaryEra");
    const { MONETARY_BASELINES } = await import("@/lib/constants/currencies");
    const { getInflationTarget } = await import("@/lib/budget/inflation");
    const { getGdpAnchorRate } = await import("@/lib/currency/gdpAnchorRate");
    const { getNationalBudgetId } = await import("@/lib/bonds/sovereign");
    const { planEuroSettlement } = await import("@/lib/currency/euro/rules");
    const union = planEuroSettlement({
      year: 1999,
      turn: 385,
      preset: "1991-default",
      europeanMembers: ["DE", "IE"],
      consentedCountries: ["DE", "IE"],
      rates: { EUR: 0.85, IEP: 0.7 },
    }).union;
    const neutralRate =
      getEraMonetaryBaseline("DE", 1999)?.neutralPrimeRate ??
      MONETARY_BASELINES.DE.neutralPrimeRate;
    const targetInflation = getInflationTarget("DE", 1999);
    testBanks = [
      {
        _id: "ECB",
        countryId: "DE",
        chairMode: "character",
        chairCharacterId,
        primeRate: neutralRate,
        chairInfamy: 30,
        resolveStreak: 2,
      },
    ];
    getCollectionMock("centralBanks").findOne.mockResolvedValue(testBanks[0]);
    getCollectionMock("gameState").findOne.mockResolvedValue({
      currentYear: 1999,
      startingYear: 1991,
      preset: "1991-default",
      euroMonetaryUnion: union,
    });
    getCollectionMock("federalBudget").find.mockReturnValue({
      toArray: async () => [
        {
          _id: getNationalBudgetId("DE"),
          gdp: 100 / getGdpAnchorRate("DE", "1991-default"),
          economicFactors: { inflationRate: targetInflation },
        },
      ],
    });
    getCollectionMock("macroMetrics").find.mockReturnValue({
      toArray: async () => [{ _id: "de_national", economic: { gdpGrowth: { value: 2 } } }],
    });

    await processCentralBankChairTurn(mockDb as never, 385);

    const [bankOps] = getCollectionMock("centralBanks").bulkWrite.mock.calls[0] as [
      Array<{
        updateOne: {
          filter: { _id: string };
          update: { $set: { chairInfamy: number; resolveStreak: number } };
        };
      }>,
    ];
    expect(bankOps).toHaveLength(1);
    expect(bankOps[0].updateOne.filter._id).toBe("ECB");
    expect(bankOps[0].updateOne.update.$set.chairInfamy).toBe(30);
    expect(bankOps[0].updateOne.update.$set.resolveStreak).toBe(2);

    const [charOps] = getCollectionMock("characters").bulkWrite.mock.calls[0] as [
      Array<{ updateOne: { update: { $inc: { actions?: number } } } }>,
    ];
    expect(charOps[0].updateOne.update.$inc).toEqual({ actions: -1.5 });
  });

  it("increases infamy with high inflation", async () => {
    testBudgetInflation = 8.0;

    await processCentralBankChairTurn(mockDb as never, 100);

    // Six points from target gives 5.5 scrutiny outside the half-point band.
    const centralBanksMock = getCollectionMock("centralBanks");
    const [bankOps] = centralBanksMock.bulkWrite.mock.calls[0] as [
      Array<{ updateOne: { update: { $set: { chairInfamy: number } } } }>,
    ];
    expect(bankOps[0].updateOne.update.$set.chairInfamy).toBeCloseTo(5.5, 2);
  });

  it("increases infamy with low growth", async () => {
    testGdpGrowth = -1.0;

    await processCentralBankChairTurn(mockDb as never, 100);

    // Target inflation gives 0.25 relief; low growth adds 1.5.
    const centralBanksMock = getCollectionMock("centralBanks");
    const [bankOps] = centralBanksMock.bulkWrite.mock.calls[0] as [
      Array<{ updateOne: { update: { $set: { chairInfamy: number } } } }>,
    ];
    expect(bankOps[0].updateOne.update.$set.chairInfamy).toBeCloseTo(1.25, 2);
  });

  it("debits actions when infamy > 25", async () => {
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        chairCharacterId,
        chairCharacterName: "Test Chair",
        primeRate: 3.0,
        chairInfamy: 30,
      },
    ];

    const result = await processCentralBankChairTurn(mockDb as never, 100);

    // After decay: 30 * 0.95 = 28.5 (still > 25), so penalty applies
    expect(result.chairsPenalized).toBe(1);

    const charMock = getCollectionMock("characters");
    const [charOps] = charMock.bulkWrite.mock.calls[0] as [
      Array<{ updateOne: { update: { $inc: { nationalInfluence?: number; actions: number } } } }>,
    ];
    expect(charOps[0].updateOne.update.$inc.nationalInfluence).toBeUndefined();
    expect(charOps[0].updateOne.update.$inc.actions).toBe(-1.5);
  });

  it("decreases infamy when growth offsets below-target inflation", async () => {
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        chairCharacterId,
        chairCharacterName: "Test Chair",
        primeRate: 3.0,
        chairInfamy: 20,
      },
    ];

    testBudgetInflation = 1.0;
    testGdpGrowth = 4.0;

    await processCentralBankChairTurn(mockDb as never, 100);

    // decay: 20 * 0.95 = 19
    // Inflation contributes +0.5; growth contributes -1.0.
    // dampener: max(0.1, 1 - 20/150) = 0.8667
    // Dampened net delta: -0.5 * 0.8667.
    // New scrutiny is 19 - 0.4333.
    const centralBanksMock = getCollectionMock("centralBanks");
    const [bankOps] = centralBanksMock.bulkWrite.mock.calls[0] as [
      Array<{ updateOne: { update: { $set: { chairInfamy: number } } } }>,
    ];
    expect(bankOps[0].updateOne.update.$set.chairInfamy).toBeCloseTo(18.566667, 2);
  });

  it("clamps infamy to 0-100", async () => {
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        chairCharacterId,
        chairCharacterName: "Test Chair",
        primeRate: 3.0,
        chairInfamy: 1,
      },
    ];

    testBudgetInflation = 2.0;
    testGdpGrowth = 5.0;

    await processCentralBankChairTurn(mockDb as never, 100);

    // decay: 1 * 0.95 = 0.95
    // On-target inflation and strong growth both reduce scrutiny.
    // The dampened relief exceeds 0.95, so the floor applies.
    const centralBanksMock = getCollectionMock("centralBanks");
    const [bankOps] = centralBanksMock.bulkWrite.mock.calls[0] as [
      Array<{ updateOne: { update: { $set: { chairInfamy: number } } } }>,
    ];
    expect(bankOps[0].updateOne.update.$set.chairInfamy).toBe(0);
  });

  it("records high-scrutiny diagnostics and decays 100 when net delta is below decay", async () => {
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        chairCharacterId,
        chairCharacterName: "Test Chair",
        primeRate: 3.0,
        chairInfamy: 100,
      },
    ];
    testBudgetInflation = 1.95;
    testGdpGrowth = 0.483;

    const result = await processCentralBankChairTurn(mockDb as never, 100);

    const centralBanksMock = getCollectionMock("centralBanks");
    const [bankOps] = centralBanksMock.bulkWrite.mock.calls[0] as [
      Array<{ updateOne: { update: { $set: { chairInfamy: number } } } }>,
    ];
    expect(bankOps[0].updateOne.update.$set.chairInfamy).toBeCloseTo(95.5335, 4);
    expect(result.highScrutinyDiagnostics).toEqual([
      expect.objectContaining({
        bankId: "US",
        countryId: "US",
        previousInfamy: 100,
        newInfamy: expect.closeTo(95.5335, 4),
        inflationRate: 1.95,
        targetInflation: 2,
        gdpGrowth: 0.483,
        scrutinyDelta: expect.closeTo(0.5335, 4),
      }),
    ]);
  });

  it("decays from the 100 cap when stored scrutiny is over cap", async () => {
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        chairCharacterId,
        chairCharacterName: "Test Chair",
        primeRate: 3.0,
        chairInfamy: 115,
      },
    ];
    testBudgetInflation = 2.0;
    testGdpGrowth = 2.0;

    await processCentralBankChairTurn(mockDb as never, 100);

    const centralBanksMock = getCollectionMock("centralBanks");
    const [bankOps] = centralBanksMock.bulkWrite.mock.calls[0] as [
      Array<{ updateOne: { update: { $set: { chairInfamy: number } } } }>,
    ];
    expect(bankOps[0].updateOne.update.$set.chairInfamy).toBeCloseTo(94.916667, 2);
  });

  it("can score scrutiny against a country-specific inflation target", async () => {
    const { computeScrutinyDelta } = await import("./centralBankChairTurn");

    expect(computeScrutinyDelta(6.0, 2.0, 0, 6.0)).toBeCloseTo(-0.25, 6);
    expect(computeScrutinyDelta(22.0, 2.0, 0, 6.0)).toBeGreaterThan(0);
  });

  it("skips banks without a chair", async () => {
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        chairCharacterId: null,
        chairCharacterName: null,
        primeRate: 3.0,
        chairInfamy: 10,
      },
    ];

    const result = await processCentralBankChairTurn(mockDb as never, 100);

    expect(result.banksProcessed).toBe(1);
    // Only bank update, no character update
    const centralBanksMock = getCollectionMock("centralBanks");
    expect(centralBanksMock.bulkWrite).toHaveBeenCalledTimes(1);
    const charMock = getCollectionMock("characters");
    expect(charMock.bulkWrite).toHaveBeenCalledTimes(0);
  });

  it("runs the NPP auto-rate for npp chairs and skips the character NPI/debit path", async () => {
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        // NPP technocrat: no character chair, chairMode === "npp"
        chairCharacterId: null,
        chairCharacterName: null,
        chairMode: "npp",
        primeRate: 3.0,
        lastRateChangeTurn: 50,
        chairInfamy: 10,
      },
    ];

    const result = await processCentralBankChairTurn(mockDb as never, 100);

    expect(result.banksProcessed).toBe(1);
    // chairInfamy is still decayed + written for display transparency.
    const centralBanksMock = getCollectionMock("centralBanks");
    expect(centralBanksMock.bulkWrite).toHaveBeenCalledTimes(1);
    const [bankOps] = centralBanksMock.bulkWrite.mock.calls[0] as [
      Array<{ updateOne: { filter: { _id: string }; update: { $set: { chairInfamy: number } } } }>,
    ];
    expect(bankOps[0].updateOne.filter._id).toBe("US");

    // NPP auto-rate invoked with (db, bank, countryId, currentTurn).
    expect(processNppChairAutoRateMock).toHaveBeenCalledTimes(1);
    const [dbArg, bankArg, countryArg, turnArg] = processNppChairAutoRateMock.mock.calls[0] as [
      unknown,
      { _id: string; chairMode: string },
      string,
      number,
    ];
    expect(dbArg).toBe(mockDb);
    expect(bankArg._id).toBe("US");
    expect(bankArg.chairMode).toBe("npp");
    expect(countryArg).toBe("US");
    expect(turnArg).toBe(100);

    // Character-side NPI bonus / action debit MUST NOT run.
    const charMock = getCollectionMock("characters");
    expect(charMock.bulkWrite).toHaveBeenCalledTimes(0);
  });

  it.each([
    { alignment: "hawk", primeRate: 8.25 },
    { alignment: "dove", primeRate: 4.5 },
  ] as const)(
    "recovers credibility at the stored $alignment chair target through the projected read",
    async ({ alignment, primeRate }) => {
      const bank = {
        _id: "US",
        countryId: "US",
        chairCharacterId: null,
        chairMode: "npp",
        chairAlignment: alignment,
        primeRate,
        chairInfamy: 20,
        resolveStreak: 2,
      };
      testBudgetInflation = 5;
      getCollectionMock("centralBanks").find.mockReturnValue({
        project: (projection: Record<string, unknown>) => ({
          toArray: async () => [
            Object.fromEntries(Object.entries(bank).filter(([key]) => projection[key])),
          ],
        }),
      });

      await processCentralBankChairTurn(mockDb as never, 100);

      const [operations] = getCollectionMock("centralBanks").bulkWrite.mock.calls[0];
      expect(operations[0].updateOne.update.$set).toMatchObject({
        resolveStreak: 0,
        chairInfamy: expect.closeTo(15.5, 2),
      });
      expect(getCollectionMock("characters").bulkWrite).not.toHaveBeenCalled();
    }
  );

  it("does not invoke the NPP auto-rate for character-mode chairs", async () => {
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        chairCharacterId,
        chairCharacterName: "Test Chair",
        chairMode: "character",
        primeRate: 3.0,
        chairInfamy: 0,
      },
    ];

    await processCentralBankChairTurn(mockDb as never, 100);

    // Character-chair path runs; an unpenalized chair needs no character write.
    const charMock = getCollectionMock("characters");
    expect(charMock.bulkWrite).not.toHaveBeenCalled();
    // NPP auto-rate NOT invoked.
    expect(processNppChairAutoRateMock).not.toHaveBeenCalled();
  });

  it("runs the NPP auto-rate when no governors are seated", async () => {
    // Ticket #1238 follow-up: with no governors seated, the committee owns
    // nothing, so an autonomous (NPP) chair holds the rate directly.
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        chairCharacterId: null,
        chairCharacterName: null,
        chairMode: "npp",
        primeRate: 3.0,
        lastRateChangeTurn: 50,
        chairInfamy: 10,
        // The chair seat and all governor seats are vacant, so the board is dead.
        fomcBoard: [
          { seatId: "seat-1", isChair: true, occupantType: "vacant" },
          { seatId: "seat-2", occupantType: "vacant" },
          { seatId: "seat-3", occupantType: "vacant" },
          { seatId: "seat-4", occupantType: "vacant" },
          { seatId: "seat-5", occupantType: "vacant" },
          { seatId: "seat-6", occupantType: "vacant" },
          { seatId: "seat-7", occupantType: "vacant" },
        ],
      },
    ];

    await processCentralBankChairTurn(mockDb as never, 100);

    expect(processNppChairAutoRateMock).toHaveBeenCalledTimes(1);
    const charMock = getCollectionMock("characters");
    expect(charMock.bulkWrite).toHaveBeenCalledTimes(0);
  });

  it("skips the NPP auto-rate on a committee that can still carry a motion", async () => {
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        chairCharacterId: null,
        chairCharacterName: null,
        chairMode: "npp",
        primeRate: 3.0,
        lastRateChangeTurn: 50,
        chairInfamy: 10,
        // 4 of 7 seated: the committee is functional and owns the rate.
        fomcBoard: [
          { seatId: "seat-1", isChair: true, occupantType: "npp", nppId: new ObjectId() },
          { seatId: "seat-2", occupantType: "npp", nppId: new ObjectId() },
          { seatId: "seat-3", occupantType: "npp", nppId: new ObjectId() },
          { seatId: "seat-4", occupantType: "npp", nppId: new ObjectId() },
          { seatId: "seat-5", occupantType: "vacant" },
          { seatId: "seat-6", occupantType: "vacant" },
          { seatId: "seat-7", occupantType: "vacant" },
        ],
      },
    ];

    await processCentralBankChairTurn(mockDb as never, 100);

    expect(processNppChairAutoRateMock).not.toHaveBeenCalled();
  });

  it("sets one common NPP rate from member GDP weights while retaining national governor offices", async () => {
    const { planEuroSettlement } = await import("@/lib/currency/euro/rules");
    const { getGdpAnchorRate } = await import("@/lib/currency/gdpAnchorRate");
    const { getNationalBudgetId } = await import("@/lib/bonds/sovereign");
    const union = planEuroSettlement({
      year: 1999,
      turn: 385,
      preset: "1991-default",
      europeanMembers: ["DE", "IE"],
      consentedCountries: ["DE", "IE"],
      rates: { EUR: 0.85, IEP: 0.7 },
    }).union;
    testBanks = [
      { _id: "ECB", countryId: "DE", chairMode: "npp", primeRate: 3 },
      { _id: "IE", countryId: "IE", chairMode: "npp", primeRate: 5 },
    ];
    getCollectionMock("gameState").findOne.mockResolvedValue({
      currentYear: 1999,
      startingYear: 1991,
      preset: "1991-default",
      euroMonetaryUnion: union,
    });
    getCollectionMock("federalBudget").find.mockReturnValue({
      toArray: async () => [
        {
          _id: getNationalBudgetId("DE"),
          gdp: 100 / getGdpAnchorRate("DE", "1991-default"),
          economicFactors: { inflationRate: 2 },
        },
        {
          _id: getNationalBudgetId("IE"),
          gdp: 300 / getGdpAnchorRate("IE", "1991-default"),
          economicFactors: { inflationRate: 6 },
        },
      ],
    });
    getCollectionMock("macroMetrics").find.mockReturnValue({
      toArray: async () => [
        { _id: "de_national", economic: { gdpGrowth: { value: 4 } } },
        { _id: "ie_national", economic: { gdpGrowth: { value: 0 } } },
      ],
    });
    getCollectionMock("centralBanks").findOne.mockResolvedValue({ _id: "ECB", primeRate: 3 });
    const result = await processCentralBankChairTurn(mockDb as never, 385);
    expect(result.banksProcessed).toBe(2);
    expect(processNppChairAutoRateMock).toHaveBeenCalledTimes(1);
    expect(processNppChairAutoRateMock.mock.calls[0][1]._id).toBe("ECB");
    expect(processNppChairAutoRateMock.mock.calls[0][7]).toMatchObject({
      inflationRate: 5,
      gdpGrowth: 1,
    });
    processNppChairAutoRateMock.mockClear();
    getCollectionMock("federalBudget").find.mockReturnValue({ toArray: async () => [] });
    await processCentralBankChairTurn(mockDb as never, 386);
    expect(processNppChairAutoRateMock).not.toHaveBeenCalled();
  });

  it("treats absent chairMode as the character path (backward-compatible)", async () => {
    testBanks = [
      {
        _id: "US",
        countryId: "US",
        chairCharacterId,
        chairCharacterName: "Test Chair",
        // chairMode omitted — must fall through to the character path
        primeRate: 3.0,
        chairInfamy: 0,
      },
    ];

    await processCentralBankChairTurn(mockDb as never, 100);

    const charMock = getCollectionMock("characters");
    expect(charMock.bulkWrite).not.toHaveBeenCalled();
    expect(processNppChairAutoRateMock).not.toHaveBeenCalled();
  });

  it("operates the PR #8607 toolkit (guidance, reserves, IORB, ON RRP) for autonomous NPP chairs", async () => {
    testBanks = [
      {
        _id: "CA",
        countryId: "CA",
        chairCharacterId: null,
        chairMode: "npp",
        chairAlignment: "hawk",
        primeRate: 12.75,
        chairInfamy: 15,
        externalBroadMoney: 4_000_000_000_000,
        overnightRepoBalance: 0,
      },
    ];
    getCollectionMock("gameState").findOne.mockResolvedValue({
      currentYear: 2037,
      startingYear: 2027,
      preset: "2027-default",
      nppAutonomyEnabled: true,
      nppAutonomyLevel: "v6",
    });
    getCollectionMock("gameConfig").findOne.mockResolvedValue({
      consumerInflationExpectationsEnabled: true,
    });
    getCollectionMock("federalBudget").find.mockReturnValue({
      toArray: async () => [
        {
          _id: "CA",
          gdp: 4_500_000_000_000,
          economicFactors: { inflationRate: 24.22, expectedInflation: 20.28 },
        },
      ],
    });
    processNppChairAutoRateMock.mockResolvedValue(18.75);

    await processCentralBankChairTurn(mockDb as never, 555);

    const [bankOps] = getCollectionMock("centralBanks").bulkWrite.mock.calls[0] as [
      Array<{ updateOne: { filter: { _id: string }; update: { $set: Record<string, unknown> } } }>,
    ];
    expect(bankOps[0].updateOne.update.$set).toMatchObject({
      forwardGuidance: "hawkish",
      bankReserveRequirement: 0.25,
      iorbRate: 18.75,
      overnightRepoRate: 18.75,
      overnightRepoTargetDrain: 1_200_000_000_000,
    });
  });

  it("activates autonomous rate + toolkit for unseated background banks and mirrors ECB to EUR members", async () => {
    testBanks = [
      {
        _id: "ECB",
        countryId: "DE",
        chairCharacterId: null,
        chairMode: "npp",
        chairAlignment: "hawk",
        primeRate: 12.75,
        chairInfamy: 10,
        externalBroadMoney: 5_000_000_000_000,
      },
      {
        _id: "FR",
        countryId: "FR",
        chairCharacterId: null,
        primeRate: 2.0,
        chairInfamy: 0,
      },
      {
        _id: "BR",
        countryId: "BR",
        chairCharacterId: null,
        primeRate: 8.0,
        chairInfamy: 0,
        externalBroadMoney: 2_000_000_000_000,
      },
    ];
    getCollectionMock("gameState").findOne.mockResolvedValue({
      currentYear: 2037,
      startingYear: 2027,
      preset: "2027-default",
      eurozoneEnabled: true,
      nppAutonomyEnabled: true,
      nppAutonomyLevel: "v6",
    });
    getCollectionMock("gameConfig").findOne.mockResolvedValue({
      consumerInflationExpectationsEnabled: true,
    });
    getCollectionMock("federalBudget").find.mockReturnValue({
      toArray: async () => [
        {
          _id: "DE",
          gdp: 6_000_000_000_000,
          economicFactors: { inflationRate: 13.95, expectedInflation: 10.92 },
        },
        {
          _id: "FR",
          gdp: 22_000_000_000_000,
          economicFactors: { inflationRate: 35.43, expectedInflation: 33.24 },
        },
        {
          _id: "BR",
          gdp: 28_000_000_000_000,
          economicFactors: { inflationRate: 31.55, expectedInflation: 25.47 },
        },
      ],
    });
    processNppChairAutoRateMock.mockImplementation(async (_db, bank) =>
      bank._id === "ECB" ? 24.75 : 20.0
    );

    await processCentralBankChairTurn(mockDb as never, 555);

    const calledBankIds = processNppChairAutoRateMock.mock.calls.map((c) => c[1]._id);
    expect(calledBankIds).toEqual(["ECB", "BR"]);

    const [bankOps] = getCollectionMock("centralBanks").bulkWrite.mock.calls[0] as [
      Array<{ updateOne: { filter: { _id: string }; update: { $set: Record<string, unknown> } } }>,
    ];
    const frUpdate = bankOps.find((op) => op.updateOne.filter._id === "FR")?.updateOne.update.$set;
    const brUpdate = bankOps.find((op) => op.updateOne.filter._id === "BR")?.updateOne.update.$set;
    expect(frUpdate).toMatchObject({
      primeRate: 24.75,
      forwardGuidance: "hawkish",
      bankReserveRequirement: 0.25,
      iorbRate: 24.75,
    });
    expect(brUpdate).toMatchObject({
      forwardGuidance: "hawkish",
      bankReserveRequirement: 0.25,
      iorbRate: 20.0,
      overnightRepoRate: 20.0,
    });
  });
});

// Formula/transport fixture; atomic monetary tests exercise the real settlement.
vi.mock("./withTurnValueSettlement", () => ({
  withTurnValueSettlement: async (
    db: unknown,
    _phase: string,
    _turn: number,
    work: (db: unknown) => unknown
  ) => work(db),
}));

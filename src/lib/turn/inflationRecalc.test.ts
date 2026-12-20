/**
 * Tests for recalculateInflationPerTurn - the DB orchestrator that collects
 * central bank + budget data and persists updated inflation rates each turn.
 *
 * The pure math is tested in budget/inflation.test.ts; these tests focus on:
 *   - Presidential vs. parliamentary budget ID resolution
 *   - Early-exit when there are no banks
 *   - Skipping banks with no matching COUNTRY_CONFIGS entry
 *   - Self-healing banks whose budget document is missing (ensureFederalBudget)
 *   - Correct persistence ($set fields and upsert behaviour)
 *   - Multi-country processing and returned count
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { MONEY_ACCOUNTING_VERSION } from "@/lib/moneySupply/rules/calculate";

// ── Module mocks ──────────────────────────────────────────────────────────────

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

// Mock calculateCountryInflation so tests isolate the orchestrator, not the
// economic formula (which has its own test suite in budget/inflation.test.ts).
const mockCalculateCountryInflation = vi.fn().mockResolvedValue(3.5);
vi.mock("@/lib/budget/inflation", () => ({
  calculateCountryInflation: (...args: unknown[]) => mockCalculateCountryInflation(...args),
  PEGGED_MONEY_GROWTH_COEFF: 0.08,
}));

// Minimal COUNTRY_CONFIGS with one presidential entry, one parliamentary entry,
// DE on the ECB shared bank, and IE on its own Central Bank of Ireland.
// COUNTRY_ORDER is required by getCentralBankScope / helpers.ts.
vi.mock("@/lib/constants/countries", () => {
  // The mock replaces the whole module, so an export it omits is a hard failure
  // rather than a fallback to the real one. COUNTRY_CONFIGS is shared so
  // getCountryConfig resolves against the same table.
  const COUNTRY_CONFIGS: Record<string, unknown> = {
    US: { id: "US", governmentType: "presidential", centralBank: {}, officeTypes: [] },
    UK: { id: "UK", governmentType: "parliamentaryMonarchy", centralBank: {}, officeTypes: [] },
    DE: {
      id: "DE",
      governmentType: "parliamentary",
      centralBank: { sharedBankId: "ECB", centralBankIntorgId: "EU" },
      officeTypes: [],
    },
    IE: {
      id: "IE",
      governmentType: "parliamentary",
      centralBank: {},
      officeTypes: [],
    },
  };
  return {
    COUNTRY_ORDER: ["US", "UK", "DE", "IE"],
    getCountryDisplayName: (id: string) => id,
    COUNTRY_CONFIGS,
    // #901's budget path now resolves country config through getCountryConfig;
    // mirror the real accessor (COUNTRY_CONFIGS[id], preset overrides unused here).
    getCountryConfig: (id: string) => COUNTRY_CONFIGS[id],
  };
});

// ensureFederalBudget() lazily imports the full national-budget seed graph
// (a ~20k-line module family). Transforming the real graph inside a test costs
// longer than the per-test timeout on transform alone, which hung the two
// missing-budget cases. Stub the one function the self-heal path uses while
// preserving its production contract: the seeds carry the _id budget-id
// convention ("federal" for the US, country code otherwise) plus countryId,
// and ensureFederalBudget looks them up by countryId.
vi.mock("@/lib/seeds/reference/budgets", () => ({
  getInitialNationalBudgetsForPreset: () => [
    { _id: "federal", countryId: "US" },
    { _id: "UK", countryId: "UK" },
  ],
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeCentralBank(countryId: string, primeRate = 3.0) {
  return {
    _id: countryId,
    countryId,
    primeRate,
    interestRateHistory: [] as { turn: number; rate: number }[],
  };
}

function makeBudget(id: string, inflationRate = 2.5) {
  return {
    _id: id,
    countryId: id === "federal" ? "US" : id,
    surplus: 0,
    gdp: 20_000_000_000_000,
    taxRates: { tariffs: 3.0 },
    economicFactors: { inflationRate, wageGrowth: 2.5 },
  };
}

function setupBanks(db: MockDb, banks: ReturnType<typeof makeCentralBank>[]) {
  const cursor = {
    toArray: vi.fn().mockResolvedValue(banks),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
  db.collection("centralBanks");
  db.collectionMocks["centralBanks"]!.find = vi.fn().mockReturnValue(cursor);
}

function setupBudget(db: MockDb, budget: ReturnType<typeof makeBudget> | null, budgetId: string) {
  db.collection("federalBudget");
  db.collectionMocks.federalBudget!.find.mockReturnValue({
    toArray: async () => (budget ? [budget] : []),
  });
  db.collectionMocks["federalBudget"]!.findOne = vi
    .fn()
    .mockImplementation((filter: { _id: string }) =>
      filter._id === budgetId ? Promise.resolve(budget) : Promise.resolve(null)
    );
}

function inflationUpdates(db: MockDb) {
  return db.collectionMocks.federalBudget!.bulkWrite.mock.calls.flatMap((call: unknown[]) => {
    const ops =
      (call[0] as Array<{
        updateOne: { filter: { _id: string }; update: { $set: Record<string, unknown> } };
      }>) ?? [];
    return ops.map(({ updateOne }) => updateOne);
  });
}

function setupCommodityPrices(
  db: MockDb,
  docs: { commodity: string; basePrice: number; nationalPrices: Record<string, number> }[]
) {
  const cursor = {
    toArray: vi.fn().mockResolvedValue(docs),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
  db.collection("commodityPrices");
  db.collectionMocks["commodityPrices"]!.find = vi.fn().mockReturnValue(cursor);
}

function setupCommodityPriceHistory(
  db: MockDb,
  docs: { commodity: string; turn: number; nationalPrices: Record<string, number> }[]
) {
  db.collection("commodityPriceHistory");
  db.collectionMocks["commodityPriceHistory"]!.find = vi
    .fn()
    .mockImplementation((filter?: { turn?: { $in: number[] } }) => {
      const turns = filter?.turn?.$in;
      const matched = turns ? docs.filter((doc) => turns.includes(doc.turn)) : docs;
      return {
        toArray: vi.fn().mockResolvedValue(matched),
        sort: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        skip: vi.fn().mockReturnThis(),
        project: vi.fn().mockReturnThis(),
      };
    });
}

function setupExchangeRates(
  db: MockDb,
  docs: {
    _id: string;
    countryId: string;
    rate: number;
    baseRate: number;
    rateHistory?: { turn: number; rate: number }[];
  }[]
) {
  const cursor = {
    toArray: vi.fn().mockResolvedValue(docs),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
  db.collection("exchangeRates");
  db.collectionMocks["exchangeRates"]!.find = vi.fn().mockReturnValue(cursor);
}

// ── Tests ─────────────────────────────────────────────────────────────────────

let db: MockDb;

beforeEach(() => {
  db = createMockDb();
  vi.clearAllMocks();
  mockCalculateCountryInflation.mockResolvedValue(3.5);
});

describe("recalculateInflationPerTurn", () => {
  // ── Early exit ─────────────────────────────────────────────────────────────

  it("returns 0 when neither central banks nor country budgets exist", async () => {
    setupBanks(db, []);

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    const result = await recalculateInflationPerTurn(db as never, 100);

    expect(result).toBe(0);
    expect(mockCalculateCountryInflation).not.toHaveBeenCalled();
  });

  it("still settles inflation and household prices in a world without central banks", async () => {
    setupBanks(db, []);
    const budget = makeBudget("UK");
    db.collection("federalBudget");
    db.collectionMocks.federalBudget.find.mockReturnValue({ toArray: async () => [budget] });
    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    expect(await recalculateInflationPerTurn(db as never, 100)).toBe(1);
    expect(mockCalculateCountryInflation).toHaveBeenCalledWith(
      db,
      "UK",
      budget,
      0,
      0,
      0,
      0,
      undefined,
      undefined,
      // No measured sourcing record: the legacy tariff path must still run.
      undefined
    );
    expect(inflationUpdates(db)).toContainEqual({
      filter: { _id: "UK" },
      update: {
        $set: expect.objectContaining({
          "economicFactors.inflationRate": 3.5,
          "economicFactors.householdPriceIndex": expect.any(Number),
        }),
      },
    });
  });

  it("leaves the banked tariff input undefined when sourcing exposure is unavailable", async () => {
    setupBanks(db, [makeCentralBank("US")]);
    setupBudget(db, makeBudget("federal"), "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);

    const call = mockCalculateCountryInflation.mock.calls[0]!;
    expect(call).toHaveLength(10);
    expect(call[9]).toBeUndefined();
  });

  it("forwards the bank's policyInflationPressure into calculateCountryInflation", async () => {
    const bank = { ...makeCentralBank("US"), policyInflationPressure: -0.4 };
    setupBanks(db, [bank]);
    setupBudget(db, makeBudget("federal"), "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);

    expect(mockCalculateCountryInflation).toHaveBeenCalled();
    const call = mockCalculateCountryInflation.mock.calls[0]!;
    // Signature: (db, countryId, budget, commodity, forex, savings, policyStancePressure)
    expect(call[6]).toBeCloseTo(-0.4, 10);
  });

  it("uses only the latest completed money observation for each currency", async () => {
    setupBanks(db, [makeCentralBank("US"), makeCentralBank("UK")]);
    db.collection("federalBudget");
    db.collectionMocks.federalBudget.findOne.mockImplementation(async (filter: { _id: string }) =>
      makeBudget(filter._id)
    );
    const memory = createInMemoryDb();
    memory.seed("moneySupplySnapshots", [
      {
        accountingVersion: MONEY_ACCOUNTING_VERSION,
        currencyCode: "USD",
        turn: 98,
        annualizedM2GrowthPct: 20,
      },
      {
        accountingVersion: MONEY_ACCOUNTING_VERSION,
        currencyCode: "USD",
        turn: 99,
        annualizedM2GrowthPct: 4,
      },
      {
        accountingVersion: MONEY_ACCOUNTING_VERSION,
        currencyCode: "USD",
        turn: 100,
        annualizedM2GrowthPct: 80,
      },
      {
        accountingVersion: MONEY_ACCOUNTING_VERSION,
        currencyCode: "GBP",
        turn: 99,
        annualizedM2GrowthPct: 7,
      },
    ]);
    db.collection("moneySupplySnapshots");
    db.collectionMocks.moneySupplySnapshots.aggregate.mockImplementation((pipeline) =>
      memory.collection("moneySupplySnapshots").aggregate(pipeline)
    );
    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);
    expect(mockCalculateCountryInflation.mock.calls.find((call) => call[1] === "US")?.[7]).toBe(4);
    expect(mockCalculateCountryInflation.mock.calls.find((call) => call[1] === "UK")?.[7]).toBe(7);
    expect(db.collectionMocks.moneySupplySnapshots.find).not.toHaveBeenCalled();
  });

  it("ignores legacy and warming-up money observations", async () => {
    setupBanks(db, [makeCentralBank("US"), makeCentralBank("UK")]);
    db.collection("federalBudget");
    db.collectionMocks.federalBudget.findOne.mockImplementation(async (filter: { _id: string }) =>
      makeBudget(filter._id)
    );
    const memory = createInMemoryDb();
    memory.seed("moneySupplySnapshots", [
      { currencyCode: "USD", turn: 98, annualizedM2GrowthPct: 20 },
      { currencyCode: "USD", turn: 99, annualizedM2GrowthPct: 4 },
      { currencyCode: "USD", turn: 100, annualizedM2GrowthPct: 80 },
      {
        accountingVersion: MONEY_ACCOUNTING_VERSION,
        currencyCode: "GBP",
        turn: 99,
        annualizedM2GrowthPct: null,
      },
    ]);
    db.collection("moneySupplySnapshots");
    db.collectionMocks.moneySupplySnapshots.aggregate.mockImplementation((pipeline) =>
      memory.collection("moneySupplySnapshots").aggregate(pipeline)
    );
    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);
    expect(mockCalculateCountryInflation.mock.calls.find((call) => call[1] === "US")?.[7]).toBe(2);
    expect(mockCalculateCountryInflation.mock.calls.find((call) => call[1] === "UK")?.[7]).toBe(2);
    expect(db.collectionMocks.moneySupplySnapshots.find).not.toHaveBeenCalled();
  });

  // ── Budget ID resolution ──────────────────────────────────────────────────

  it("uses 'federal' as budget ID for presidential systems (US)", async () => {
    const bank = makeCentralBank("US");
    const budget = makeBudget("federal");

    setupBanks(db, [bank]);
    setupBudget(db, budget, "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    const result = await recalculateInflationPerTurn(db as never, 100);

    expect(result).toBe(1);

    // Must resolve and update { _id: "federal" } for presidential systems (US).
    expect(inflationUpdates(db)).toContainEqual(
      expect.objectContaining({ filter: { _id: "federal" } })
    );
  });

  it("uses countryId as budget ID for parliamentary systems (UK)", async () => {
    const bank = makeCentralBank("UK");
    const budget = makeBudget("UK");

    setupBanks(db, [bank]);
    setupBudget(db, budget, "UK");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    const result = await recalculateInflationPerTurn(db as never, 100);

    expect(result).toBe(1);

    expect(inflationUpdates(db)).toContainEqual(expect.objectContaining({ filter: { _id: "UK" } }));
  });

  // ── Skipping ──────────────────────────────────────────────────────────────

  it("skips banks whose countryId has no COUNTRY_CONFIGS entry", async () => {
    // "ZZ" is not in our mocked COUNTRY_CONFIGS
    const bank = makeCentralBank("ZZ");
    setupBanks(db, [bank]);

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    const result = await recalculateInflationPerTurn(db as never, 100);

    expect(result).toBe(0);
    expect(mockCalculateCountryInflation).not.toHaveBeenCalled();
  });

  it("self-heals a missing budget document instead of silently skipping the country", async () => {
    // Regression test for the sandbox-seed-audit-t101 bug: a country with a
    // live central bank but no federalBudget doc (e.g. bootstrapped via a
    // partial seed path) used to be skipped forever with no persisted trace.
    // ensureFederalBudget() should now seed a preset default on first
    // encounter so the country starts accruing fiscal history immediately.
    const bank = makeCentralBank("US");
    setupBanks(db, [bank]);
    const seeded = makeBudget("federal", 2.5);
    let findOneCalls = 0;
    db.collection("federalBudget");
    db.collectionMocks["federalBudget"]!.findOne = vi.fn().mockImplementation(() => {
      findOneCalls += 1;
      // 1st call: ensureFederalBudget's existence check (not seeded yet).
      // 2nd call: ensureFederalBudget's re-fetch after the upsert below.
      return Promise.resolve(findOneCalls === 1 ? null : seeded);
    });

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    const result = await recalculateInflationPerTurn(db as never, 100);

    expect(db.collectionMocks["federalBudget"]!.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: "federal" }),
      expect.objectContaining({ $setOnInsert: expect.anything() }),
      expect.objectContaining({ upsert: true })
    );
    expect(result).toBe(1);
  });

  // ── Persistence ───────────────────────────────────────────────────────────

  it("persists the new inflation rate to the budget document", async () => {
    mockCalculateCountryInflation.mockResolvedValue(4.2);

    const bank = makeCentralBank("US");
    const budget = makeBudget("federal", 2.0);
    setupBanks(db, [bank]);
    setupBudget(db, budget, "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);

    expect(inflationUpdates(db)).toContainEqual({
      filter: { _id: "federal" },
      update: {
        $set: expect.objectContaining({
          "economicFactors.inflationRate": 4.2,
          "economicFactors.householdPriceIndex": expect.closeTo(1.000646334899634, 12),
        }),
      },
    });
  });

  it("sets lastUpdated timestamp on the persisted document", async () => {
    const beforeCall = new Date();

    const bank = makeCentralBank("US");
    const budget = makeBudget("federal");
    setupBanks(db, [bank]);
    setupBudget(db, budget, "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);

    const setOp = inflationUpdates(db)[0]?.update.$set;
    const lastUpdated = setOp?.["economicFactors.lastUpdated"] as Date;

    expect(lastUpdated).toBeInstanceOf(Date);
    expect(lastUpdated.getTime()).toBeGreaterThanOrEqual(beforeCall.getTime());
  });

  it("passes the budget document through to calculateCountryInflation", async () => {
    const bank = makeCentralBank("US", 5.0);
    const budget = makeBudget("federal", 3.0);
    setupBanks(db, [bank]);
    setupBudget(db, budget, "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);

    // Includes lagged annualized M2 growth as the final monetary-transmission input.
    expect(mockCalculateCountryInflation).toHaveBeenCalledWith(
      db,
      "US",
      expect.objectContaining({ _id: "federal" }),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      undefined
    );
  });

  // ── Multi-country ─────────────────────────────────────────────────────────

  it("processes multiple countries and returns the correct count", async () => {
    mockCalculateCountryInflation.mockResolvedValue(2.8);

    const usBudget = makeBudget("federal");
    const ukBudget = makeBudget("UK");

    setupBanks(db, [makeCentralBank("US"), makeCentralBank("UK")]);

    // Respond to both budget queries
    db.collection("federalBudget");
    db.collectionMocks["federalBudget"]!.findOne = vi
      .fn()
      .mockImplementation((filter: { _id: string }) => {
        if (filter._id === "federal") return Promise.resolve(usBudget);
        if (filter._id === "UK") return Promise.resolve(ukBudget);
        return Promise.resolve(null);
      });

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    const result = await recalculateInflationPerTurn(db as never, 100);

    expect(result).toBe(2);
    expect(mockCalculateCountryInflation).toHaveBeenCalledTimes(2);
    expect(inflationUpdates(db)).toHaveLength(2);
    expect(db.collectionMocks.federalBudget.bulkWrite).toHaveBeenCalledOnce();
  });

  it("partial multi-country: still counts only countries that succeed", async () => {
    // US succeeds, UK has no budget
    setupBanks(db, [makeCentralBank("US"), makeCentralBank("UK")]);

    db.collection("federalBudget");
    db.collectionMocks["federalBudget"]!.findOne = vi
      .fn()
      .mockImplementation((filter: { _id: string }) => {
        if (filter._id === "federal") return Promise.resolve(makeBudget("federal"));
        return Promise.resolve(null); // UK budget missing
      });

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    const result = await recalculateInflationPerTurn(db as never, 100);

    expect(result).toBe(1);
    expect(mockCalculateCountryInflation).toHaveBeenCalledTimes(1);
  });

  it("advances household prices for countries without a central bank", async () => {
    mockCalculateCountryInflation.mockResolvedValue(4.2);
    setupBanks(db, [makeCentralBank("US")]);
    setupBudget(db, makeBudget("federal"), "federal");

    const ukBudget = makeBudget("UK", 2.5);
    db.collection("federalBudget");
    db.collectionMocks["federalBudget"]!.find = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([ukBudget]),
    });

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    const result = await recalculateInflationPerTurn(db as never, 100);

    expect(result).toBe(2);
    expect(inflationUpdates(db)).toContainEqual({
      filter: { _id: "UK" },
      update: {
        $set: expect.objectContaining({
          "economicFactors.inflationRate": 4.2,
          "economicFactors.householdPriceIndex": expect.closeTo(1.000646334899634, 12),
        }),
      },
    });
  });

  // ── Commodity pressure signal (annualized change, median) ─────────────────

  it("reports the median annualized change in national prices, not the level vs basePrice", async () => {
    // basePrice is deliberately far from both snapshots: it must not enter the
    // signal at all. Both commodities rise 10% over the 24-turn window, which
    // annualizes (squared) to +21%/yr.
    setupCommodityPrices(db, [
      { commodity: "steel", basePrice: 5, nationalPrices: { US: 999 } },
      { commodity: "oil", basePrice: 5, nationalPrices: { US: 999 } },
    ]);
    setupCommodityPriceHistory(db, [
      { commodity: "steel", turn: 100, nationalPrices: { US: 110 } },
      { commodity: "oil", turn: 100, nationalPrices: { US: 110 } },
      { commodity: "steel", turn: 76, nationalPrices: { US: 100 } },
      { commodity: "oil", turn: 76, nationalPrices: { US: 100 } },
    ]);

    setupBanks(db, [makeCentralBank("US")]);
    setupBudget(db, makeBudget("federal"), "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);

    // 4th positional arg to calculateCountryInflation is commodityPressure.
    const commodityPressure = mockCalculateCountryInflation.mock.calls[0][3] as number;
    expect(commodityPressure).toBeCloseTo(0.21, 4);
  });

  it("is flat when prices are flat, however far above basePrice they sit", async () => {
    // The regression this whole change exists for: prices 40x base but unchanged
    // over the year must read as ZERO cost-push, not a permanent +100pp.
    setupCommodityPrices(db, [
      { commodity: "steel", basePrice: 5, nationalPrices: { US: 200 } },
      { commodity: "oil", basePrice: 5, nationalPrices: { US: 200 } },
    ]);
    setupCommodityPriceHistory(db, [
      { commodity: "steel", turn: 100, nationalPrices: { US: 200 } },
      { commodity: "oil", turn: 100, nationalPrices: { US: 200 } },
      { commodity: "steel", turn: 76, nationalPrices: { US: 200 } },
      { commodity: "oil", turn: 76, nationalPrices: { US: 200 } },
    ]);

    setupBanks(db, [makeCentralBank("US")]);
    setupBudget(db, makeBudget("federal"), "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);

    expect(mockCalculateCountryInflation.mock.calls[0][3] as number).toBeCloseTo(0, 6);
  });

  it("takes the median so one runaway commodity cannot detonate the basket", async () => {
    setupCommodityPrices(db, [
      { commodity: "steel", basePrice: 5, nationalPrices: { US: 150 } },
      { commodity: "oil", basePrice: 5, nationalPrices: { US: 110 } },
      { commodity: "rare_earth", basePrice: 5, nationalPrices: { US: 40000 } },
    ]);
    setupCommodityPriceHistory(db, [
      { commodity: "steel", turn: 100, nationalPrices: { US: 150 } },
      { commodity: "oil", turn: 100, nationalPrices: { US: 110 } },
      { commodity: "rare_earth", turn: 100, nationalPrices: { US: 40000 } },
      { commodity: "steel", turn: 76, nationalPrices: { US: 100 } },
      { commodity: "oil", turn: 76, nationalPrices: { US: 100 } },
      { commodity: "rare_earth", turn: 76, nationalPrices: { US: 100 } },
    ]);

    setupBanks(db, [makeCentralBank("US")]);
    setupBudget(db, makeBudget("federal"), "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);

    // Over the 24-turn window the rows are +50%, +10% and +39900%, which
    // annualize (squared) to +125%, +21% and a value clamped at the +200% row
    // ceiling. The median is the middle row, so the runaway never reaches the
    // output - under the old mean it would have dragged the whole basket.
    expect(mockCalculateCountryInflation.mock.calls[0][3] as number).toBeCloseTo(1.25, 3);
  });

  it("annualizes a short window when the world is younger than a game year", async () => {
    // No row at turn 52; the 12-turn window is scaled up by ^4.
    setupCommodityPrices(db, [{ commodity: "steel", basePrice: 5, nationalPrices: { US: 110 } }]);
    setupCommodityPriceHistory(db, [
      { commodity: "steel", turn: 100, nationalPrices: { US: 110 } },
      { commodity: "steel", turn: 88, nationalPrices: { US: 100 } },
    ]);

    setupBanks(db, [makeCentralBank("US")]);
    setupBudget(db, makeBudget("federal"), "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);

    // 1.1 ^ (48/12) - 1 = 0.4641
    expect(mockCalculateCountryInflation.mock.calls[0][3] as number).toBeCloseTo(0.4641, 4);
  });

  it("reports zero pressure when no lookback window exists at all", async () => {
    setupCommodityPrices(db, [{ commodity: "steel", basePrice: 5, nationalPrices: { US: 200 } }]);
    setupCommodityPriceHistory(db, [
      { commodity: "steel", turn: 100, nationalPrices: { US: 200 } },
    ]);

    setupBanks(db, [makeCentralBank("US")]);
    setupBudget(db, makeBudget("federal"), "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);

    expect(mockCalculateCountryInflation.mock.calls[0][3] as number).toBe(0);
  });

  it("prefers current-turn commodity history snapshots over mutable live commodity docs", async () => {
    setupCommodityPrices(db, [
      { commodity: "steel", basePrice: 100, nationalPrices: { US: 10 } },
      { commodity: "oil", basePrice: 100, nationalPrices: { US: 10 } },
    ]);
    setupCommodityPriceHistory(db, [
      { commodity: "steel", turn: 100, nationalPrices: { US: 110 } },
      { commodity: "oil", turn: 100, nationalPrices: { US: 110 } },
      { commodity: "steel", turn: 76, nationalPrices: { US: 100 } },
      { commodity: "oil", turn: 76, nationalPrices: { US: 100 } },
    ]);

    setupBanks(db, [makeCentralBank("US")]);
    setupBudget(db, makeBudget("federal"), "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);

    // History (110) over the prior window (100) annualizes to +21%. Reading the
    // mutable live doc (10) instead would give a deep negative.
    expect(mockCalculateCountryInflation.mock.calls[0][3] as number).toBeCloseTo(0.21, 4);
  });

  // ── Interest rate history pass-through ────────────────────────────────────

  it("uses dated settled FX history rather than the base or mutable current rate fields", async () => {
    setupExchangeRates(db, [
      {
        _id: "US",
        countryId: "US",
        rate: 0.5,
        baseRate: 1,
        rateHistory: [
          { turn: 87, rate: 1 },
          { turn: 99, rate: 0.98 },
        ],
      },
    ]);

    const bank = makeCentralBank("US");
    const budget = makeBudget("federal");
    setupBanks(db, [bank]);
    setupBudget(db, budget, "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    await recalculateInflationPerTurn(db as never, 100);

    const call = mockCalculateCountryInflation.mock.calls[0];
    const forexPressure = call[4] as number;

    expect(forexPressure).toBeCloseTo(Math.pow(0.98, 4) - 1, 6);
  });

  // ── Shared central bank (ECB) ──────────────────────────────────────────────

  describe("shared central bank members", () => {
    function makeEcbBank() {
      return {
        _id: "ECB",
        countryId: "DE",
        intorgId: "EU",
        primeRate: 5.0,
        interestRateHistory: [] as { turn: number; rate: number }[],
        nationalSavingsBalance: 1_000_000,
      };
    }

    function setupDeBudget(db: MockDb) {
      const deBudget = makeBudget("DE");
      db.collection("federalBudget");
      db.collectionMocks["federalBudget"]!.findOne = vi
        .fn()
        .mockImplementation((filter: { _id: string }) => {
          if (filter._id === "DE") return Promise.resolve(deBudget);
          return Promise.resolve(null);
        });
    }

    it("recalculates inflation for the shared-bank anchor country via the ECB doc", async () => {
      setupBanks(db, [makeEcbBank()]);
      setupDeBudget(db);

      const { recalculateInflationPerTurn } = await import("./inflationRecalc");
      const result = await recalculateInflationPerTurn(db as never, 100);

      expect(result).toBe(1);
      const countriesCalled = mockCalculateCountryInflation.mock.calls.map((c) => c[1]);
      expect(countriesCalled).toEqual(["DE"]);

      const updatedIds = inflationUpdates(db).map(({ filter }) => filter._id);
      expect(updatedIds).toEqual(["DE"]);
    });

    it("uses DE's own exchange-rate doc for forex pressure", async () => {
      setupBanks(db, [makeEcbBank()]);
      setupDeBudget(db);
      setupExchangeRates(db, [
        {
          _id: "DE",
          countryId: "DE",
          rate: 1.05,
          baseRate: 1,
          rateHistory: [
            { turn: 87, rate: 1 },
            { turn: 99, rate: 1.1 },
          ],
        },
      ]);

      const { recalculateInflationPerTurn } = await import("./inflationRecalc");
      await recalculateInflationPerTurn(db as never, 100);

      const deCall = mockCalculateCountryInflation.mock.calls.find((c) => c[1] === "DE")!;
      expect(deCall[4]).toBe(0.25);
    });

    it("persists currentSavingsPressure to the shared bank _id, not the member countryId", async () => {
      // The old write targeted { _id: countryId } - a silent no-op for the ECB
      // doc whose _id is "ECB".
      setupBanks(db, [makeEcbBank()]);
      setupDeBudget(db);

      const { recalculateInflationPerTurn } = await import("./inflationRecalc");
      await recalculateInflationPerTurn(db as never, 100);

      const bankUpdateIds = db.collectionMocks["centralBanks"]!.bulkWrite.mock.calls.flatMap(
        (c: unknown[]) =>
          (c[0] as { updateOne: { filter: { _id: string } } }[]).map(
            (op) => op.updateOne.filter._id
          )
      );
      expect(bankUpdateIds).toContain("ECB");
      expect(bankUpdateIds).not.toContain("DE");
    });
  });

  describe("IE own central bank + IEP forex", () => {
    it("passes a finite annualized FX depreciation impulse that clears once rates flatten", async () => {
      setupBanks(db, [makeCentralBank("IE", 4.0)]);
      const ieBudget = makeBudget("IE");
      db.collection("federalBudget");
      db.collectionMocks["federalBudget"]!.findOne = vi
        .fn()
        .mockImplementation((filter: { _id: string }) =>
          filter._id === "IE" ? Promise.resolve(ieBudget) : Promise.resolve(null)
        );
      setupExchangeRates(db, [
        {
          _id: "IE",
          countryId: "IE",
          rate: 0.44625,
          baseRate: 0.357,
          rateHistory: [
            { turn: 87, rate: 0.357 },
            { turn: 99, rate: 0.44625 },
          ],
        },
      ]);

      const { recalculateInflationPerTurn } = await import("./inflationRecalc");
      const result = await recalculateInflationPerTurn(db as never, 100);

      expect(result).toBe(1);
      const ieCall = mockCalculateCountryInflation.mock.calls.find((c) => c[1] === "IE")!;
      expect(ieCall).toBeDefined();
      // The one-quarter depreciation is annualized and bounded before CPI math.
      expect(ieCall[4]).toBe(0.25);

      vi.clearAllMocks();
      mockCalculateCountryInflation.mockResolvedValue(3.5);
      setupExchangeRates(db, [
        {
          _id: "IE",
          countryId: "IE",
          rate: 0.44625,
          baseRate: 0.357,
          rateHistory: [
            { turn: 99, rate: 0.44625 },
            { turn: 111, rate: 0.44625 },
          ],
        },
      ]);

      await recalculateInflationPerTurn(db as never, 112);
      const flatIeCall = mockCalculateCountryInflation.mock.calls.find((c) => c[1] === "IE")!;
      expect(flatIeCall[4]).toBe(0);
    });
  });

  it("passes interestRateHistory from the bank to the inflation calculator via budget wrapper", async () => {
    // The orchestrator reads the bank then hands db + countryId + budget to
    // calculateCountryInflation, which internally reads the bank again.
    // What we verify here: the call happens once per country (no batching bug).
    const bank = {
      ...makeCentralBank("US", 2.0),
      interestRateHistory: [
        { turn: 1, rate: 3.0 },
        { turn: 2, rate: 2.0 },
      ],
    };
    const budget = makeBudget("federal");
    setupBanks(db, [bank]);
    setupBudget(db, budget, "federal");

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    const result = await recalculateInflationPerTurn(db as never, 100);

    expect(result).toBe(1);
    expect(mockCalculateCountryInflation).toHaveBeenCalledTimes(1);
  });

  it("routes delegated euro monetary union members through ECB with a real-GDP union anchor", async () => {
    const ecb = {
      ...makeCentralBank("DE", 14.5),
      _id: "ECB",
      policyInflationPressure: -1.2,
      chairInfamy: 10,
      forwardGuidance: "hawkish",
    };
    const ieDelegated = {
      ...makeCentralBank("IE", 14.5),
      _id: "IE",
      monetaryAuthorityId: "ECB",
      policyInflationPressure: 0,
      chairInfamy: 80,
    };
    const deBudget = {
      ...makeBudget("DE", -6.0),
      currencyCode: "EUR",
      gdp: 6_000_000_000_000,
      economicFactors: {
        inflationRate: -6.0,
        expectedInflation: -4.5,
        householdPriceIndex: 1.0,
        wageGrowth: 4.0,
      },
    };
    const ieBudget = {
      ...makeBudget("IE", 24.0),
      currencyCode: "EUR",
      gdp: 20_000_000_000_000, // inflated nominal GDP (10x HPI -> $2T real)
      economicFactors: {
        inflationRate: 24.0,
        expectedInflation: 23.5,
        householdPriceIndex: 10.0,
        wageGrowth: 4.0,
      },
    };

    setupBanks(db, [ecb, ieDelegated]);
    db.collection("federalBudget");
    db.collectionMocks.federalBudget!.find.mockReturnValue({
      toArray: async () => [deBudget, ieBudget],
    });
    db.collection("gameState");
    db.collectionMocks.gameState!.findOne = vi.fn().mockResolvedValue({
      _id: "current",
      preset: "2019-default",
      currentYear: 2033,
      euroMonetaryUnion: {
        authorityId: "ECB",
        anchorCountryId: "DE",
        anchorCurrency: "EUR",
        anchorUnitsPerEuro: 1,
        establishedTurn: 1,
        revision: 1,
        members: {
          DE: {
            countryId: "DE",
            ledgerCurrency: "EUR",
            ledgerUnitsPerAnchorUnit: 1,
            joinedTurn: 1,
            source: "legacy-settlement",
          },
          IE: {
            countryId: "IE",
            ledgerCurrency: "EUR",
            ledgerUnitsPerAnchorUnit: 1,
            joinedTurn: 1,
            source: "enacted-law",
          },
        },
      },
    });

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    const result = await recalculateInflationPerTurn(db as never, 100);

    expect(result).toBe(2);
    expect(mockCalculateCountryInflation).toHaveBeenCalledTimes(2);
    const ieCall = mockCalculateCountryInflation.mock.calls.find((c) => c[1] === "IE")!;
    expect(ieCall).toBeDefined();
    // IE inherited ECB's policyInflationPressure (-1.2), not its dormant bank's 0.
    expect(ieCall[6]).toBeCloseTo(-1.2, 6);
    // Real-GDP-weighted union anchor (DE 6T at -6%/-4.5% + IE 2T at 24%/23.5% -> 1.5% / 2.5%).
    const anchor = ieCall[12] as { unionRealizedInflation: number; unionExpectedInflation: number };
    expect(anchor).toBeDefined();
    expect(anchor.unionRealizedInflation).toBeCloseTo(1.5, 2);
    expect(anchor.unionExpectedInflation).toBeCloseTo(2.5, 2);
  });

  it("routes legacy eurozoneEnabled worlds without euroMonetaryUnion or monetaryAuthorityId through ECB", async () => {
    const ecb = {
      ...makeCentralBank("DE", 15.25),
      _id: "ECB",
      policyInflationPressure: -1.4,
      chairInfamy: 5,
      forwardGuidance: "hawkish",
    };
    const ieLegacy = {
      ...makeCentralBank("IE", 15.25),
      _id: "IE",
      policyInflationPressure: 0,
      chairInfamy: 75,
    };
    const deBudget = {
      ...makeBudget("DE", -6.0),
      currencyCode: "EUR",
      gdp: 6_000_000_000_000,
      economicFactors: {
        inflationRate: -6.0,
        expectedInflation: -4.5,
        householdPriceIndex: 1.0,
        wageGrowth: 4.0,
      },
    };
    const ieBudget = {
      ...makeBudget("IE", 24.0),
      currencyCode: "EUR",
      gdp: 20_000_000_000_000,
      economicFactors: {
        inflationRate: 24.0,
        expectedInflation: 23.5,
        householdPriceIndex: 10.0,
        wageGrowth: 4.0,
      },
    };

    setupBanks(db, [ecb, ieLegacy]);
    db.collection("federalBudget");
    db.collectionMocks.federalBudget!.find.mockReturnValue({
      toArray: async () => [deBudget, ieBudget],
    });
    db.collection("gameState");
    db.collectionMocks.gameState!.findOne = vi.fn().mockResolvedValue({
      _id: "current",
      preset: "2019-default",
      currentYear: 2042,
      eurozoneEnabled: true,
      euroAdoptedCountries: ["DE", "IE"],
    });

    const { recalculateInflationPerTurn } = await import("./inflationRecalc");
    const result = await recalculateInflationPerTurn(db as never, 100);

    expect(result).toBe(2);
    expect(mockCalculateCountryInflation).toHaveBeenCalledTimes(2);
    const ieCall = mockCalculateCountryInflation.mock.calls.find((c) => c[1] === "IE")!;
    expect(ieCall).toBeDefined();
    expect(ieCall[6]).toBeCloseTo(-1.4, 6);
    const anchor = ieCall[12] as { unionRealizedInflation: number; unionExpectedInflation: number };
    expect(anchor).toBeDefined();
    expect(anchor.unionRealizedInflation).toBeCloseTo(1.5, 2);
    expect(anchor.unionExpectedInflation).toBeCloseTo(2.5, 2);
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

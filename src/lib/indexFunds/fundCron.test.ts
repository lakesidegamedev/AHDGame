import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  recomputeNav,
  refreshFundNavAfterBondDeployment,
  shouldRebalanceIndexFundConstituents,
  shouldRunCrossFundRebalancing,
  rebalanceFundToTarget,
  rebalanceConstituents,
  processQueuedRedemptions,
} from "./fundCron";
import type { IndexFund, IndexFundRedemptionQueueEntry } from "@/lib/db/types/indexFund";
import { ObjectId } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { INDEX_FUND_INITIAL_NAV } from "@/lib/indexFunds/unitAccounting";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { staggerPhase } from "@/lib/turn/staggerPhase";
import { getFundById, updateFundNav } from "@/lib/indexFunds/fundQueries";
import {
  executeFundTargetFloatTrades,
  finalizeFundTargetQuotes,
  settleFundTargetQuoteStages,
} from "./fundCronRebalance";

// ---------------------------------------------------------------------------
// Mocks for executeFundShareBuy (avoids a live MongoDB dependency)
// ---------------------------------------------------------------------------

// We mock all DB-touching helpers that executeFundShareBuy delegates to.
// Each mock is set up per-test in beforeEach so state doesn't leak.

vi.mock("@/lib/indexFunds/fundQueries", () => ({
  updateFundHoldings: vi.fn().mockResolvedValue(undefined),
  insertFundTransaction: vi.fn().mockResolvedValue(undefined),
  insertFundTransactionsBulk: vi.fn().mockResolvedValue(undefined),
  // other exports used by the file but not by executeFundShareBuy
  getFundById: vi.fn(),
  listActiveFunds: vi.fn(),
  listServiceableFunds: vi.fn(),
  updateFundNav: vi.fn(),
  updateFundNavsBulk: vi.fn(),
  updateFundConstituents: vi.fn(),
  setFundStatus: vi.fn(),
  listPendingRedemptions: vi.fn().mockResolvedValue([]),
  updateRedemptionEntry: vi.fn(),
  insertFundSnapshot: vi.fn(),
  FUND_REDEMPTION_QUEUE_COLLECTION: "indexFundRedemptionQueue",
}));

vi.mock("@/lib/corporations/shareholderOps", () => ({
  creditSharesToFund: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/corporations/shareEscrowSettlement", () => ({
  applyFloatBuyCredit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/equities/marketPool", () => ({
  equityPoolCurrency: vi.fn().mockReturnValue("USD"),
  loadEquityPoolsByCurrency: vi.fn().mockResolvedValue(new Map()),
  loadEquityQuote: vi.fn().mockImplementation((_db, corp: { sharePrice: number }) =>
    Promise.resolve({
      active: false,
      currency: "USD",
      midPriceLocal: corp.sharePrice,
      bidPriceLocal: corp.sharePrice,
      askPriceLocal: corp.sharePrice,
      bidDepthShares: Number.MAX_SAFE_INTEGER,
      poolCash: 0,
      targetCash: 0,
    })
  ),
}));

vi.mock("@/lib/corporations/shareTradeHistory", () => ({
  recordShareTrade: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/corporations/marketExecution", () => ({
  isOrderFlowPriceEligible: vi.fn().mockReturnValue(false),
  resolveShareExecutionPrice: vi
    .fn()
    .mockImplementation((corp: { sharePrice: number }) => corp.sharePrice),
}));

vi.mock("@/lib/db/runWithOptionalTransaction", () => ({
  runWithOptionalTransaction: vi
    .fn()
    .mockImplementation(
      async (
        withSession: (s: undefined) => Promise<boolean>,
        withoutSession: () => Promise<boolean>
      ) => {
        // In test: simulate standalone mode (no transactions), call withoutSession
        return withoutSession();
      }
    ),
}));

// Stubs for other modules imported at the top of fundCron.ts (not needed by executeFundShareBuy)
vi.mock("@/lib/indexFunds/fundConstituentLifecycle", () => ({
  findRemovedConstituentHoldings: vi.fn().mockReturnValue([]),
}));
vi.mock("@/lib/indexFunds/fundBondReserve", () => ({ deployBondReserveFromCash: vi.fn() }));
vi.mock("@/lib/indexFunds/fundCrossRebalancing", () => ({
  executeFundCrossRebalancing: vi.fn(),
  planFundCrossRebalancing: vi.fn().mockReturnValue([]),
}));
vi.mock("@/lib/indexFunds/nppInvesting", () => ({ processNPPFundInvestments: vi.fn() }));
vi.mock("@/lib/indexFunds/fundRedemptionLiquidity", () => ({
  sellFundHoldingsForRedemptionCash: vi.fn(),
  sellFundHoldingShares: vi
    .fn()
    .mockResolvedValue({ cashRaisedAnchor: 0, sharesSold: 0, salesExecuted: 0 }),
}));
vi.mock("@/lib/bonds/fundBondHoldings", () => ({
  sumFundBondHoldingsValueAnchor: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/lib/currency/featureFlag", () => ({ isForexEnabled: vi.fn().mockResolvedValue(false) }));
vi.mock("@/lib/currency/characterFunds", () => ({ buildPersonalBalanceInc: vi.fn() }));
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn().mockResolvedValue(4) }));
vi.mock("@/lib/currency/corporationCapital", () => ({
  resolveCorpLiquidCurrencyCode: vi.fn().mockReturnValue("USD"),
  loadFxRatesByCurrency: vi.fn().mockResolvedValue(new Map()),
  // A4: the bid loop reads the rate table it already loaded instead of a
  // findOne per bid, so the batch form is what the cron imports now.
  fxRateForCorpFromMap: vi.fn().mockReturnValue(1),
  corpLiquidCapitalToAnchor: vi.fn().mockImplementation((amount: number) => amount),
}));

vi.mock("@/lib/indexFunds/fundShareOrders", () => ({
  placeFundShareBuyOrder: vi.fn().mockResolvedValue({ ok: true }),
  cancelFundShareOrdersBatch: vi.fn().mockResolvedValue(true),
  cancelFacilityQuoteChunk: vi.fn().mockResolvedValue(true),
  placeFacilityQuoteChunk: vi.fn().mockResolvedValue(null),
  placeFundQuotesBatch: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/indexFunds/fundBidPolicy", () => ({
  fundBidLimitPriceLocal: vi.fn().mockImplementation((price: number) => price * 1.02),
  INDEX_FUND_BID_MAX_OPEN_TURNS: 24,
}));
vi.mock("@/lib/indexFunds/fundTxLog", () => ({
  logIndexFundRedeem: vi.fn(),
  resolveIndexFundHolder: vi.fn(),
}));
vi.mock("@/lib/indexFunds/fundFloatAbsorptionPlan", () => ({
  planFloatAbsorptionAcrossFunds: vi.fn().mockReturnValue([]),
}));

// We only test the pure function recomputeNav here since the full cron
// requires a MongoDB instance. The integration test would need a real DB.

describe("fundCron - shouldRebalanceIndexFundConstituents", () => {
  it("rebalances on first init when target constituents are empty", () => {
    expect(shouldRebalanceIndexFundConstituents(1, 0)).toBe(true);
    expect(shouldRebalanceIndexFundConstituents(0, 0)).toBe(true);
  });

  it("rebalances populated baskets only on financial-day boundaries", () => {
    expect(shouldRebalanceIndexFundConstituents(1, 10)).toBe(false);
    expect(shouldRebalanceIndexFundConstituents(TURNS_PER_DAY - 1, 10)).toBe(false);
    expect(shouldRebalanceIndexFundConstituents(TURNS_PER_DAY, 10)).toBe(true);
    expect(shouldRebalanceIndexFundConstituents(TURNS_PER_DAY * 2, 10)).toBe(true);
    // Turn 0 with a populated basket is the one non-rebalancing case.
    expect(shouldRebalanceIndexFundConstituents(0, 10)).toBe(false);
  });

  describe("overdue catch-up", () => {
    const fundId = "64b000000000000000000001";
    const phase = staggerPhase(fundId, TURNS_PER_DAY);
    const staggerTurn = TURNS_PER_DAY * 10 + phase;
    const offTurn = staggerTurn + 1;
    const turnLengthMinutes = 60;
    const nowMs = Date.UTC(2026, 9, 21, 12);
    const turnsAgo = (turns: number) => new Date(nowMs - turns * turnLengthMinutes * 60_000);
    const due = (turn: number, lastRebalancedAt: Date | undefined, targets = 10) =>
      shouldRebalanceIndexFundConstituents(turn, targets, fundId, {
        lastRebalancedAt,
        nowMs,
        turnLengthMinutes,
      });

    it("still rebalances on the stagger turn", () => {
      expect(due(staggerTurn, turnsAgo(1))).toBe(true);
    });

    it("does not rebalance off the stagger turn when the last rebalance is recent", () => {
      expect(due(offTurn, turnsAgo(1))).toBe(false);
      expect(due(offTurn, turnsAgo(TURNS_PER_DAY))).toBe(false);
    });

    it("catches up off the stagger turn once the last rebalance is over a day and a turn old", () => {
      expect(due(offTurn, new Date(turnsAgo(TURNS_PER_DAY + 1).getTime() - 60_000))).toBe(true);
      expect(due(offTurn, turnsAgo(TURNS_PER_DAY * 8))).toBe(true);
    });

    it("keeps the stagger-only cadence when the fund has never recorded a rebalance", () => {
      expect(due(offTurn, undefined)).toBe(false);
      expect(due(staggerTurn, undefined)).toBe(true);
    });

    it("rebalances an empty basket on any turn", () => {
      expect(due(offTurn, turnsAgo(1), 0)).toBe(true);
    });
  });
});

describe("fundCron - shouldRunCrossFundRebalancing", () => {
  it("runs only on financial-day boundaries (matching the rebalance cadence)", () => {
    expect(shouldRunCrossFundRebalancing(0)).toBe(false);
    expect(shouldRunCrossFundRebalancing(1)).toBe(false);
    expect(shouldRunCrossFundRebalancing(TURNS_PER_DAY - 1)).toBe(false);
    expect(shouldRunCrossFundRebalancing(TURNS_PER_DAY)).toBe(true);
    expect(shouldRunCrossFundRebalancing(TURNS_PER_DAY * 3)).toBe(true);
  });
});

describe("fundCron: queued redemption claims", () => {
  it("does not debit or pay when another worker owns the queue row", async () => {
    const db = createMockDb();
    const fundId = new ObjectId();
    const queueEntry: IndexFundRedemptionQueueEntry = {
      _id: new ObjectId(),
      fundId,
      holderKind: "character",
      characterId: new ObjectId(),
      units: 10,
      requestedNavAnchor: 100,
      requestedAmountAnchor: 1_000,
      paidAmountAnchor: 0,
      status: "queued",
      unitsBurnedAtRequest: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const fund: IndexFund = {
      _id: fundId,
      slug: "claim-test",
      name: "Claim Test Fund",
      tickerSymbol: "CTF",
      scope: "country",
      kind: "broad",
      countryId: "US",
      anchorCurrencyCode: "USD",
      status: "active",
      quotedNav: 100,
      unitSupply: 10,
      reserveUnits: 0,
      cashAnchor: 1_000,
      targetConstituents: [],
      holdings: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const { listPendingRedemptions } = await import("@/lib/indexFunds/fundQueries");
    vi.mocked(listPendingRedemptions).mockResolvedValueOnce([queueEntry]);
    db.collection("indexFundRedemptionQueue");
    db.collectionMocks.indexFundRedemptionQueue.findOneAndUpdate.mockResolvedValueOnce(null);

    await expect(processQueuedRedemptions(db as never, fund, false, 1)).resolves.toBe(0);
    expect(db.collectionMocks.indexFunds).toBeUndefined();
    expect(db.collectionMocks.characters.updateOne).not.toHaveBeenCalled();
  });
});

describe("fundCron - recomputeNav", () => {
  const baseFund: IndexFund = {
    _id: new ObjectId(),
    slug: "us_top_25",
    name: "US Top 25",
    tickerSymbol: "US25",
    scope: "country",
    kind: "broad",
    countryId: "US",
    anchorCurrencyCode: "USD",
    status: "active",
    quotedNav: 100,
    unitSupply: 500_000,
    reserveUnits: 500_000,
    cashAnchor: 50_000_000,
    targetConstituents: [],
    holdings: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it("returns initial NAV when unit supply is zero", () => {
    const fund = { ...baseFund, unitSupply: 0, cashAnchor: 0, holdings: [] };
    const nav = recomputeNav(fund);
    expect(nav).toBe(INDEX_FUND_INITIAL_NAV);
  });

  it("computes NAV from cash + holdings value divided by unit supply", () => {
    const fund: IndexFund = {
      ...baseFund,
      cashAnchor: 30_000_000,
      holdings: [
        {
          corporationId: new ObjectId(),
          shares: 1000,
          avgCostPerShareAnchor: 50,
          lastValueAnchor: 50_000,
        },
      ],
      unitSupply: 500_000,
    };
    const nav = recomputeNav(fund);
    // NAV = (30M cash + 50K holdings) / 500K units = 60.1
    expect(nav).toBeCloseTo(60.1, 1);
  });

  it("includes bond principal in NAV backing", () => {
    const fund: IndexFund = {
      ...baseFund,
      cashAnchor: 10_000_000,
      bondAllocations: [{ countryId: "US", principalAnchor: 5_000_000, couponRate: 4 }],
      holdings: [],
      unitSupply: 100_000,
    };
    const nav = recomputeNav(fund, { bondPrincipalAnchor: 5_000_000 });
    expect(nav).toBeCloseTo(150, 0);
  });

  it("falls back to avgCostPerShareAnchor when lastValueAnchor is absent", () => {
    const fund: IndexFund = {
      ...baseFund,
      cashAnchor: 10_000_000,
      holdings: [
        {
          corporationId: new ObjectId(),
          shares: 2000,
          avgCostPerShareAnchor: 100,
        },
      ],
      unitSupply: 100_000,
    };
    const nav = recomputeNav(fund);
    // NAV = (10M cash + 200K holdings) / 100K units = 102
    expect(nav).toBeCloseTo(102, 0);
  });

  it("returns null for negative NAV", () => {
    const fund: IndexFund = {
      ...baseFund,
      cashAnchor: -1000,
      holdings: [],
      unitSupply: 500_000,
    };
    const nav = recomputeNav(fund);
    expect(nav).toBeNull();
  });

  it("includes open order escrow in NAV backing", () => {
    // Fund placed limit buy bids: cashAnchor was debited by escrow, but those
    // orders represent committed value and must be counted so NAV is not understated.
    const fund: IndexFund = {
      ...baseFund,
      cashAnchor: 8_000_000, // 2M locked in open bid escrow
      holdings: [],
      unitSupply: 100_000,
    };
    const navWithoutEscrow = recomputeNav(fund);
    const navWithEscrow = recomputeNav(fund, { openOrdersEscrowAnchor: 2_000_000 });
    // Without: 8M / 100K = 80
    expect(navWithoutEscrow).toBeCloseTo(80, 0);
    // With: (8M + 2M) / 100K = 100
    expect(navWithEscrow).toBeCloseTo(100, 0);
  });

  it("counts queued redemption units as outstanding rather than as a payable", () => {
    const fund: IndexFund = {
      ...baseFund,
      cashAnchor: 10_000_000,
      holdings: [],
      unitSupply: 90_000,
    };
    // 10M over 90K held + 10K queued = 100. A queued holder is still a holder.
    const nav = recomputeNav(fund, { queuedRedemptionUnits: 10_000 });
    expect(nav).toBeCloseTo(100, 0);
  });

  it("does not let a queued claim push NAV down as assets fall", () => {
    // The GLB50 failure: a large redemption is queued, then the book halves.
    // Under the old fixed-cash-liability model the remaining holders absorbed
    // the entire decline and NAV collapsed to zero. Pro-rata, everyone takes
    // the same proportional hit and NAV stays positive and honest.
    const before = recomputeNav(
      { ...baseFund, cashAnchor: 10_000_000, holdings: [], unitSupply: 50_000 },
      { queuedRedemptionUnits: 50_000 }
    );
    const after = recomputeNav(
      { ...baseFund, cashAnchor: 5_000_000, holdings: [], unitSupply: 50_000 },
      { queuedRedemptionUnits: 50_000 }
    );
    expect(before).toBeCloseTo(100, 0);
    expect(after).toBeCloseTo(50, 0);
  });
});

describe("fundCron - settled bond NAV", () => {
  it("persists the marked NAV and backing after a dealer ask loss", async () => {
    const fundId = new ObjectId();
    vi.mocked(getFundById).mockResolvedValueOnce({
      _id: fundId,
      cashAnchor: 400,
      holdings: [],
      unitSupply: 500,
      quotedNav: 101,
      slug: "bond-nav-regression",
      name: "Bond NAV regression",
      tickerSymbol: "BNAV",
      scope: "global",
      kind: "bond",
      anchorCurrencyCode: "USD",
      status: "active",
      reserveUnits: 500,
      targetConstituents: [],
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });

    await refreshFundNavAfterBondDeployment(createMockDb() as never, fundId, 50_000, 0);

    expect(updateFundNav).toHaveBeenCalledWith(
      expect.anything(),
      fundId,
      expect.objectContaining({ quotedNav: 100.8, backingRatio: 1 })
    );
  });
});

// ---------------------------------------------------------------------------
// Float purchase recovery is covered by fundFloatTradeRecovery.integration.test.ts
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// rebalanceFundToTarget tests
// ---------------------------------------------------------------------------

describe("fundCron - rebalanceFundToTarget", () => {
  const fundId = new ObjectId();
  const overweightCorpId = new ObjectId();
  const underweightCorpId = new ObjectId();

  // A fund that holds too much of overweightCorp and not enough of underweightCorp
  const fundWithDrift: IndexFund = {
    _id: fundId,
    slug: "us_top_25",
    name: "US Top 25",
    tickerSymbol: "US25",
    scope: "country",
    kind: "broad",
    countryId: "US",
    anchorCurrencyCode: "USD",
    status: "active",
    quotedNav: 100,
    unitSupply: 500_000,
    reserveUnits: 500_000,
    // Enough cash to buy underweight shares
    cashAnchor: 100_000,
    targetConstituents: [
      // target = 10% of (75% × total) each
      { corporationId: overweightCorpId, targetWeight: 0.1, marketCapAnchor: 1_000_000 },
      { corporationId: underweightCorpId, targetWeight: 0.1, marketCapAnchor: 1_000_000 },
    ],
    // currently holds 5× the target of overweightCorp; zero of underweightCorp
    holdings: [
      {
        corporationId: overweightCorpId,
        shares: 5000, // overweight
        avgCostPerShareAnchor: 10,
        lastValueAnchor: 50_000,
      },
    ],
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const candidateCorps = [
    {
      _id: overweightCorpId,
      countryId: "US" as const,
      type: "tech" as const,
      secondaryType: undefined,
      sharePrice: 10,
      fundamentalSharePrice: 10,
      totalShares: 100_000,
      liquidCurrencyCode: "USD" as const,
      publicFloat: 0, // no float for overweight (sells go back to float)
      shareBuybackMode: undefined,
    },
    {
      _id: underweightCorpId,
      countryId: "US" as const,
      type: "tech" as const,
      secondaryType: undefined,
      sharePrice: 10,
      fundamentalSharePrice: 10,
      totalShares: 100_000,
      liquidCurrencyCode: "USD" as const,
      publicFloat: 5000, // has float to absorb
      shareBuybackMode: undefined,
    },
  ];

  function buildRebalanceMockDb() {
    const memory = createInMemoryDb();
    memory.seed("indexFunds", [{ ...fundWithDrift }]);
    memory.seed(
      "corporations",
      candidateCorps.map((corp) => ({
        ...corp,
        name: "Synthetic issuer",
        liquidCapital: 100000,
        shareholders: [],
      }))
    );
    memory.seed("gameConfig", [{ _id: "default", ledgerShadow: false, auditLog: false }]);
    return memory;
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls sellFundHoldingShares for overweight holdings and executeFundShareBuy for underweight", async () => {
    const mockDb = buildRebalanceMockDb();

    // getFundById returns the drift fund so re-fetches work
    const { getFundById } = await import("@/lib/indexFunds/fundQueries");
    const { insertFundTransaction, insertFundTransactionsBulk } =
      await import("@/lib/indexFunds/fundQueries");
    vi.mocked(getFundById).mockResolvedValue(fundWithDrift);

    const { creditSharesToFund } = await import("@/lib/corporations/shareholderOps");
    vi.mocked(creditSharesToFund).mockResolvedValue(true);

    const { sellFundHoldingShares } = await import("@/lib/indexFunds/fundRedemptionLiquidity");
    vi.mocked(sellFundHoldingShares).mockResolvedValue({
      cashRaisedAnchor: 100,
      sharesSold: 10,
      salesExecuted: 1,
    });

    const result = await rebalanceFundToTarget(
      mockDb as unknown as import("mongodb").Db,
      fundWithDrift,
      candidateCorps as unknown as Parameters<typeof rebalanceFundToTarget>[2],
      {},
      new Map(),
      5
    );

    // Should have sold overweight and bought underweight
    expect(result.sells).toBeGreaterThanOrEqual(1);
    // sellFundHoldingShares called for overweight corp
    expect(sellFundHoldingShares).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      overweightCorpId,
      expect.any(Number),
      expect.objectContaining({ note: expect.stringContaining("Rebalance") })
    );
    expect(insertFundTransaction).not.toHaveBeenCalled();
    expect(insertFundTransactionsBulk).not.toHaveBeenCalled();
    expect(result.buys).toBeGreaterThan(0);
    expect(mockDb.collection("indexFundTransactions").docs).toHaveLength(result.buys);
  });

  it("returns { buys, sells } counts", async () => {
    const mockDb = buildRebalanceMockDb();
    const { getFundById } = await import("@/lib/indexFunds/fundQueries");
    vi.mocked(getFundById).mockResolvedValue(fundWithDrift);

    const { creditSharesToFund } = await import("@/lib/corporations/shareholderOps");
    vi.mocked(creditSharesToFund).mockResolvedValue(true);

    const { sellFundHoldingShares } = await import("@/lib/indexFunds/fundRedemptionLiquidity");
    vi.mocked(sellFundHoldingShares).mockResolvedValue({
      cashRaisedAnchor: 200,
      sharesSold: 20,
      salesExecuted: 1,
    });

    const result = await rebalanceFundToTarget(
      mockDb as unknown as import("mongodb").Db,
      fundWithDrift,
      candidateCorps as unknown as Parameters<typeof rebalanceFundToTarget>[2],
      {},
      new Map(),
      5
    );

    expect(typeof result.sells).toBe("number");
    expect(typeof result.buys).toBe("number");
  });
});

describe("fundCron - rebalanceConstituents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stays active (does not pause) when a constituent is delisted or made private", async () => {
    const delistedCorpId = new ObjectId();

    const fund: IndexFund = {
      _id: new ObjectId(),
      slug: "no-such-fund-slug",
      name: "Test Fund",
      status: "active",
      scope: "global",
      kind: "equity",
      anchorCurrencyCode: "USD",
      cashAnchor: 1000,
      quotedNav: 10,
      unitSupply: 100,
      targetConstituents: [],
      holdings: [
        {
          corporationId: delistedCorpId,
          shares: 100,
          avgCostPerShareAnchor: 5,
          lastValueAnchor: 500,
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    } as unknown as IndexFund;

    // Simulate: the delisted corp's holding is returned as removed
    const { findRemovedConstituentHoldings } =
      await import("@/lib/indexFunds/fundConstituentLifecycle");
    vi.mocked(findRemovedConstituentHoldings).mockReturnValue([
      {
        corporationId: delistedCorpId,
        shares: 100,
        avgCostPerShareAnchor: 5,
        lastValueAnchor: 500,
      },
    ]);

    // After selling, getFundById returns the fund without the delisted holding
    const { getFundById, setFundStatus } = await import("@/lib/indexFunds/fundQueries");
    const fundAfterSale: IndexFund = { ...fund, holdings: [] } as unknown as IndexFund;
    vi.mocked(getFundById).mockResolvedValue(fundAfterSale);

    const { sellFundHoldingsForRedemptionCash } =
      await import("@/lib/indexFunds/fundRedemptionLiquidity");
    vi.mocked(sellFundHoldingsForRedemptionCash).mockResolvedValue({
      cashRaisedAnchor: 500,
      sharesSold: 100,
      salesExecuted: 1,
    });

    const mockDb = {} as unknown as import("mongodb").Db;

    // Pass an empty corps array - the delisted corp is absent from candidates,
    // which is why findRemovedConstituentHoldings returns it as removed.
    await rebalanceConstituents(mockDb, fund, [], {}, 1);

    // The sale should have happened
    expect(sellFundHoldingsForRedemptionCash).toHaveBeenCalledOnce();

    // The fund must NOT have been paused - setFundStatus should not be called
    // with "paused" / "constituent_delisted"
    const pauseCalls = vi
      .mocked(setFundStatus)
      .mock.calls.filter((args) => args[2] === "paused" && args[3] === "constituent_delisted");
    expect(pauseCalls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// rebalanceFundToTarget - bid placement / cancellation tests (Task 8)
// ---------------------------------------------------------------------------

describe("fundCron - rebalanceFundToTarget bid logic", () => {
  const fundId = new ObjectId();
  const inBasketCorpId = new ObjectId();
  const offBasketCorpId = new ObjectId();

  // A base fund whose single constituent has NO public float so it gets a bid leg.
  const baseFund: IndexFund = {
    _id: fundId,
    slug: "us_top_25",
    name: "US Top 25",
    tickerSymbol: "US25",
    scope: "country",
    kind: "broad",
    countryId: "US",
    anchorCurrencyCode: "USD",
    status: "active",
    quotedNav: 100,
    unitSupply: 500_000,
    reserveUnits: 500_000,
    cashAnchor: 500_000,
    targetConstituents: [
      { corporationId: inBasketCorpId, targetWeight: 0.1, marketCapAnchor: 1_000_000 },
    ],
    holdings: [], // zero holdings → underweight
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  // Corp with NO float (forces residual bid leg instead of immediate float buy).
  const inBasketCorp = {
    _id: inBasketCorpId,
    countryId: "US" as const,
    type: "tech" as const,
    secondaryType: undefined,
    sharePrice: 100,
    fundamentalSharePrice: 100,
    totalShares: 10_000,
    liquidCurrencyCode: "USD" as const,
    publicFloat: 0,
    shareBuybackMode: undefined,
  };

  type DbArg = import("mongodb").Db;

  function buildBidMockDb(openOrders: import("mongodb").WithId<import("mongodb").Document>[] = []) {
    const memory = createInMemoryDb();
    memory.seed("indexFunds", [{ ...baseFund }]);
    memory.seed("corporations", [
      {
        ...inBasketCorp,
        publicFloat: 10000,
        name: "Synthetic issuer",
        liquidCapital: 1000,
        shareholders: [],
      },
    ]);
    memory.seed("shareOrders", openOrders);
    memory.seed("gameConfig", [{ _id: "default", ledgerShadow: false, auditLog: false }]);
    return memory;
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps quote writes in the second rebalance stage", async () => {
    const { placeFundShareBuyOrder, cancelFundShareOrdersBatch } =
      await import("@/lib/indexFunds/fundShareOrders");
    const mockDb = buildBidMockDb([]);
    const corps = [
      inBasketCorp as unknown as Parameters<typeof executeFundTargetFloatTrades>[2][number],
    ];
    const float = await executeFundTargetFloatTrades(
      mockDb as unknown as DbArg,
      baseFund,
      corps,
      {},
      new Map(),
      5
    );
    expect(float).not.toBeNull();
    expect(placeFundShareBuyOrder).not.toHaveBeenCalled();
    expect(cancelFundShareOrdersBatch).not.toHaveBeenCalled();
    const quotes = await finalizeFundTargetQuotes(
      mockDb as unknown as DbArg,
      baseFund,
      corps,
      {},
      float!.plan,
      5
    );
    expect(quotes.bidsPlaced).toBe(1);
    expect(placeFundShareBuyOrder).toHaveBeenCalledTimes(1);
  });

  it("batches stale cancellations and single target bids across funds", async () => {
    const { cancelFacilityQuoteChunk, placeFacilityQuoteChunk, placeFundShareBuyOrder } =
      await import("@/lib/indexFunds/fundShareOrders");
    const db = buildBidMockDb([]) as unknown as DbArg;
    const corps = [
      inBasketCorp as unknown as Parameters<typeof executeFundTargetFloatTrades>[2][number],
    ];
    const float = await executeFundTargetFloatTrades(db, baseFund, corps, {}, new Map(), 5);
    expect(float).not.toBeNull();
    const funds = [baseFund, { ...baseFund, _id: new ObjectId() }];
    const stages = funds.map((fund) => ({
      fund,
      plan: float!.plan,
      shared: {
        openBids: [
          {
            _id: new ObjectId(),
            corporationId: offBasketCorpId,
            createdAt: new Date(),
          } as import("@/lib/db/types").ShareOrder,
        ],
      },
    }));
    vi.mocked(placeFacilityQuoteChunk).mockResolvedValueOnce([
      [{ bid: { ok: true } }],
      [{ bid: { ok: true } }],
    ]);
    const errors: string[] = [];
    const dirtyFunds = new Set<string>();

    await settleFundTargetQuoteStages(db, stages, corps, { USD: 1 }, 5, errors, dirtyFunds);

    expect(errors).toEqual([]);
    expect(cancelFacilityQuoteChunk).toHaveBeenCalledOnce();
    expect(vi.mocked(cancelFacilityQuoteChunk).mock.calls[0][1]).toHaveLength(2);
    expect(
      vi.mocked(placeFacilityQuoteChunk).mock.calls[0][1].map(({ placements }) => placements.length)
    ).toEqual([1, 1]);
    expect(placeFundShareBuyOrder).not.toHaveBeenCalled();
    expect(dirtyFunds).toEqual(new Set(funds.map(({ _id }) => String(_id))));
  });

  it("places exactly one bid for underweight constituent with zero float", async () => {
    const { getFundById } = await import("@/lib/indexFunds/fundQueries");
    vi.mocked(getFundById).mockResolvedValue(baseFund);

    const { placeFundShareBuyOrder } = await import("@/lib/indexFunds/fundShareOrders");
    const { sellFundHoldingShares } = await import("@/lib/indexFunds/fundRedemptionLiquidity");
    vi.mocked(sellFundHoldingShares).mockResolvedValue({
      cashRaisedAnchor: 0,
      sharesSold: 0,
      salesExecuted: 0,
    });

    const mockDb = buildBidMockDb([]);

    const result = await rebalanceFundToTarget(
      mockDb as unknown as DbArg,
      baseFund,
      [inBasketCorp as unknown as Parameters<typeof rebalanceFundToTarget>[2][number]],
      {},
      new Map(),
      5
    );

    expect(result.bidsPlaced).toBe(1);
    expect(placeFundShareBuyOrder).toHaveBeenCalledTimes(1);
    const callArgs = vi.mocked(placeFundShareBuyOrder).mock.calls[0]![1];
    expect(callArgs.limitPriceLocal).toBeCloseTo(inBasketCorp.sharePrice * 1.02, 2);
  });

  it("does not place a duplicate bid when an open bid already exists for that (fund, corp)", async () => {
    const { getFundById } = await import("@/lib/indexFunds/fundQueries");
    vi.mocked(getFundById).mockResolvedValue(baseFund);

    const { placeFundShareBuyOrder } = await import("@/lib/indexFunds/fundShareOrders");
    const { sellFundHoldingShares } = await import("@/lib/indexFunds/fundRedemptionLiquidity");
    vi.mocked(sellFundHoldingShares).mockResolvedValue({
      cashRaisedAnchor: 0,
      sharesSold: 0,
      salesExecuted: 0,
    });

    // Pre-existing open bid for the in-basket corp.
    const existingBid = {
      _id: new ObjectId(),
      corporationId: inBasketCorpId,
      placerFundId: fundId,
      type: "buy",
      status: "open",
      createdAt: new Date(),
      shares: 10,
      sharesRemaining: 10,
      pricePerShare: 102,
      escrowAmount: 1020,
      escrowAnchor: 1020,
      updatedAt: new Date(),
    };

    const mockDb = buildBidMockDb([
      existingBid as unknown as import("mongodb").WithId<import("mongodb").Document>,
    ]);

    await rebalanceFundToTarget(
      mockDb as unknown as DbArg,
      baseFund,
      [inBasketCorp as unknown as Parameters<typeof rebalanceFundToTarget>[2][number]],
      {},
      new Map(),
      5
    );

    // Should NOT have placed a second bid.
    expect(placeFundShareBuyOrder).not.toHaveBeenCalled();
  });

  it("cancels off-basket open bids but keeps open bids for in-basket float-covered corps (regression for Finding 1)", async () => {
    const { getFundById } = await import("@/lib/indexFunds/fundQueries");
    vi.mocked(getFundById).mockResolvedValue(baseFund);

    const { cancelFundShareOrdersBatch } = await import("@/lib/indexFunds/fundShareOrders");
    const { sellFundHoldingShares } = await import("@/lib/indexFunds/fundRedemptionLiquidity");
    vi.mocked(sellFundHoldingShares).mockResolvedValue({
      cashRaisedAnchor: 0,
      sharesSold: 0,
      salesExecuted: 0,
    });

    const offBasketBidId = new ObjectId();
    const inBasketBidId = new ObjectId();

    // off-basket bid: corp not in targetConstituents
    const offBasketBid = {
      _id: offBasketBidId,
      corporationId: offBasketCorpId,
      placerFundId: fundId,
      type: "buy",
      status: "open",
      createdAt: new Date(),
      shares: 5,
      sharesRemaining: 5,
      pricePerShare: 50,
      escrowAmount: 250,
      escrowAnchor: 250,
      updatedAt: new Date(),
    };

    // in-basket bid: corp IS in targetConstituents but float fully covered deficit
    // this turn (inBasketCorp has float=10000 here so no bid leg in plan)
    const inBasketCorpWithFloat = { ...inBasketCorp, publicFloat: 10_000 };
    const inBasketBid = {
      _id: inBasketBidId,
      corporationId: inBasketCorpId,
      placerFundId: fundId,
      type: "buy",
      status: "open",
      createdAt: new Date(),
      shares: 5,
      sharesRemaining: 5,
      pricePerShare: 102,
      escrowAmount: 510,
      escrowAnchor: 510,
      updatedAt: new Date(),
    };

    const mockDb = buildBidMockDb([
      offBasketBid as unknown as import("mongodb").WithId<import("mongodb").Document>,
      inBasketBid as unknown as import("mongodb").WithId<import("mongodb").Document>,
    ]);

    await rebalanceFundToTarget(
      mockDb as unknown as DbArg,
      baseFund,
      [inBasketCorpWithFloat as unknown as Parameters<typeof rebalanceFundToTarget>[2][number]],
      {},
      new Map(),
      5
    );

    // Off-basket bid MUST be cancelled (with the turn for the refund leg)
    expect(cancelFundShareOrdersBatch).toHaveBeenCalledWith(
      expect.anything(),
      baseFund,
      [offBasketBidId],
      5,
      expect.objectContaining({ ledgerSink: [] })
    );

    // In-basket bid MUST NOT be cancelled (regression guard for Finding 1)
    expect(vi.mocked(cancelFundShareOrdersBatch).mock.calls[0][2]).not.toContain(inBasketBidId);
  });

  it("cancels stale bids older than INDEX_FUND_BID_MAX_OPEN_TURNS", async () => {
    const { getFundById } = await import("@/lib/indexFunds/fundQueries");
    vi.mocked(getFundById).mockResolvedValue(baseFund);

    const { cancelFundShareOrdersBatch } = await import("@/lib/indexFunds/fundShareOrders");
    const { sellFundHoldingShares } = await import("@/lib/indexFunds/fundRedemptionLiquidity");
    vi.mocked(sellFundHoldingShares).mockResolvedValue({
      cashRaisedAnchor: 0,
      sharesSold: 0,
      salesExecuted: 0,
    });

    const { MS_PER_TURN } = await import("@/lib/constants/turnTime");

    // Create a bid that is 25 turns old (> INDEX_FUND_BID_MAX_OPEN_TURNS = 24)
    const staleBidId = new ObjectId();
    const staleCreatedAt = new Date(Date.now() - 25 * MS_PER_TURN);

    const staleBid = {
      _id: staleBidId,
      corporationId: inBasketCorpId, // in-basket, so only cancelled due to age
      placerFundId: fundId,
      type: "buy",
      status: "open",
      createdAt: staleCreatedAt,
      shares: 5,
      sharesRemaining: 5,
      pricePerShare: 102,
      escrowAmount: 510,
      escrowAnchor: 510,
      updatedAt: staleCreatedAt,
    };

    const mockDb = buildBidMockDb([
      staleBid as unknown as import("mongodb").WithId<import("mongodb").Document>,
    ]);

    await rebalanceFundToTarget(
      mockDb as unknown as DbArg,
      baseFund,
      [inBasketCorp as unknown as Parameters<typeof rebalanceFundToTarget>[2][number]],
      {},
      new Map(),
      5
    );

    // Stale bid must be cancelled even though corp is in basket (with the turn)
    expect(cancelFundShareOrdersBatch).toHaveBeenCalledWith(
      expect.anything(),
      baseFund,
      [staleBidId],
      5,
      expect.objectContaining({ ledgerSink: [] })
    );
  });
});

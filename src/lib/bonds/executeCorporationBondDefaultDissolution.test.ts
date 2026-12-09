vi.mock("@/lib/db/sessionDb", async (original) => ({
  ...(await original<typeof import("@/lib/db/sessionDb")>()),
  withSessionDb: (db: unknown, work: (db: unknown) => Promise<unknown>) => work(db),
  afterCommit: async (_db: unknown, work: () => unknown) => work(),
}));
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId, type Db } from "mongodb";

/**
 * Ledger-shape tests for executeCorporationBondDefaultDissolution (#3237):
 *   - a bond-less insolvency wind-down must NOT emit a "bond_default" ledger
 *     row (those were the misleading amount-0 "Bond default settlement"
 *     entries flooding the 1953 sims);
 *   - a real bond default emits exactly one bond_default row whose amount
 *     mirrors the bondholder payouts, so the liquidation legs sum to zero.
 *
 * The settlement math (previewDissolveSettlement / allocateShareholderPool)
 * is intentionally left REAL — conservation is the point of the test. All
 * side-effecting collaborators are stubbed.
 */

vi.mock("@/lib/currency/featureFlag", () => ({
  isForexEnabled: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/lib/currency/characterFunds", () => ({
  buildPersonalBalanceInc: (amt: number) => ({ cashOnHand: amt }),
  getHomeCurrency: () => "USD",
}));
vi.mock("@/lib/centralBank/helpers", () => ({
  getBankId: () => "cb-US",
  buildPrimeRateByCountry: () => new Map(),
}));
vi.mock("@/lib/currency/govBudgetFields", () => ({
  writeGovBudgetLocal: (v: number) => v,
}));
vi.mock("@/lib/corporations/cleanupShareMarketActivity", () => ({
  cleanupShareMarketActivityForCorporations: vi.fn().mockResolvedValue(undefined),
  cleanupShareMarketActivityForCorporationTargets: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/wireEvent", () => ({
  logWireEvent: vi.fn(),
  wireHeadlineCorpDissolved: () => "",
}));
vi.mock("@/lib/api/errors", () => ({
  badRequest: (m: string) => new Error(m),
}));
vi.mock("@/lib/corporations/releaseHeldSharesToFloat", () => ({
  releaseCorporationHeldSharesToFloat: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/corporations/distributeCrossEquityInKind", () => ({
  distributeCrossEquityInKind: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/corporations/deleteDisposedSectors", () => ({
  deleteDisposedSectors: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTxBulk: vi.fn().mockResolvedValue(undefined),
  loadTxThresholds: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/financialTxLog/stampDeleted", () => ({
  stampSubjectDeleted: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/turn/nppBondCash", () => ({
  payNppBondReturns: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/turn/currentTurn", () => ({
  getCurrentTurn: vi.fn().mockResolvedValue(251),
}));
vi.mock("./dissolutionCash", () => ({
  retireDissolvedCorporationCash: vi.fn().mockResolvedValue(undefined),
}));

import { emitTxBulk } from "@/lib/financialTxLog/emit";
import { payNppBondReturns } from "@/lib/turn/nppBondCash";
import { executeCorporationBondDefaultDissolution } from "./executeCorporationBondDefaultDissolution";
import { retireDissolvedCorporationCash } from "./dissolutionCash";
import type { Bond } from "@/lib/db/types/bond";
import type { Corporation } from "@/lib/db/types/corporation";
import type { FinancialTxLogEntry } from "@/lib/db/types/financialTxLog";

function mkCursor(docs: unknown[]) {
  const cursor = {
    project: () => cursor,
    sort: () => cursor,
    limit: () => cursor,
    next: async () => docs[0] ?? null,
    toArray: async () => docs,
  };
  return cursor;
}

function makeDb(opts: { corp: Record<string, unknown>; issuerBonds: Record<string, unknown>[] }) {
  const { corp, issuerBonds } = opts;
  const collections: Record<string, unknown> = {
    bonds: {
      find: (q: Record<string, unknown>) =>
        mkCursor("holders.corporationId" in q ? [] : issuerBonds),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      deleteMany: vi.fn().mockResolvedValue({}),
    },
    bankLoans: { findOne: async () => null },
    supplyAgreements: { findOne: async () => null },
    corporations: {
      findOne: async () => corp,
      find: () => mkCursor([]),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      bulkWrite: vi.fn(async (ops: unknown[]) => ({
        matchedCount: ops.length,
        modifiedCount: ops.length,
      })),
      deleteOne: vi.fn().mockResolvedValue({}),
    },
    corporateSectors: { find: () => mkCursor([]) },
    centralBanks: {
      bulkWrite: vi.fn(async (ops: unknown[]) => ({
        matchedCount: ops.length,
        modifiedCount: ops.length,
      })),
      find: () => mkCursor([]),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    },
    exchangeRates: { find: () => mkCursor([]) },
    bondMarketPools: { updateOne: vi.fn().mockResolvedValue({ matchedCount: 1 }) },
    bondHistory: { deleteMany: vi.fn().mockResolvedValue({}) },
    characters: {
      find: () => mkCursor([{ _id: CHAR_ID, name: "Holder", countryId: "US" }]),
      bulkWrite: vi.fn(async (ops: unknown[]) => ({
        matchedCount: ops.length,
        modifiedCount: ops.length,
      })),
    },
    imperialCharacters: {
      find: () => mkCursor([]),
      bulkWrite: vi.fn(async (ops: unknown[]) => ({
        matchedCount: ops.length,
        modifiedCount: ops.length,
      })),
    },
    // Plants settlement reads the clock for replacement-cost book.
    gameState: {
      findOne: vi.fn().mockResolvedValue({ _id: "current", currentYear: 2027, currentTurn: 10 }),
    },
    indexFunds: {
      find: () => mkCursor([{ _id: FUND_ID_FOR_BONDS, name: "Index", anchorCurrencyCode: "USD" }]),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      bulkWrite: vi.fn(async (ops: unknown[]) => ({
        matchedCount: ops.length,
        modifiedCount: ops.length,
      })),
    },
    corporationHistory: { find: () => mkCursor([{ revenue: 1_234 }]) },
    corporationExits: { updateOne: vi.fn().mockResolvedValue({}) },
  };
  return {
    collection: (name: string) => {
      const c = collections[name];
      if (!c) throw new Error(`unexpected collection in test: ${name}`);
      return c;
    },
  } as unknown as Db;
}

function exitWrites(db: Db) {
  return vi.mocked(db.collection("corporationExits").updateOne).mock.calls;
}

const CHAR_ID = new ObjectId();
const FUND_ID_FOR_BONDS = new ObjectId();

function baseCorp(overrides: Record<string, unknown> = {}) {
  return {
    _id: new ObjectId(),
    name: "Doomed Corp",
    type: "retail",
    countryId: "US",
    liquidCapital: 500_000,
    totalShares: 100,
    shareholders: [],
    ...overrides,
  } as unknown as Corporation;
}

function emittedEntries(): Omit<FinancialTxLogEntry, "_id" | "expiresAt" | "flagged">[] {
  const calls = vi.mocked(emitTxBulk).mock.calls;
  return calls.flatMap((c) => c[1] as Omit<FinancialTxLogEntry, "_id" | "expiresAt" | "flagged">[]);
}

describe("executeCorporationBondDefaultDissolution ledger rows (#3237)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uses the processing turn for every settlement row and exit before the game clock commits", async () => {
    const corp = baseCorp({ shareholders: [{ characterId: CHAR_ID, shares: 100 }] });
    const db = makeDb({ corp: corp as unknown as Record<string, unknown>, issuerBonds: [] });
    await executeCorporationBondDefaultDissolution(db, corp, {
      requireDefaultedBonds: false,
      turn: 252,
    });
    expect(emittedEntries().length).toBeGreaterThan(0);
    expect(emittedEntries().every((entry) => entry.turn === 252)).toBe(true);
    expect(exitWrites(db)[0][1]).toMatchObject({ $setOnInsert: { turn: 252 } });
    expect(retireDissolvedCorporationCash).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        corporation: corp._id.toHexString(),
        liquidCapital: corp.liquidCapital,
        turn: 252,
      })
    );
    expect(vi.mocked(retireDissolvedCorporationCash).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(db.collection("corporations").deleteOne).mock.invocationCallOrder[0]!
    );
  });

  it("does not finish the dissolution before its ledger-bearing transaction batch", async () => {
    let releaseTxBatch: (() => void) | undefined;
    vi.mocked(emitTxBulk).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseTxBatch = resolve;
        })
    );
    const corp = baseCorp({
      shareholders: [{ characterId: CHAR_ID, shares: 100 }],
    });
    const db = makeDb({ corp: corp as unknown as Record<string, unknown>, issuerBonds: [] });

    let settled = false;
    const dissolution = executeCorporationBondDefaultDissolution(db, corp, {
      requireDefaultedBonds: false,
    }).then(() => {
      settled = true;
    });

    await vi.waitFor(() => expect(releaseTxBatch).toBeTypeOf("function"));
    await Promise.resolve();
    expect(settled).toBe(false);

    releaseTxBatch!();
    await dissolution;
    expect(settled).toBe(true);
  });

  it("bond-less insolvency wind-down emits NO bond_default row (no amount-0 noise)", async () => {
    const corp = baseCorp({
      shareholders: [{ characterId: CHAR_ID, shares: 100 }],
    });
    const db = makeDb({ corp: corp as unknown as Record<string, unknown>, issuerBonds: [] });

    await executeCorporationBondDefaultDissolution(db, corp, { requireDefaultedBonds: false });

    const entries = emittedEntries();
    expect(entries.length).toBeGreaterThan(0); // distribution rows still logged
    expect(entries.filter((e) => e.type === "bond_default")).toHaveLength(0);
    // The wind-down is still fully described by the distribution rows.
    const dist = entries.filter((e) => e.type === "corp_dissolution_distribution");
    expect(dist).toHaveLength(1);
    expect(dist[0].amount).toBe(500_000); // whole pool → sole shareholder
  });

  it("records the exit with the caller's reason, turn, and last revenue", async () => {
    const corp = baseCorp({ sharePrice: 3, totalShares: 100, ceoType: "npp" });
    const db = makeDb({ corp: corp as unknown as Record<string, unknown>, issuerBonds: [] });

    await executeCorporationBondDefaultDissolution(db, corp, {
      requireDefaultedBonds: false,
      exitReason: "npp_insolvency",
    });

    expect(exitWrites(db)).toEqual([
      [
        { _id: corp._id },
        {
          $setOnInsert: expect.objectContaining({
            corporationId: corp._id,
            name: "Doomed Corp",
            corporationType: "retail",
            countryId: "US",
            ownerKind: "npp",
            reason: "npp_insolvency",
            turn: 251, // from the module-level getCurrentTurn mock
            finalCash: 500_000,
            finalMarketCap: 300,
            finalRevenue: 1_234,
          }),
        },
        { upsert: true },
      ],
    ]);
  });

  it("defaults the exit reason from whether the dissolution needed a defaulted bond", async () => {
    const forced = baseCorp();
    const forcedDb = makeDb({
      corp: forced as unknown as Record<string, unknown>,
      issuerBonds: [],
    });
    await executeCorporationBondDefaultDissolution(forcedDb, forced, {
      requireDefaultedBonds: false,
    });
    expect(exitWrites(forcedDb)[0][1]).toEqual({
      $setOnInsert: expect.objectContaining({ reason: "forced_liquidation", ownerKind: "player" }),
    });

    const defaulted = baseCorp();
    const bond = {
      _id: new ObjectId(),
      corporationId: defaulted._id,
      issuerType: "corporation",
      matured: false,
      defaulted: true,
      totalIssued: 1_000,
      couponRate: 5,
      holders: [],
      publicFloat: 1,
    };
    const defaultedDb = makeDb({
      corp: defaulted as unknown as Record<string, unknown>,
      issuerBonds: [bond],
    });
    await executeCorporationBondDefaultDissolution(defaultedDb, defaulted, {
      requireDefaultedBonds: true,
    });
    expect(exitWrites(defaultedDb)[0][1]).toEqual({
      $setOnInsert: expect.objectContaining({ reason: "bond_default" }),
    });
  });

  it("real bond default emits exactly one bond_default row and the liquidation legs sum to zero", async () => {
    const corp = baseCorp(); // no shareholders → all assets go to bondholders
    const bond = {
      _id: new ObjectId(),
      corporationId: corp._id,
      issuerType: "corporation",
      matured: false,
      defaulted: true,
      totalIssued: 1_000_000, // claims (₳ at rate 1) — assets only cover half
      couponRate: 5,
      holders: [{ characterId: CHAR_ID, units: 1_000 }], // 1000 × $1k face
      publicFloat: 0,
    } as unknown as Bond;
    const db = makeDb({
      corp: corp as unknown as Record<string, unknown>,
      issuerBonds: [bond as unknown as Record<string, unknown>],
    });

    const result = await executeCorporationBondDefaultDissolution(db, corp, {
      requireDefaultedBonds: true,
    });

    // 50% recovery: pool capped at assets (500k of 1M claims) — no minting.
    expect(result.bondRecoveryPool).toBe(500_000);
    expect(result.shareholderPool).toBe(0);

    const entries = emittedEntries();
    const defaults = entries.filter((e) => e.type === "bond_default");
    expect(defaults).toHaveLength(1);
    expect(defaults[0].amount).toBe(-500_000);
    expect(defaults[0].meta).toMatchObject({ totalBondClaimsAnchor: 1_000_000 });

    const payouts = entries.filter((e) => e.type === "bond_dissolution_payout");
    expect(payouts).toHaveLength(1);
    expect(payouts[0].amount).toBe(500_000);

    // Conservation: the liquidation ledger legs net to zero.
    const sum = entries.reduce((s, e) => s + (e.amount ?? 0), 0);
    expect(sum).toBe(0);
  });

  it("pays an index-fund shareholder its pool slice and drops the dangling holding", async () => {
    // Regression for the ghost-holding leak: allocateShareholderPool counts a
    // fund's shares in the payout denominator, but before this fix the
    // bond-default path never consumed allocation.fundRows — so the fund was
    // paid nothing and its holding survived the corp's deletion as a ghost.
    const FUND_ID = new ObjectId();
    const corp = baseCorp({
      shareholders: [{ fundId: FUND_ID, shares: 100 }], // sole shareholder
    });
    const db = makeDb({ corp: corp as unknown as Record<string, unknown>, issuerBonds: [] });

    await executeCorporationBondDefaultDissolution(db, corp, {
      requireDefaultedBonds: false,
    });

    const fundUpdate = vi.mocked(db.collection("indexFunds").bulkWrite);
    expect(fundUpdate).toHaveBeenCalledTimes(1);
    const operation = fundUpdate.mock.calls[0][0][0] as {
      updateOne: { filter: unknown; update: unknown };
    };
    const { filter, update } = operation.updateOne;
    expect(filter).toMatchObject({ $and: [{ _id: FUND_ID }, expect.anything()] });
    // Whole 500k pool → sole fund shareholder, credited to cashAnchor.
    expect(update).toMatchObject({
      $inc: { cashAnchor: 500_000 },
      $pull: { holdings: { corporationId: corp._id } },
    });
  });

  it("pays fund and NPP bondholders their recovery share and nets out the issuer's own units", async () => {
    const NPP_ID = new ObjectId();
    const corp = baseCorp(); // 500k assets
    const bond = {
      _id: new ObjectId(),
      corporationId: corp._id,
      issuerType: "corporation",
      matured: false,
      defaulted: true,
      totalIssued: 1_000_000,
      couponRate: 5,
      holders: [
        { characterId: CHAR_ID, units: 200 },
        { fundId: FUND_ID_FOR_BONDS, units: 300 },
        { nppId: NPP_ID, units: 100 },
        { corporationId: corp._id, units: 400 }, // own units: cancelled, not a claim
      ],
      publicFloat: 0,
    } as unknown as Bond;
    const db = makeDb({
      corp: corp as unknown as Record<string, unknown>,
      issuerBonds: [bond as unknown as Record<string, unknown>],
    });

    await executeCorporationBondDefaultDissolution(db, corp, { requireDefaultedBonds: true });

    // Claims net of own units are 600k against 500k of assets: ratio 5/6.
    const fundOps = vi.mocked(db.collection("indexFunds").bulkWrite).mock
      .calls[0]![0] as unknown as {
      updateOne: { update: { $inc: { cashAnchor: number } } };
    }[];
    expect(fundOps[0]!.updateOne.update.$inc.cashAnchor).toBeCloseTo(250_000, 0);
    const nppReturns = vi.mocked(payNppBondReturns).mock.calls[0]![1];
    expect(nppReturns.get(NPP_ID.toString())?.total).toBeCloseTo(83_333.33, 1);

    const entries = emittedEntries();
    const paid = entries
      .filter((e) => e.type === "bond_dissolution_payout")
      .reduce((s, e) => s + (e.amount ?? 0), 0);
    // Character 166,666.67 + fund 250,000 on the ledger; NPP credit books its own witness.
    expect(paid).toBeCloseTo(416_666.67, 1);
  });
});

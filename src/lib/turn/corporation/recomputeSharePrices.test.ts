/**
 * Integration test for recomputeSharePricesAfterBondTurn.
 *
 * Verifies the recompute phase reads fresh corp.liquidCapital and bond
 * marketPrices, re-runs the share-price formula, and overwrites BOTH
 * corporations.sharePrice and the same-turn corporationHistory.sharePrice.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { recomputeSharePricesAfterBondTurn } from "./recomputeSharePrices";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { Bond, Corporation, CorporationHistory } from "@/lib/db/types";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
const { applyMultipliers } = vi.hoisted(() => ({ applyMultipliers: vi.fn() }));
vi.mock("@/lib/corporations/applyPriceMultipliers", () => ({
  applyPriceMultipliers: applyMultipliers,
  loadPriceMultiplierContext: vi.fn().mockResolvedValue({
    pulses: [],
    confidenceDocs: [],
    activeFtaPairs: [],
  }),
}));

function makeCursor(docs: unknown[]) {
  return {
    toArray: vi.fn().mockResolvedValue(docs),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
}

describe("recomputeSharePricesAfterBondTurn", () => {
  let db: MockDb;
  const turn = 200;

  const corp: Corporation = {
    _id: new ObjectId(),
    name: "TestCorp",
    countryId: "US",
    headquartersState: "CA",
    liquidCapital: 100_000_000, // post-bondTurn liquidCapital
    liquidCurrencyCode: "USD",
    sharePrice: 100, // placeholder written by corp turn
    totalShares: 1_000_000,
    publicFloat: 0,
    shareholders: [],
    type: "manufacturing",
    marketingBudget: 0,
    marketingStrength: 0,
    logisticsBudget: 0,
    logisticsStrength: 0,
    ceoSalary: 0,
    ceoId: null,
    sequentialId: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as Corporation;

  // Same-turn corporationHistory snapshot: the corp turn wrote this.
  // Note: sectorNPV/income basis carry over from corp turn unchanged.
  const histDoc: CorporationHistory = {
    _id: new ObjectId(),
    corporationId: corp._id,
    currencyCode: "USD",
    turn,
    sharePrice: 100, // placeholder
    totalShares: 1_000_000,
    marketCap: 100_000_000,
    liquidCapital: 50_000_000, // pre-bondTurn cash (now stale)
    revenue: 4_000_000,
    totalCosts: 2_500_000,
    income: 1_500_000,
    incomePreDividends: 1_500_000,
    sectorNPV: 50_000_000,
    perTurnBondCouponIncome: 100_000,
    perTurnBondDragOnNetIncome: 50_000,
    marketingStrength: 0,
    logisticsStrength: 0,
    dividendRate: 0,
    createdAt: new Date(),
  };

  // A bond Aurora HOLDS: bondTurn has bumped marketPrice from 0.5 to 1.0.
  const heldBond: Bond = {
    _id: new ObjectId(),
    issuerType: "sovereign",
    countryId: "US",
    corporationId: new ObjectId("700000000000000000000011"),
    faceValue: 1000,
    couponRate: 4,
    maturityTurns: 240,
    issuedAtTurn: 100,
    maturityTurn: 340,
    marketPrice: 1.0, // freshly updated by bondTurn
    totalIssued: 50_000_000,
    publicFloat: 0,
    holders: [{ corporationId: corp._id, units: 50_000 }],
    defaulted: false,
    defaultedAtTurn: null,
    matured: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    for (const name of [
      "corporations",
      "corporateSectors",
      "stateMetrics",
      "commodityPrices",
      "centralBanks",
      "bonds",
      "federalBudget",
      "stateBudgets",
      "tariffs",
      "subsidies",
      "states",
      "exchangeRates",
      "corporationHistory",
    ]) {
      db.collection(name);
    }
    db.collectionMocks.corporations.find.mockReturnValue(makeCursor([corp]));
    db.collectionMocks.bonds.find.mockReturnValue(makeCursor([heldBond]));
    db.collectionMocks.corporationHistory.find.mockReturnValue(makeCursor([histDoc]));
    // Every price write carries a fundamentalSharePrice guard; with no
    // concurrent writer each guarded op matches its corp.
    db.collectionMocks.corporations.bulkWrite.mockImplementation(async (ops: unknown[]) => ({
      matchedCount: ops.length,
      modifiedCount: ops.length,
    }));

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("recomputes price using fresh liquidCapital and writes to both collections", async () => {
    const result = await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);

    expect(result.corpsRepriced).toBe(1);
    expect(result.corpsSkipped).toBe(0);

    // Both bulkWrites must have fired with sharePrice updates.
    const corpBulk = db.collectionMocks.corporations.bulkWrite;
    const histBulk = db.collectionMocks.corporationHistory.bulkWrite;
    expect(corpBulk).toHaveBeenCalledTimes(1);
    expect(histBulk).toHaveBeenCalledTimes(1);

    const corpOps = corpBulk.mock.calls[0][0] as Array<{
      updateOne: { filter: { _id: ObjectId }; update: { $set: { sharePrice: number } } };
    }>;
    expect(corpOps).toHaveLength(1);
    expect(corpOps[0].updateOne.filter._id.equals(corp._id)).toBe(true);
    const newPrice = corpOps[0].updateOne.update.$set.sharePrice;

    // Sanity: new price > 0 and rounded to 2dp
    expect(newPrice).toBeGreaterThan(0);
    expect(newPrice).toBe(Math.round(newPrice * 100) / 100);

    // History bulkWrite must include sharePrice + recomputed marketCap +
    // post-bondTurn liquidCapital (so the Cash on Hand chart matches the
    // hero-header live corp.liquidCapital reading).
    const histOps = histBulk.mock.calls[0][0] as Array<{
      updateOne: {
        filter: { corporationId: ObjectId; turn: number };
        update: {
          $set: {
            sharePrice: number;
            marketCap: number;
            liquidCapital: number;
            cashSnapshotAt?: Date;
          };
        };
      };
    }>;
    expect(histOps).toHaveLength(1);
    expect(histOps[0].updateOne.filter.turn).toBe(turn);
    expect(histOps[0].updateOne.update.$set.sharePrice).toBe(newPrice);
    expect(histOps[0].updateOne.update.$set.marketCap).toBe(Math.round(newPrice * 1_000_000));
    // Critical: the persisted history liquidCapital must match the live corp
    // value (which already reflects bondTurn coupon flows), not the stale
    // pre-bondTurn snapshot the corp turn first wrote.
    expect(histOps[0].updateOne.update.$set.liquidCapital).toBe(corp.liquidCapital);
    expect(histOps[0].updateOne.update.$set.cashSnapshotAt).toBeInstanceOf(Date);
  });

  it("does not stamp cash from a different currency into the frozen reporting basis", async () => {
    db.collectionMocks.corporationHistory.find.mockReturnValue(
      makeCursor([{ ...histDoc, currencyCode: "CAD" }])
    );
    await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);
    const ops = db.collectionMocks.corporationHistory.bulkWrite.mock.calls[0][0] as Array<{
      updateOne: { update: { $set: Record<string, unknown> } };
    }>;
    expect(ops).toHaveLength(1);
    expect(ops[0].updateOne.update.$set).not.toHaveProperty("liquidCapital");
    expect(ops[0].updateOne.update.$set).not.toHaveProperty("cashSnapshotAt");
  });

  it.each([false, true])(
    "keeps the close frozen on retry (interrupted: %s)",
    async (interrupted) => {
      const { recomputeSharePricesAfterBondTurn } = await import("./recomputeSharePrices");
      const saved: { cashSnapshotAt?: Date; liquidCapital?: number } = {};
      let failAfterSnapshot = interrupted;
      db.collectionMocks.corporationHistory.find.mockImplementation(() =>
        makeCursor([{ ...histDoc, ...saved }])
      );
      db.collectionMocks.corporationHistory.bulkWrite.mockImplementation(
        async (
          ops: Array<{
            updateOne: {
              filter: { cashSnapshotAt?: unknown };
              update: { $set: { cashSnapshotAt?: Date; liquidCapital?: number } };
            };
          }>
        ) => {
          for (const op of ops)
            if (op.updateOne.update.$set.cashSnapshotAt && !saved.cashSnapshotAt)
              Object.assign(saved, op.updateOne.update.$set);
          if (failAfterSnapshot) {
            failAfterSnapshot = false;
            throw new Error("Interrupted after the cash snapshot");
          }
          return { matchedCount: ops.length, modifiedCount: ops.length };
        }
      );
      if (interrupted)
        await expect(recomputeSharePricesAfterBondTurn(turn, db as unknown as Db)).rejects.toThrow(
          "Interrupted after the cash snapshot"
        );
      else await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);
      const first = { ...saved };
      const original = corp.liquidCapital;
      try {
        corp.liquidCapital += 1000;
        await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);
        expect(saved).toEqual(first);
        expect(saved.cashSnapshotAt).toBeInstanceOf(Date);
      } finally {
        corp.liquidCapital = original;
      }
    }
  );

  it("reads this turn's snapshot without the shareholder register", async () => {
    // corporationHistory rows carry every shareholder and the SOE backing
    // breakdown; the pricing pass reads four numbers from them.
    const cursor = makeCursor([histDoc]);
    db.collectionMocks.corporationHistory.find.mockReturnValue(cursor);

    const { recomputeSharePricesAfterBondTurn } = await import("./recomputeSharePrices");
    await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);

    const projected = cursor.project.mock.calls[0][0] as Record<string, number>;
    expect(projected.corporationId).toBe(1);
    expect(projected.sharePrice).toBe(1);
    expect(projected.sectorNPV).toBe(1);
    expect(projected.perTurnBondCouponIncome).toBe(1);
    expect(projected.perTurnBondDragOnNetIncome).toBe(1);
    expect(projected).not.toHaveProperty("shareholders");
    expect(projected).not.toHaveProperty("soeBacking");
  });

  it("reprices a corp with an unrecognized countryId instead of crashing the whole phase", async () => {
    // Incident 2026-07-22: a corp kept the pre-rename "BY" Belarus code after
    // 348fcf61b renamed it to "BLR" without a data migration. getCountryConfig
    // returned undefined and `.centralBank.defaultPrimeRate` crashed here,
    // aborting recomputeSharePricesAfterBondTurn for every corporation in the
    // world, not just this one.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const staleCountryCorp = { ...corp, countryId: "BY" } as unknown as Corporation;
    db.collectionMocks.corporations.find.mockReturnValue(makeCursor([staleCountryCorp]));

    const { recomputeSharePricesAfterBondTurn } = await import("./recomputeSharePrices");
    const result = await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);

    expect(result.corpsRepriced).toBe(1);
    expect(result.corpsSkipped).toBe(0);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("ignores shareEscrowBalance: a deeply negative escrow does not depress price", async () => {
    // Regression for the BilliBilli (#125) crash: a large negative market-making
    // escrow must NOT drag the share price. tangibleBook is driven by liquid +
    // sectorNPV (+ held bonds) only; escrow is no longer a valuation input.
    const escrowCorp = {
      ...corp,
      shareEscrowBalance: -500_000_000, // dwarfs liquid(100M) + sectorNPV(50M)
    } as unknown as Corporation;
    db.collectionMocks.corporations.find.mockReturnValue(makeCursor([escrowCorp]));

    const { recomputeSharePricesAfterBondTurn } = await import("./recomputeSharePrices");
    await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);

    const corpOps = db.collectionMocks.corporations.bulkWrite.mock.calls[0][0] as Array<{
      updateOne: { update: { $set: { sharePrice: number } } };
    }>;
    const newPrice = corpOps[0].updateOne.update.$set.sharePrice;
    // With escrow removed, price tracks liquid+sectorNPV (>= 150 per share).
    // Under the old code the -500M escrow floored tangibleBook to 0 -> price ~= 0.01.
    expect(newPrice).toBeGreaterThan(100);
  });

  it("counts retained float-sale cash in tangible book", async () => {
    // Float-sale cash is a real corporate asset. The share count already captures
    // dilution, so subtracting the cash again makes a cash-rich issuer worth less
    // than the money on its balance sheet.
    const issuanceCorp = {
      ...corp,
      liquidCapital: 200_000_000,
      sharePrice: 0.5,
      shareIssuanceProceeds: 100_000_000,
    } as unknown as Corporation;
    const cashOnlyHistory = {
      ...histDoc,
      sharePrice: 0.5,
      marketCap: 500_000,
      liquidCapital: 200_000_000,
      revenue: 0,
      totalCosts: 0,
      income: 0,
      incomePreDividends: 0,
      sectorNPV: 0,
      perTurnBondCouponIncome: 0,
      perTurnBondDragOnNetIncome: 0,
    } as CorporationHistory;
    db.collectionMocks.corporations.find.mockReturnValue(makeCursor([issuanceCorp]));
    db.collectionMocks.bonds.find.mockReturnValue(makeCursor([]));
    db.collectionMocks.corporationHistory.find.mockReturnValue(makeCursor([cashOnlyHistory]));

    const { recomputeSharePricesAfterBondTurn } = await import("./recomputeSharePrices");
    await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);

    const corpOps = db.collectionMocks.corporations.bulkWrite.mock.calls[0][0] as Array<{
      updateOne: { update: { $set: { sharePrice: number } } };
    }>;
    const newPrice = corpOps[0].updateOne.update.$set.sharePrice;

    expect(newPrice).toBe(200);
  });

  it("under plants, trailing sector-NPV growth earns a premium over flat NPV", async () => {
    // The CEO growth slider is dead under plants, so g comes from trailing
    // sector-NPV growth. Same corp, same current snapshot; only the priors
    // differ. Both priors anchor the smoothing term at $7 so the rate
    // limiter does not mask the premium.
    db.collection("gameConfig");
    db.collectionMocks.gameConfig.findOne.mockResolvedValue({ marketSystemMode: "plants" });

    const growthCorp = {
      ...corp,
      liquidCapital: 1_000_000,
      sharePrice: 7,
      totalShares: 1_000_000,
      earningsHistory: [1_000_000, 1_000_000, 1_000_000],
    } as unknown as Corporation;
    const currentHist = {
      ...histDoc,
      sharePrice: 7,
      sectorNPV: 500_000,
      perTurnBondCouponIncome: 0,
      perTurnBondDragOnNetIncome: 0,
    };
    const priorAt = (t: number, npv: number) => ({
      _id: new ObjectId(),
      corporationId: corp._id,
      turn: t,
      sharePrice: 7,
      sectorNPV: npv,
    });
    const runWithPriors = async (npvs: number[]) => {
      vi.clearAllMocks();
      db.collectionMocks.gameConfig.findOne.mockResolvedValue({ marketSystemMode: "plants" });
      db.collectionMocks.corporations.find.mockReturnValue(makeCursor([growthCorp]));
      db.collectionMocks.bonds.find.mockReturnValue(makeCursor([]));
      const priors = npvs.map((npv, i) => priorAt(turn - npvs.length + i, npv));
      db.collectionMocks.corporationHistory.find.mockReturnValue(
        makeCursor([...priors, currentHist])
      );
      const { recomputeSharePricesAfterBondTurn } = await import("./recomputeSharePrices");
      await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);
      const ops = db.collectionMocks.corporations.bulkWrite.mock.calls[0][0] as Array<{
        updateOne: { update: { $set: { sharePrice: number } } };
      }>;
      return ops[0].updateOne.update.$set.sharePrice;
    };

    const growing = await runWithPriors([400_000, 400_000, 400_000]);
    const flat = await runWithPriors([500_000, 500_000, 500_000]);
    expect(growing).toBeGreaterThan(flat);
    // Flat history pays no premium: price is book + earnings only.
    expect(flat).toBeGreaterThan(0);
  });

  it("with funded valuation, growth comes from real output sold, not nominal sector value", async () => {
    // A price climb raises nominal sector value on the same (or no) sales; that
    // must not earn the growth premium. Real output growth still does.
    db.collection("gameConfig");
    const config = { marketSystemMode: "plants", fundedValuationStage: 1 };
    const growthCorp = {
      ...corp,
      liquidCapital: 1_000_000,
      sharePrice: 7,
      totalShares: 1_000_000,
      earningsHistory: [1_000_000, 1_000_000, 1_000_000],
    } as unknown as Corporation;
    const currentHist = {
      ...histDoc,
      sharePrice: 7,
      sectorNPV: 500_000,
      realOutputAnchor: 1_000,
      perTurnBondCouponIncome: 0,
      perTurnBondDragOnNetIncome: 0,
    };
    const runWithPriors = async (priorsIn: Array<{ npv: number; real: number }>) => {
      vi.clearAllMocks();
      db.collectionMocks.gameConfig.findOne.mockResolvedValue(config);
      db.collectionMocks.corporations.find.mockReturnValue(makeCursor([growthCorp]));
      db.collectionMocks.bonds.find.mockReturnValue(makeCursor([]));
      const priors = priorsIn.map((p, i) => ({
        _id: new ObjectId(),
        corporationId: corp._id,
        turn: turn - priorsIn.length + i,
        sharePrice: 7,
        sectorNPV: p.npv,
        realOutputAnchor: p.real,
      }));
      db.collectionMocks.corporationHistory.find.mockReturnValue(
        makeCursor([...priors, currentHist])
      );
      const { recomputeSharePricesAfterBondTurn } = await import("./recomputeSharePrices");
      await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);
      const ops = db.collectionMocks.corporations.bulkWrite.mock.calls[0][0] as Array<{
        updateOne: { update: { $set: { sharePrice: number } } };
      }>;
      return ops[0].updateOne.update.$set.sharePrice;
    };

    const flat = Array.from({ length: 3 }, () => ({ npv: 500_000, real: 1_000 }));
    const priceOnly = Array.from({ length: 3 }, () => ({ npv: 400_000, real: 1_000 }));
    const realGrowth = Array.from({ length: 3 }, () => ({ npv: 500_000, real: 800 }));
    const flatPrice = await runWithPriors(flat);
    expect(await runWithPriors(priceOnly)).toBe(flatPrice);
    expect(await runWithPriors(realGrowth)).toBeGreaterThan(flatPrice);
  });

  it("skips corps with no same-turn history snapshot (defensive)", async () => {
    db.collectionMocks.corporationHistory.find.mockReturnValue(makeCursor([]));
    const { recomputeSharePricesAfterBondTurn } = await import("./recomputeSharePrices");
    const result = await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);
    expect(result.corpsRepriced).toBe(0);
    expect(result.corpsSkipped).toBe(1);
    expect(db.collectionMocks.corporations.bulkWrite).not.toHaveBeenCalled();
    expect(db.collectionMocks.corporationHistory.bulkWrite).not.toHaveBeenCalled();
  });

  it("returns zero results when no corporations exist", async () => {
    db.collectionMocks.corporations.find.mockReturnValue(makeCursor([]));
    const { recomputeSharePricesAfterBondTurn } = await import("./recomputeSharePrices");
    const result = await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);
    expect(result.corpsRepriced).toBe(0);
    expect(result.corpsSkipped).toBe(0);
  });

  it("during split cooldown, uses corp.sharePrice (post-split scaled) not turn-1 history as prior", async () => {
    // Scenario: a heavily over-priced corp just did a 10:1 reverse split. The
    // consolidate route wrote corp.sharePrice = 1000 (cap-preserving 10× scale
    // from prev $100). Turn-1 history holds the PRE-split price = 100. The
    // corp's natural BSP is LOW ($10), so without the cooldown prior-swap the
    // recompute would use prior=100 with 0.15 weight (= contribution $15),
    // pulling the price toward BSP=$10 → result ≈ $13. With the prior-swap
    // recompute uses prior=1000 with 0.7 weight (= contribution $700),
    // holding the price near the scaled value → result ≈ $702.
    const splitCorp: Corporation = {
      ...corp,
      liquidCapital: 10_000_000, // tiny equity → very low natural BSP
      sharePrice: 1000, // post-split scaled (10× pre-split $100)
      lastShareStructureTurn: turn, // cooldown == 0 (just split this turn)
    } as unknown as Corporation;
    const splitHistDoc: CorporationHistory = {
      ...histDoc,
      sharePrice: 1000, // placeholder from corp turn (also scaled)
      sectorNPV: 0, // zero out NPV so BSP is dominated by liquidCapital
      perTurnBondCouponIncome: 0,
      perTurnBondDragOnNetIncome: 0,
      income: 0,
      incomePreDividends: 0,
      revenue: 0,
      totalCosts: 0,
    };
    const prevHistDoc = {
      _id: new ObjectId(),
      corporationId: corp._id,
      turn: turn - 1,
      sharePrice: 100, // pre-split price
      totalShares: 10_000_000,
      marketCap: 1_000_000_000,
      liquidCapital: 0,
      revenue: 0,
      totalCosts: 0,
      income: 0,
      marketingStrength: 0,
      logisticsStrength: 0,
      dividendRate: 0,
      createdAt: new Date(),
    };
    db.collectionMocks.corporations.find.mockReturnValue(makeCursor([splitCorp]));
    db.collectionMocks.bonds.find.mockReturnValue(makeCursor([])); // no bonds: keep equity simple
    db.collectionMocks.corporationHistory.find.mockReturnValue(
      makeCursor([prevHistDoc, splitHistDoc])
    );

    const { recomputeSharePricesAfterBondTurn } = await import("./recomputeSharePrices");
    await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);
    const cooldownOps = db.collectionMocks.corporations.bulkWrite.mock.calls[0][0] as Array<{
      updateOne: { update: { $set: { sharePrice: number } } };
    }>;
    const priceInCooldown = cooldownOps[0].updateOne.update.$set.sharePrice;

    // Same equity setup but no cooldown: the recompute would instead use
    // prevHistDoc.sharePrice = 100 as prior with normal 0.15 weight, AND apply
    // 0.6 weight to BSP=$10. Result is dominated by BSP, much lower than the
    // cooldown run that anchors to corp.sharePrice = 1000.
    vi.clearAllMocks();
    const noCooldownCorp: Corporation = {
      ...corp,
      liquidCapital: 10_000_000,
      sharePrice: 1000,
      lastShareStructureTurn: null,
    } as unknown as Corporation;
    db.collectionMocks.corporations.find.mockReturnValue(makeCursor([noCooldownCorp]));
    db.collectionMocks.bonds.find.mockReturnValue(makeCursor([]));
    db.collectionMocks.corporationHistory.find.mockReturnValue(
      makeCursor([prevHistDoc, splitHistDoc])
    );
    await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);
    const noCooldownOps = db.collectionMocks.corporations.bulkWrite.mock.calls[0][0] as Array<{
      updateOne: { update: { $set: { sharePrice: number } } };
    }>;
    const priceWithoutCooldown = noCooldownOps[0].updateOne.update.$set.sharePrice;

    // The cooldown still swaps the prior to corp.sharePrice, but since the
    // wash-trade incident fix the anchor is clamped to within
    // STOCK_SPLIT_PREV_ANCHOR_MAX_RATIO (3x) of the fresh fundamental, so a
    // post-split price 100x above fundamentals can no longer become the new
    // fundamental. Here fundamental ~ $10, so the $1000 anchor clamps to $30
    // and the blend lands at 0.7 * 30 + 0.3 * 10 = $24.
    expect(priceInCooldown).toBeGreaterThan(10); // still anchored above raw fundamental
    expect(priceInCooldown).toBeLessThan(31); // but clamped to <= 3x fundamental blend
    expect(priceInCooldown).toBeCloseTo(24, 0);
    // The no-cooldown path does NOT snap to BSP=$10 in a single turn. Because it
    // skips the split-cooldown smoothing, it instead runs through the per-turn
    // rate limiter (issue #2888, rateLimitPrice), which caps a single-turn drop
    // at SHARE_PRICE_MAX_TURN_MOVE (35%) of the prior. With the turn-1 prior at
    // $100 the floor is 100 * (1 - 0.35) = $65, so this turn lands exactly there
    // and keeps converging toward BSP over subsequent turns.
    expect(priceWithoutCooldown).toBeCloseTo(65, 5); // rate-limited 35% drop from $100 prior
  });

  it("intra-hour tick reprices the live price only, with a CAS and the turn's prior", async () => {
    const { recomputeSharePricesAfterBondTurn } = await import("./recomputeSharePrices");
    const live = { ...corp, fundamentalSharePrice: 101.5 } as unknown as Corporation;
    db.collectionMocks.corporations.find.mockReturnValue(makeCursor([live]));
    db.collectionMocks.corporations.bulkWrite.mockResolvedValueOnce({ matchedCount: 1 });

    const tick = await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db, {
      intraHour: true,
    });
    expect(tick).toEqual({ corpsRepriced: 1, corpsSkipped: 0 });
    // History is the turn's record: a tick never rewrites it.
    expect(db.collectionMocks.corporationHistory.bulkWrite).not.toHaveBeenCalled();
    const [ops, options] = db.collectionMocks.corporations.bulkWrite.mock.calls[0] as [
      Array<{
        updateOne: { filter: Record<string, unknown>; update: { $set: { sharePrice: number } } };
      }>,
      { ordered: boolean },
    ];
    expect(ops[0].updateOne.filter).toMatchObject({ _id: live._id, fundamentalSharePrice: 101.5 });
    expect(options).toEqual({ ordered: false });

    // Same inputs as the turn: identical price, so repeated ticks cannot drift.
    db.collectionMocks.corporations.bulkWrite.mockClear();
    await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);
    const turnOps = db.collectionMocks.corporations.bulkWrite.mock.calls[0][0] as typeof ops;
    expect(turnOps[0].updateOne.update.$set.sharePrice).toBe(
      ops[0].updateOne.update.$set.sharePrice
    );
  });

  it("intra-hour tick counts a corp moved by a concurrent writer as skipped", async () => {
    const { recomputeSharePricesAfterBondTurn } = await import("./recomputeSharePrices");
    db.collectionMocks.corporations.bulkWrite.mockResolvedValueOnce({ matchedCount: 0 });
    const tick = await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db, {
      intraHour: true,
    });
    expect(tick).toEqual({ corpsRepriced: 0, corpsSkipped: 1 });
  });

  it("turn pass guards each price write so a mid-phase IPO or share issue wins", async () => {
    const { recomputeSharePricesAfterBondTurn } = await import("./recomputeSharePrices");
    const live = { ...corp, fundamentalSharePrice: 101.5 } as unknown as Corporation;
    db.collectionMocks.corporations.find.mockReturnValue(makeCursor([live]));
    db.collectionMocks.corporations.bulkWrite.mockResolvedValueOnce({ matchedCount: 0 });

    const result = await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);

    const [ops] = db.collectionMocks.corporations.bulkWrite.mock.calls[0] as [
      Array<{ updateOne: { filter: Record<string, unknown> } }>,
    ];
    expect(ops[0].updateOne.filter).toMatchObject({ _id: live._id, fundamentalSharePrice: 101.5 });
    expect(result).toEqual({ corpsRepriced: 0, corpsSkipped: 1 });
  });

  describe("recomputeTurnSharePrices", () => {
    beforeEach(() => {
      applyMultipliers.mockResolvedValue({ updated: 1, pulseCount: 0 });
    });

    it("plans investor sentiment in the same corporation write", async () => {
      const { recomputeTurnSharePrices } = await import("./recomputeSharePrices");
      const result = await recomputeTurnSharePrices(turn, db as unknown as Db);

      // Phase telemetry/result shape is the recompute result, unchanged.
      expect(result).toEqual({ corpsRepriced: 1, corpsSkipped: 0 });
      expect(applyMultipliers).toHaveBeenCalledTimes(1);
      expect(applyMultipliers).toHaveBeenCalledWith(
        db,
        expect.objectContaining({
          preloadedSectors: expect.any(Array),
          operations: expect.any(Array),
          fundamentalPrices: expect.any(Map),
        })
      );
      expect(applyMultipliers.mock.invocationCallOrder[0]).toBeLessThan(
        db.collectionMocks.corporations.bulkWrite.mock.invocationCallOrder[0]
      );
    });

    it("guards and writes the fundamental price and multipliers in the same operation", async () => {
      const actual = await vi.importActual<
        typeof import("@/lib/corporations/applyPriceMultipliers")
      >("@/lib/corporations/applyPriceMultipliers");
      applyMultipliers.mockImplementationOnce(actual.applyPriceMultipliers);
      const live = {
        ...corp,
        fundamentalSharePrice: 101.5,
        priceMultiplierRevision: 7,
        orderFlowWindowBuyValue: 5,
        orderFlowWindowSellValue: 2,
      };
      db.collectionMocks.corporations.find.mockReturnValue(makeCursor([live]));
      const { recomputeTurnSharePrices } = await import("./recomputeSharePrices");

      expect(await recomputeTurnSharePrices(turn, db as unknown as Db)).toEqual({
        corpsRepriced: 1,
        corpsSkipped: 0,
      });

      const [historyOps] = db.collectionMocks.corporationHistory.bulkWrite.mock.calls[0];
      const fundamentalPrice = historyOps[0].updateOne.update.$set.sharePrice;
      expect(db.collectionMocks.corporations.bulkWrite).toHaveBeenCalledExactlyOnceWith(
        [
          {
            updateOne: {
              filter: {
                _id: live._id,
                fundamentalSharePrice: 101.5,
                priceMultiplierRevision: 7,
                sharePrice: live.sharePrice,
                publicFloat: live.publicFloat,
                totalShares: live.totalShares,
              },
              update: {
                $inc: {
                  priceMultiplierRevision: 1,
                  orderFlowWindowBuyValue: -5,
                  orderFlowWindowSellValue: -2,
                },
                $set: {
                  fundamentalSharePrice: fundamentalPrice,
                  sharePrice: expect.any(Number),
                  orderFlowMultiplier: expect.any(Number),
                  updatedAt: expect.any(Date),
                },
              },
            },
          },
        ],
        { ordered: false }
      );
    });

    it("still plans a standalone multiplier write when the history snapshot is missing", async () => {
      const actual = await vi.importActual<
        typeof import("@/lib/corporations/applyPriceMultipliers")
      >("@/lib/corporations/applyPriceMultipliers");
      applyMultipliers.mockImplementationOnce(actual.applyPriceMultipliers);
      const live = { ...corp, fundamentalSharePrice: 101.5 };
      db.collectionMocks.corporations.find.mockReturnValue(makeCursor([live]));
      db.collectionMocks.corporationHistory.find.mockReturnValue(makeCursor([]));
      const { recomputeTurnSharePrices } = await import("./recomputeSharePrices");

      expect(await recomputeTurnSharePrices(turn, db as unknown as Db)).toEqual({
        corpsRepriced: 0,
        corpsSkipped: 1,
      });

      expect(db.collectionMocks.corporations.bulkWrite).toHaveBeenCalledTimes(1);
      const [ops] = db.collectionMocks.corporations.bulkWrite.mock.calls[0];
      expect(ops[0].updateOne.filter).toMatchObject({
        _id: live._id,
        fundamentalSharePrice: live.fundamentalSharePrice,
      });
      expect(ops[0].updateOne.update.$set).not.toHaveProperty("fundamentalSharePrice");
      expect(db.collectionMocks.corporationHistory.bulkWrite).not.toHaveBeenCalled();
    });

    it("preserves operatingReserveBalance and quarterlyReportFactor when recomputing", async () => {
      const strongReports = [
        { publishedTurn: turn - 13, revenue: 1_000_000, netIncome: 100_000 },
        { publishedTurn: turn - 1, revenue: 2_000_000, netIncome: 800_000 },
      ];
      const corpWithReserve = {
        ...corp,
        liquidCapital: 10_000_000,
        operatingReserveBalance: 10_000_000,
        quarterlyReports: strongReports,
      } as unknown as Corporation;
      db.collectionMocks.corporations.find.mockReturnValue(makeCursor([corpWithReserve]) as any);

      await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);
      const reserveOps = db.collectionMocks.corporations.bulkWrite.mock.calls[0][0] as Array<{
        updateOne: { update: { $set: { fundamentalSharePrice: number; sharePrice: number } } };
      }>;
      const withReserveAndBeat = reserveOps[0].updateOne.update.$set.fundamentalSharePrice;

      // Baseline with same total cash (20M) but no quarterly report boost
      db.collectionMocks.corporations.bulkWrite.mockClear();
      db.collectionMocks.corporations.find.mockReturnValue(
        makeCursor([
          { ...corp, liquidCapital: 20_000_000, operatingReserveBalance: 0, quarterlyReports: [] },
        ]) as any
      );
      await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);
      const baseOps = db.collectionMocks.corporations.bulkWrite.mock.calls[0][0] as Array<{
        updateOne: { update: { $set: { fundamentalSharePrice: number; sharePrice: number } } };
      }>;
      const baseline = baseOps[0].updateOne.update.$set.fundamentalSharePrice;

      // Baseline missing reserve (10M cash only, same strong reports)
      db.collectionMocks.corporations.bulkWrite.mockClear();
      db.collectionMocks.corporations.find.mockReturnValue(
        makeCursor([
          {
            ...corp,
            liquidCapital: 10_000_000,
            operatingReserveBalance: 0,
            quarterlyReports: strongReports,
          },
        ]) as any
      );
      await recomputeSharePricesAfterBondTurn(turn, db as unknown as Db);
      const lowCashOps = db.collectionMocks.corporations.bulkWrite.mock.calls[0][0] as Array<{
        updateOne: { update: { $set: { fundamentalSharePrice: number; sharePrice: number } } };
      }>;
      const lowCash = lowCashOps[0].updateOne.update.$set.fundamentalSharePrice;

      // Verify projection includes both operatingReserveBalance and quarterlyReports
      const projection = db.collectionMocks.corporations.find.mock.calls[0][1]?.projection;
      expect(projection).toMatchObject({
        operatingReserveBalance: 1,
        quarterlyReports: 1,
      });
      // operatingReserveBalance lifts valuation above 60M-only cash
      expect(withReserveAndBeat).toBeGreaterThan(lowCash);
      // quarterlyReports factor lifts valuation above flat 100M baseline
      expect(withReserveAndBeat).toBeGreaterThan(baseline);
    });

    it("leaves the raw formula price in corporationHistory", async () => {
      // The next turn reads turn-1 history as the rate-limiter/smoothing prior,
      // so a multiplied price there would compound every turn.
      const { recomputeTurnSharePrices } = await import("./recomputeSharePrices");
      await recomputeTurnSharePrices(turn, db as unknown as Db);

      type CorpOps = Array<{ updateOne: { update: { $set: { sharePrice: number } } } }>;
      type HistOps = Array<{ updateOne: { update: { $set: { sharePrice: number } } } }>;

      const rawPrice = (db.collectionMocks.corporations.bulkWrite.mock.calls[0][0] as CorpOps)[0]
        .updateOne.update.$set.sharePrice;
      const histPrice = (
        db.collectionMocks.corporationHistory.bulkWrite.mock.calls[0][0] as HistOps
      )[0].updateOne.update.$set.sharePrice;

      expect(histPrice).toBe(rawPrice);
      // The helper issues no second history write of its own.
      expect(db.collectionMocks.corporationHistory.bulkWrite).toHaveBeenCalledTimes(1);
      expect(db.collectionMocks.corporationHistory.updateOne).not.toHaveBeenCalled();
      expect(db.collectionMocks.corporationHistory.updateMany).not.toHaveBeenCalled();
    });
  });
});

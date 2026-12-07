import { describe, it, expect, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import {
  loadPriorCreditRatings,
  recordedRevenueAndCosts,
  resolveSnapshotDenomination,
  foldDividendTaxIntoTaxMaps,
  isStockMarketCorporation,
  snapshotMarketCap,
} from "./marketCapSnapshot";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { Corporation } from "@/lib/db/types";
import type { CorpSnapshot } from "./types";

describe("snapshotMarketCap deferred publication", () => {
  it("publishes corporation history before queueing the market index and ratings", async () => {
    const memory = createInMemoryDb();
    const corpId = new ObjectId();
    const corp = {
      _id: corpId,
      name: "Company",
      countryId: "US",
      type: "manufacturing",
      userId: new ObjectId(),
      sharePrice: 1,
      totalShares: 100,
    } as Corporation;
    const snapshot = {
      corpId,
      actualSharePrice: 2,
      totalShares: 100,
      revenue: 10,
      totalCosts: 5,
      liquidCapital: 20,
      income: 5,
      incomePreDividends: 5,
      sectorNPV: 100,
      perTurnBondCouponIncome: 0,
      perTurnBondInterestExpense: 0,
      perTurnBondDragOnNetIncome: 0,
      dividendPaidPerTurn: 0,
      federalTaxPaid: 0,
      stateTaxPaid: 0,
      taxPaidByCountry: new Map(),
      taxPaidByCountryDomestic: new Map(),
      taxPaidByCountryForeign: new Map(),
      taxPaidByState: new Map(),
      taxPaidByStateDomestic: new Map(),
      taxPaidByStateForeign: new Map(),
      marketingStrength: 0,
      logisticsStrength: 0,
      rdScore: 0,
      dividendRate: 0,
      creditComposite: 0,
      creditRating: "AA",
      escrowBalanceAfter: 0,
    } as CorpSnapshot;
    memory.seed("corporationHistory", [
      {
        _id: new ObjectId(),
        corporationId: corpId,
        turn: 3,
        marketCap: 100,
        creditRating: "AA",
      },
    ]);
    memory.seed("marketCapHistory", [
      { _id: new ObjectId(), turn: 3, globalMarketCap: 1000, globalMarketIndex: 1000 },
    ]);
    const jobs: Array<() => Promise<void>> = [];
    await snapshotMarketCap(
      memory as typeof memory & Db,
      5,
      [corp],
      [snapshot],
      new Map([[corpId.toString(), corp]]),
      new Map(),
      new Date(0),
      () => 0.5,
      undefined,
      undefined,
      (_label, job) => jobs.push(job)
    );
    expect(memory.collection("corporationHistory").docs).toHaveLength(2);
    expect(memory.collection("marketCapHistory").docs).toHaveLength(1);
    expect(jobs).toHaveLength(1);
    await jobs[0]!();
    expect(memory.collection("marketCapHistory").docs.find((row) => row.turn === 5)).toMatchObject({
      turn: 5,
      globalMarketCap: 200,
      globalMarketIndex: 2000,
    });
    const inline = createInMemoryDb();
    inline.seed("corporationHistory", [
      { _id: new ObjectId(), corporationId: corpId, turn: 3, marketCap: 100, creditRating: "AA" },
    ]);
    inline.seed("marketCapHistory", [
      { _id: new ObjectId(), turn: 3, globalMarketCap: 1000, globalMarketIndex: 1000 },
    ]);
    await snapshotMarketCap(
      inline as typeof inline & Db,
      5,
      [corp],
      [snapshot],
      new Map([[corpId.toString(), corp]]),
      new Map(),
      new Date(0),
      () => 0.5
    );
    const deferredRow = memory.collection("marketCapHistory").docs.find((row) => row.turn === 5)!;
    const inlineRow = inline.collection("marketCapHistory").docs.find((row) => row.turn === 5)!;
    expect({ ...deferredRow, _id: undefined }).toEqual({ ...inlineRow, _id: undefined });
  });
});

describe("isStockMarketCorporation", () => {
  it("excludes private and hidden corporations from stock-market capitalization", () => {
    expect(isStockMarketCorporation({ isPrivate: true } as never)).toBe(false);
    expect(isStockMarketCorporation({ hiddenFromExchange: true } as never)).toBe(false);
  });

  it("includes a visible public corporation", () => {
    expect(isStockMarketCorporation({ isPrivate: false, hiddenFromExchange: false } as never)).toBe(
      true
    );
  });
});

/**
 * #2973: a corp history row must only be stamped with a `currencyCode` when its
 * FX rate is actually present and usable. Otherwise the monetary fields are
 * written as raw anchor (₳) while the label claims a local currency, and the
 * chart reader divides by the live rate -> up to ~100x understatement.
 */
describe("resolveSnapshotDenomination (#2973)", () => {
  const rates = new Map<CurrencyCode, number>([
    ["JPY", 106],
    ["CNY", 6.4],
    ["USD", 0.89],
  ]);

  it("stamps the code and rate when the FX rate is present", () => {
    expect(resolveSnapshotDenomination({ liquidCurrencyCode: "JPY" }, rates)).toEqual({
      code: "JPY",
      rate: 106,
    });
  });

  it("resolves the code from countryId when there is no explicit liquidCurrencyCode", () => {
    expect(resolveSnapshotDenomination({ countryId: "JP" }, rates)).toEqual({
      code: "JPY",
      rate: 106,
    });
  });

  it("falls back to anchor (no code) when the resolvable code's rate is MISSING", () => {
    // JPY resolves as the code but is absent from this map. Stamping "JPY" here
    // while writing unconverted anchor is exactly the #2973 trap.
    const noJpy = new Map<CurrencyCode, number>([["USD", 0.89]]);
    expect(resolveSnapshotDenomination({ liquidCurrencyCode: "JPY" }, noJpy)).toEqual({
      code: undefined,
      rate: 1,
    });
  });

  it("falls back to anchor when the rate is zero or negative", () => {
    const bad = new Map<CurrencyCode, number>([
      ["JPY", 0],
      ["CNY", -3],
    ]);
    expect(resolveSnapshotDenomination({ liquidCurrencyCode: "JPY" }, bad)).toEqual({
      code: undefined,
      rate: 1,
    });
    expect(resolveSnapshotDenomination({ liquidCurrencyCode: "CNY" }, bad)).toEqual({
      code: undefined,
      rate: 1,
    });
  });

  it("falls back to anchor when the corp has no resolvable currency", () => {
    expect(resolveSnapshotDenomination({}, rates)).toEqual({ code: undefined, rate: 1 });
  });
});

/**
 * #3115: the 50% dividend-received-deduction tax is folded into the Phase-8
 * history row (the Phase-3c updateOne no-op'd because the row didn't exist yet).
 * The fold must be non-mutating (the base maps are shared with the tax-ledger
 * emitter) and land in both the combined and domestic per-country maps.
 */
describe("foldDividendTaxIntoTaxMaps (#3115)", () => {
  it("returns copies and leaves the base maps untouched", () => {
    const base = new Map([["US", 100]]);
    const baseDom = new Map([["US", 100]]);
    const div = new Map([["US", 40]]);
    const out = foldDividendTaxIntoTaxMaps(base, baseDom, div);

    expect(base.get("US")).toBe(100); // not mutated
    expect(baseDom.get("US")).toBe(100);
    expect(out.mergedTaxByCountry.get("US")).toBe(140);
    expect(out.mergedTaxByCountryDomestic.get("US")).toBe(140);
    expect(out.divTaxTotalAnchor).toBe(40);
  });

  it("adds a new home country not present in the base maps", () => {
    const out = foldDividendTaxIntoTaxMaps(new Map(), new Map(), new Map([["NG", 25]]));
    expect(out.mergedTaxByCountry.get("NG")).toBe(25);
    expect(out.mergedTaxByCountryDomestic.get("NG")).toBe(25);
    expect(out.divTaxTotalAnchor).toBe(25);
  });

  it("sums across multiple countries and skips non-positive amounts", () => {
    const out = foldDividendTaxIntoTaxMaps(
      new Map([["US", 10]]),
      new Map([["US", 10]]),
      new Map([
        ["US", 5],
        ["UK", 0],
        ["DE", -3],
        ["JP", 7],
      ])
    );
    expect(out.mergedTaxByCountry.get("US")).toBe(15);
    expect(out.mergedTaxByCountry.get("JP")).toBe(7);
    expect(out.mergedTaxByCountry.has("UK")).toBe(false);
    expect(out.mergedTaxByCountry.has("DE")).toBe(false);
    expect(out.divTaxTotalAnchor).toBe(12); // 5 + 7
  });

  it("is a no-op when no dividend tax is supplied", () => {
    const out = foldDividendTaxIntoTaxMaps(new Map([["US", 10]]), new Map([["US", 10]]), undefined);
    expect(out.divTaxTotalAnchor).toBe(0);
    expect(out.mergedTaxByCountry.get("US")).toBe(10);
  });
});

describe("loadPriorCreditRatings", () => {
  it("uses immediate ratings and queries only missing or unrated corporations", async () => {
    const memory = createInMemoryDb();
    const rated = new ObjectId();
    const unrated = new ObjectId();
    const gap = new ObjectId();
    const history = memory.seed("corporationHistory", [
      { corporationId: unrated, turn: 8, creditRating: "A" },
      { corporationId: unrated, turn: 9 },
      { corporationId: gap, turn: 7, creditRating: "BBB" },
    ]);
    const aggregate = vi.spyOn(history, "aggregate");

    const ratings = await loadPriorCreditRatings(
      memory as typeof memory & Db,
      [rated, unrated, gap],
      10,
      [{ corporationId: rated, creditRating: "AA" }, { corporationId: unrated }]
    );

    expect(ratings).toEqual(
      new Map([
        [rated.toHexString(), "AA"],
        [gap.toHexString(), "BBB"],
        [unrated.toHexString(), "A"],
      ])
    );
    expect(aggregate.mock.calls.map(([pipeline]) => pipeline?.[0])).toEqual([
      { $match: { corporationId: { $in: [gap] }, turn: { $lt: 10 } } },
      {
        $match: {
          corporationId: { $in: [unrated] },
          turn: { $lt: 10 },
          creditRating: { $exists: true, $type: "string" },
        },
      },
    ]);
  });

  it("returns each corporation's most recent string rating, looking past unrated rows", async () => {
    const memory = createInMemoryDb();
    const rated = new ObjectId();
    const unratedLatest = new ObjectId();
    const neverRated = new ObjectId();
    const untracked = new ObjectId();
    memory.seed("corporationHistory", [
      { _id: new ObjectId(), corporationId: rated, turn: 9, creditRating: "A" },
      { _id: new ObjectId(), corporationId: rated, turn: 10, creditRating: "AA" },
      { _id: new ObjectId(), corporationId: unratedLatest, turn: 8, creditRating: "BB" },
      { _id: new ObjectId(), corporationId: unratedLatest, turn: 9, creditRating: "BBB" },
      { _id: new ObjectId(), corporationId: unratedLatest, turn: 10 },
      { _id: new ObjectId(), corporationId: neverRated, turn: 10, creditRating: null },
      { _id: new ObjectId(), corporationId: untracked, turn: 10, creditRating: "C" },
    ]);

    const ratings = await loadPriorCreditRatings(memory as typeof memory & Db, [
      rated,
      unratedLatest,
      neverRated,
    ]);

    expect(Object.fromEntries(ratings)).toEqual({
      [rated.toString()]: "AA",
      [unratedLatest.toString()]: "BBB",
    });
    expect(
      Object.fromEntries(
        await loadPriorCreditRatings(memory as typeof memory & Db, [rated, unratedLatest], 10)
      )
    ).toEqual({
      [rated.toString()]: "A",
      [unratedLatest.toString()]: "BBB",
    });
  });
});

describe("recordedRevenueAndCosts", () => {
  const costBreakdown = {
    wages: 30,
    inputs: 20,
    maintenance: 10,
    managementOverhead: 0,
    dominanceCost: 0,
    freight: 0,
    budgets: 5,
    other: 5,
  };
  it("records a store company's revenue at the full value of goods sold, income unchanged", () => {
    // Markup 120 (economic revenue), costs 70, goods resold 300.
    const r = recordedRevenueAndCosts(
      { revenue: 120, totalCosts: 70, storeGoods: 300, costBreakdown },
      (x) => x * 2
    );
    expect(r.revenue).toBe(840);
    expect(r.totalCosts).toBe(740);
    expect(r.revenue - r.totalCosts).toBe((120 - 70) * 2);
    expect(r.storeGoodsCost).toBe(600);
    expect(r.costBreakdown?.goodsResold).toBe(600);
    // The cost parts still add up to the recorded total.
    const parts = Object.values(r.costBreakdown!).reduce((n, v) => n + (v ?? 0), 0);
    expect(parts).toBe(r.totalCosts);
  });

  it("changes nothing for a company without stores", () => {
    const r = recordedRevenueAndCosts({ revenue: 120, totalCosts: 70, costBreakdown }, (x) => x);
    expect(r).toEqual({ revenue: 120, totalCosts: 70, costBreakdown });
  });
});

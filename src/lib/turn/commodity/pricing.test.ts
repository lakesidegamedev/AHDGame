import { describe, expect, it } from "vitest";
import {
  COMMODITY_TYPES,
  COMMODITY_PRICE_DRIFT_RATE,
  NATIONAL_PRICE_ADJUSTMENT_RATE,
  type CommodityType,
} from "@/lib/constants/commodities";
import type { CommodityPrice } from "@/lib/db/types";
import {
  buildLaggedRatios,
  buildNudgeMap,
  buildPriceHistoryDocs,
  priceCommodity,
  type CommodityPricingContext,
} from "./pricing";
import { settleFreightNetwork } from "@/lib/logistics/settlement";
import { cappedGoodTarget } from "@/lib/market/cappedGoodTarget";
import type { CountryId } from "@/lib/constants/countries";
import type { CountryLedger, GlobalLedger, StateLedger } from "./ledgerTypes";

const BASE = Object.fromEntries(COMMODITY_TYPES.map((c) => [c, 100])) as Record<
  CommodityType,
  number
>;

function commodityPrice(overrides: Partial<CommodityPrice> = {}): CommodityPrice {
  return {
    commodity: "food",
    basePrice: 100,
    globalPrice: 100,
    globalSupply: 100,
    globalDemand: 100,
    statePrices: {},
    stateSupply: {},
    stateDemand: {},
    turn: 1,
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

function balanceMaps(food: { supply: number; demand: number }): {
  global: GlobalLedger;
  byState: StateLedger;
  byCountry: CountryLedger;
} {
  const one = () => ({ supply: 0, demand: 0 });
  const global: GlobalLedger = new Map(COMMODITY_TYPES.map((c) => [c, one()]));
  const byState: StateLedger = new Map([
    ["s1", new Map(COMMODITY_TYPES.map((c) => [c, c === "food" ? { ...food } : one()]))],
  ]);
  const byCountry: CountryLedger = new Map([
    ["US", new Map(COMMODITY_TYPES.map((c) => [c, c === "food" ? { ...food } : one()]))],
  ]);
  global.set("food", { ...food });
  return { global, byState, byCountry };
}

function pricingContext(
  food: { supply: number; demand: number },
  overrides?: Partial<CommodityPricingContext>
): CommodityPricingContext {
  const { global, byState, byCountry } = balanceMaps(food);
  return {
    ledgerBasePrices: BASE,
    commodityNominalPriceIndex: 1,
    scarcityDriftEnabled: false,
    commandEconomyEnabled: false,
    priceCurrentYear: null,
    freightRampFraction: 1,
    freightSettlement: null,
    existingPriceMap: new Map(),
    nudgeMap: new Map(),
    laggedRatios: new Map(),
    reachableBooks: new Map(),
    global,
    byCountry,
    byState,
    allStates: [{ _id: "s1" }],
    stateToCountry: new Map([["s1", "US"]]),
    demandTruncated: new Map(),
    scarcityMultByCommodity: new Map(),
    appliedGlobalPrices: new Map(),
    appliedStatePrices: new Map(),
    appliedNationalPrices: new Map(),
    turn: 1,
    now: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("buildNudgeMap", () => {
  it("keeps only docs carrying a nudge price", () => {
    const out = buildNudgeMap([
      { commodity: "food", nudgePrice: 70 },
      { commodity: "vehicles", nudgePrice: null },
    ] as Pick<CommodityPrice, "commodity" | "nudgePrice">[]);
    expect(out.get("food")).toBe(70);
    expect(out.has("vehicles")).toBe(false);
  });
});

describe("buildLaggedRatios", () => {
  it("ratios prior price against the nominal-scaled base", () => {
    const out = buildLaggedRatios(
      BASE,
      new Map([["food", commodityPrice({ globalPrice: 200 })]]),
      1
    );
    expect(out.get("food")).toBe(2);
    expect(out.has("vehicles")).toBe(false);
  });
});

describe("priceCommodity", () => {
  it("writes a full price op and records applied prices", () => {
    const ctx = pricingContext({ supply: 100, demand: 120 });
    const seen = new Set<string>();
    const { commodity, priceOp } = priceCommodity(ctx, "food", seen);
    expect(commodity).toBe("food");
    const set = priceOp.updateOne.update.$set;
    const nationalPrices = set.nationalPrices;
    expect(set.globalPrice).toBeGreaterThan(0);
    expect(set.statePrices["s1"]).toBeGreaterThan(0);
    expect(nationalPrices).toBeDefined();
    expect(nationalPrices?.["US"]).toBeGreaterThan(0);
    expect(set.nudgePrice).toBeNull();
    expect(set.stateNudges).toEqual({});
    expect(priceOp.updateOne.upsert).toBe(true);
    expect(seen.has("s1")).toBe(true);
    expect(ctx.appliedGlobalPrices.get("food")).toBe(set.globalPrice);
    expect(ctx.appliedNationalPrices.get("food")!["US"]).toBe(nationalPrices?.["US"]);
  });

  it("preserves build-only cap evidence on a funded surplus and clears it on the next turn", () => {
    const gap = { byState: { s1: 4 }, byCountry: { US: 7 } };
    const balance = { supply: 130, demand: 100 };
    const ctx = pricingContext(balance, {
      fundedPricing: true,
      demandTruncated: new Map([["food", 50]]),
      capGaps: new Map([["food", gap]]),
    });
    const active = priceCommodity(ctx, "food", new Set()).priceOp.updateOne.update;
    const next = priceCommodity(
      pricingContext(balance, {
        fundedPricing: true,
        existingPriceMap: new Map([["food", commodityPrice({ buildDemandCapGap: gap })]]),
      }),
      "food",
      new Set()
    ).priceOp.updateOne.update;

    expect(active.$set).toMatchObject({
      globalDemand: 100,
      globalSupply: 130,
      buildDemandCapGap: gap,
    });
    expect(active.$set.demandTruncatedUnits).toBeUndefined();
    expect(next.$unset).toMatchObject({ buildDemandCapGap: "" });
  });

  it("moves the scarcity multiplier by the funded rule on a funded turn, not the momentum ratchet", () => {
    const existing = new Map([
      [
        "food",
        {
          commodity: "food",
          basePrice: 200,
          globalPrice: 300,
          scarcityMult: 1.5,
          scarcityImbalanceHistory: [0.5, 0.5, 0.5, 0.5, 0.5],
        },
      ],
    ]) as unknown as CommodityPricingContext["existingPriceMap"];
    const funded = pricingContext(
      { supply: 100, demand: 200 },
      {
        scarcityDriftEnabled: true,
        commodityFixStage: 6,
        fundedPricing: true,
        existingPriceMap: existing,
      }
    );
    priceCommodity(funded, "food", new Set());
    expect(funded.scarcityMultByCommodity.get("food")).toBeCloseTo(1.5 * 1.06, 9);
    const legacy = pricingContext(
      { supply: 100, demand: 200 },
      { scarcityDriftEnabled: true, commodityFixStage: 6, existingPriceMap: existing }
    );
    priceCommodity(legacy, "food", new Set());
    // A flat shortage reads as no change in momentum mode: no rise.
    expect(legacy.scarcityMultByCommodity.get("food")!).toBeLessThanOrEqual(1.5);
  });

  it("drifts the state price toward target at the drift rate", () => {
    const bal = { supply: 100, demand: 200 };
    const first = pricingContext(bal);
    const { priceOp: op1 } = priceCommodity(first, "food", new Set());
    const target = op1.updateOne.update.$set.statePrices["s1"];
    const globalG = op1.updateOne.update.$set.globalPrice;

    const start = target * 2;
    const second = pricingContext(bal, {
      existingPriceMap: new Map([
        ["food", commodityPrice({ globalPrice: globalG, statePrices: { s1: start } })],
      ]),
      appliedGlobalPrices: new Map(),
      appliedStatePrices: new Map(),
      appliedNationalPrices: new Map(),
    });
    const { priceOp: op2 } = priceCommodity(second, "food", new Set());
    const next = op2.updateOne.update.$set.statePrices["s1"];
    // Same balances and same lagged global ⇒ same target; one drift step.
    expect(next).toBeCloseTo(start + COMMODITY_PRICE_DRIFT_RATE * (target - start), 2);
  });

  it("moves the national price one adjustment step from last turn's national price", () => {
    const bal = { supply: 100, demand: 200 };
    const { priceOp: op1 } = priceCommodity(pricingContext(bal), "food", new Set());
    const target = op1.updateOne.update.$set.nationalPrices!["US"];

    const start = target * 2;
    const second = pricingContext(bal, {
      existingPriceMap: new Map([["food", commodityPrice({ nationalPrices: { US: start } })]]),
    });
    const { priceOp: op2 } = priceCommodity(second, "food", new Set());
    const next = op2.updateOne.update.$set.nationalPrices!["US"];
    expect(next).toBeCloseTo(start + NATIONAL_PRICE_ADJUSTMENT_RATE * (target - start), 2);
    expect(second.appliedNationalPrices.get("food")!["US"]).toBe(next);
  });

  it("applies peg precedence: state peg > global peg", () => {
    const ctx = pricingContext(
      { supply: 100, demand: 120 },
      {
        existingPriceMap: new Map([
          ["food", commodityPrice({ hardPeg: 50, stateHardPegs: { s1: 60 } })],
        ]),
      }
    );
    const { priceOp } = priceCommodity(ctx, "food", new Set());
    expect(priceOp.updateOne.update.$set.globalPrice).toBe(50);
    expect(priceOp.updateOne.update.$set.statePrices["s1"]).toBe(60);
  });

  it("applies a global nudge over the drifted price", () => {
    const ctx = pricingContext({ supply: 100, demand: 120 }, { nudgeMap: new Map([["food", 70]]) });
    const { priceOp } = priceCommodity(ctx, "food", new Set());
    expect(priceOp.updateOne.update.$set.globalPrice).toBe(70);
    expect(priceOp.updateOne.update.$set.statePrices["s1"]).toBe(70);
  });
});

describe("buildPriceHistoryDocs", () => {
  it("snapshots applied prices per commodity", () => {
    const { global } = balanceMaps({ supply: 100, demand: 120 });
    const docs = buildPriceHistoryDocs({
      global,
      demandTruncated: new Map(),
      appliedGlobalPrices: new Map([["food", 111]]),
      appliedStatePrices: new Map([["food", { s1: 112 }]]),
      appliedNationalPrices: new Map([["food", { US: 113 }]]),
      scarcityMultByCommodity: new Map([["food", 1]]),
      ledgerBasePrices: BASE,
      commodityNominalPriceIndex: 1,
      turn: 7,
      now: new Date("2026-01-01T00:00:00Z"),
    });
    expect(docs).toHaveLength(COMMODITY_TYPES.length);
    const food = docs.find((d) => d.commodity === "food")!;
    expect(food.globalPrice).toBe(111);
    expect(food.statePrices).toEqual({ s1: 112 });
    expect(food.turn).toBe(7);
  });
});

it("prices the reachable markets of runtime successors", () => {
  const ctx = pricingContext(
    { supply: 20_000_000, demand: 100_000_000 },
    { scarcityDriftEnabled: true }
  );
  ctx.reachableBooks.set(
    "SCO",
    new Map([
      [
        "food",
        {
          supply: 20_000_000,
          demand: 100_000_000,
          domesticDemand: 100_000_000,
          imports: 0,
          exports: 0,
          blockedSupply: 0,
          untradedSupply: 0,
        },
      ],
    ])
  );
  ctx.reachableBooks.set(
    "WAL",
    new Map([
      [
        "food",
        {
          supply: 100_000_000,
          demand: 20_000_000,
          domesticDemand: 20_000_000,
          imports: 0,
          exports: 0,
          blockedSupply: 0,
          untradedSupply: 0,
        },
      ],
    ])
  );
  const { priceOp } = priceCommodity(ctx, "food", new Set());
  const prices = priceOp.updateOne.update.$set;
  expect(prices.reachablePrices?.SCO).toBeGreaterThan(prices.reachablePrices?.WAL ?? Infinity);
  expect(prices.scarcityMultByCountry?.SCO).toBeGreaterThan(
    prices.scarcityMultByCountry?.WAL ?? Infinity
  );
});

describe("export price feedback", () => {
  it("keeps a competitive small exporter selling instead of alternating full offer and zero", () => {
    const countries: CountryId[] = ["IE", "JP", "US"];
    const balances = [
      { supply: 2100, demand: 100 },
      { supply: 10000, demand: 5000 },
      { supply: 0, demand: 3000 },
    ];
    let prices: Record<string, number> = { IE: 260, JP: 275, US: 300 };
    const exports: number[] = [];
    for (let turn = 0; turn < 12; turn++) {
      const byCountry: CountryLedger = new Map(
        countries.map((c, i) => [
          c,
          new Map(
            COMMODITY_TYPES.map((k) => [
              k,
              k === "food" ? { ...balances[i] } : { supply: 0, demand: 0 },
            ])
          ),
        ])
      );
      const byState: StateLedger = new Map(
        [...byCountry].map(([c, b]) => [c, new Map([...b].map(([k, v]) => [k, { ...v }]))])
      );
      const freightSettlement = settleFreightNetwork({
        states: countries.map((c) => ({ stateId: c, countryId: c })),
        byCountry,
        byState,
        nationalPricesFor: () => prices,
        statePricesFor: () => ({ IE: 300, JP: 300, US: 300 }),
        basePriceFor: () => 300,
        freightPrice: 0,
        hops: () => null,
        tariffRatePct: () => 0,
        isBlocked: () => false,
      });
      const pairs = freightSettlement.sourcing.pairAggregates.filter(
        (p) => p.commodity === "food" && p.exporter !== p.importer
      );
      exports.push(
        pairs.filter((p) => p.exporter === "IE").reduce((n, p) => n + p.dispatchedUnits, 0)
      );
      for (const p of pairs) {
        byCountry.get(p.exporter)!.get("food")!.supply -= p.dispatchedUnits;
        byCountry.get(p.importer)!.get("food")!.demand -= p.deliveredUnits;
      }
      const ctx = pricingContext(
        { supply: 12100, demand: 8100 },
        {
          ledgerBasePrices: Object.fromEntries(COMMODITY_TYPES.map((c) => [c, 300])) as Record<
            CommodityType,
            number
          >,
          byCountry,
          byState,
          allStates: countries.map((_id) => ({ _id })),
          stateToCountry: new Map(countries.map((c) => [c, c])),
          freightSettlement,
          existingPriceMap: new Map([
            ["food", commodityPrice({ nationalPrices: prices, globalPrice: 300 })],
          ]),
        }
      );
      priceCommodity(ctx, "food", new Set());
      prices = ctx.appliedNationalPrices.get("food")!;
    }
    expect(exports[0]).toBeCloseTo(2000);
    expect(
      exports.every((units) => units > 1999.9),
      JSON.stringify(exports)
    ).toBe(true);
  });
});

it("paces a country's reachable price like the global price on a funded turn", () => {
  const glut = {
    supply: 100_000_000,
    demand: 1_000_000,
    domesticDemand: 1_000_000,
    imports: 0,
    exports: 0,
    blockedSupply: 0,
    untradedSupply: 0,
  };
  const existing = new Map([
    ["food", commodityPrice({ globalPrice: 300, reachablePrices: { US: 400 } })],
  ]) as unknown as CommodityPricingContext["existingPriceMap"];
  const ctx = pricingContext(
    { supply: 100, demand: 100 },
    { fundedPricing: true, existingPriceMap: existing }
  );
  ctx.reachableBooks.set("US", new Map([["food", glut]]));
  const { priceOp } = priceCommodity(ctx, "food", new Set());
  expect(priceOp.updateOne.update.$set.reachablePrices?.US).toBeCloseTo(400 * (1 - 0.06), 6);
});

describe("same-turn commodity recovery", () => {
  it.each([0, 1])("replays scarcity and price baselines at drift stage %s", (commodityFixStage) => {
    const before = commodityPrice({
      turn: 4,
      scarcityMult: 1.2,
      scarcityImbalanceHistory: [0.1],
      reachablePrices: { US: 110 },
      nationalPrices: { US: 100 },
      statePrices: { s1: 105 },
    });
    const make = (price: CommodityPrice) =>
      pricingContext(
        { supply: 10, demand: 100 },
        {
          turn: 5,
          scarcityDriftEnabled: true,
          commodityFixStage: commodityFixStage as never,
          existingPriceMap: new Map([["food", price]]),
        }
      );
    const first = priceCommodity(make(before), "food", new Set()).priceOp.updateOne.update.$set;
    const retry = priceCommodity(make({ ...before, ...first }), "food", new Set()).priceOp.updateOne
      .update.$set;
    expect(retry.scarcityMult).toBe(first.scarcityMult);
    expect(retry.scarcityImbalanceHistory).toEqual(first.scarcityImbalanceHistory);
    expect(retry.globalPrice).toBe(first.globalPrice);
    expect(retry.statePrices).toEqual(first.statePrices);
    expect(retry.nationalPrices).toEqual(first.nationalPrices);
    expect(retry.pricingOpening).toEqual(first.pricingOpening);
    expect(retry.pricingOpening).not.toHaveProperty("pricingOpening");
  });
  it("retains a consumed global and regional nudge on retry", () => {
    const before = commodityPrice({
      turn: 4,
      nudgePrice: 80,
      nudgeTurn: 5,
      stateNudges: { s1: 75 },
    });
    const firstContext = pricingContext(
      { supply: 10, demand: 100 },
      { turn: 5, existingPriceMap: new Map([["food", before]]), nudgeMap: new Map([["food", 80]]) }
    );
    const first = priceCommodity(firstContext, "food", new Set()).priceOp.updateOne.update.$set;
    const retryContext = pricingContext(
      { supply: 10, demand: 100 },
      { turn: 5, existingPriceMap: new Map([["food", { ...before, ...first }]]) }
    );
    const retry = priceCommodity(retryContext, "food", new Set()).priceOp.updateOne.update.$set;
    expect(retry.globalPrice).toBe(first.globalPrice);
    expect(retry.statePrices).toEqual(first.statePrices);
  });
});

describe("decoupled funded price pace, smoothing and attribution reconciliation", () => {
  it("allows 4% published shock response while capping scarcity memory at 2.5% and keeping calm noise low", () => {
    const pace = { maxMove: 0.04, scarcityMaxMove: 0.025, maxMultiplier: 3, softCeiling: true };
    const existing = new Map([
      [
        "food",
        commodityPrice({
          turn: 9,
          scarcityMult: 1,
          globalPrice: 100,
          nationalPrices: { US: 100 },
          reachablePrices: { US: 100 },
          statePrices: { s1: 100 },
        }),
      ],
    ]) as unknown as CommodityPricingContext["existingPriceMap"];

    // Acute demand surge (2x demand): published global/reachable/national rise up to 4%,
    // while scarcity memory caps at +2.5%.
    const shockCtx = pricingContext(
      { supply: 1000, demand: 2000 },
      {
        turn: 10,
        scarcityDriftEnabled: true,
        fundedPricing: true,
        fundedPricePace: pace,
        existingPriceMap: existing,
      }
    );
    shockCtx.reachableBooks.set(
      "US",
      new Map([
        [
          "food",
          {
            supply: 1000,
            demand: 2000,
            domesticDemand: 2000,
            imports: 0,
            exports: 0,
            blockedSupply: 0,
            untradedSupply: 0,
          },
        ],
      ])
    );
    const shockSet = priceCommodity(shockCtx, "food", new Set()).priceOp.updateOne.update.$set;
    expect(shockSet.scarcityMult).toBeCloseTo(1.025, 6);
    expect(shockSet.globalPrice).toBeCloseTo(104, 2);
    expect(shockSet.reachablePrices?.US).toBeCloseTo(104, 2);

    // Calm ±8% demand blip: smoothing prevents reachablePrices from slamming into ±4%.
    const noiseCtx = pricingContext(
      { supply: 1000, demand: 1080 },
      {
        turn: 10,
        scarcityDriftEnabled: true,
        fundedPricing: true,
        fundedPricePace: pace,
        existingPriceMap: existing,
      }
    );
    noiseCtx.reachableBooks.set(
      "US",
      new Map([
        [
          "food",
          {
            supply: 1000,
            demand: 1080,
            domesticDemand: 1080,
            imports: 0,
            exports: 0,
            blockedSupply: 0,
            untradedSupply: 0,
          },
        ],
      ])
    );
    const noiseSet = priceCommodity(noiseCtx, "food", new Set()).priceOp.updateOne.update.$set;
    expect(noiseSet.reachablePrices?.US).toBeLessThan(101.5);
    expect(noiseSet.nationalPrices?.US).toBeLessThan(102.2);
  });

  it("reconciles priceAttribution to post-clamp globalPrice and keeps cappedGoodTarget & retry exact", () => {
    const pace = { maxMove: 0.04, scarcityMaxMove: 0.025, maxMultiplier: 3, softCeiling: true };
    const before = commodityPrice({
      turn: 19,
      scarcityMult: 2.5,
      globalPrice: 290,
      nationalPrices: { US: 290 },
      reachablePrices: { US: 290 },
      statePrices: { s1: 290 },
    });
    const makeCtx = (doc: CommodityPrice) =>
      pricingContext(
        { supply: 100, demand: 500 },
        {
          turn: 20,
          scarcityDriftEnabled: true,
          fundedPricing: true,
          fundedPricePace: pace,
          existingPriceMap: new Map([["food", doc]]),
        }
      );

    const first = priceCommodity(makeCtx(before), "food", new Set()).priceOp.updateOne.update.$set;
    const attr = first.priceAttribution!;
    expect(attr.appliedPrice).toBe(first.globalPrice);
    const sum =
      attr.realBasePrice +
      attr.nominalInflation +
      attr.scarcityMemory +
      attr.producerInputCostPassThrough +
      attr.marketBalance +
      attr.adjustmentLag +
      attr.explicitOverride;
    expect(sum).toBeCloseTo(first.globalPrice, 6);

    const capped = cappedGoodTarget({
      basePrice: 100,
      globalPrice: first.globalPrice,
      globalSupply: 100,
      globalDemand: 500,
      priceAttribution: attr,
    });
    expect(capped).not.toBeNull();
    expect(capped!.targetPrice).toBeGreaterThan(first.globalPrice);

    // Same-turn retry produces byte-identical output including reconciled attribution.
    const retry = priceCommodity(makeCtx({ ...before, ...first }), "food", new Set()).priceOp
      .updateOne.update.$set;
    expect(retry.globalPrice).toBe(first.globalPrice);
    expect(retry.priceAttribution).toEqual(first.priceAttribution);
    expect(retry.scarcityMult).toBe(first.scarcityMult);
  });

  it("moves funded published prices toward real traded laneClearingPrices and unwinds frozen scarcityMult", () => {
    const before = commodityPrice({
      commodity: "oil",
      basePrice: 80,
      globalPrice: 500,
      scarcityMult: 6.25,
    });
    const ctx = pricingContext(
      { supply: 1000, demand: 1000 },
      {
        fundedPricing: true,
        laneClearingPrices: { "oil|world": 180 },
        fundedPricePace: { maxMove: 0.15, maxMultiplier: 10 },
        existingPriceMap: new Map([["oil", before]]),
      }
    );
    const out = priceCommodity(ctx, "oil", new Set()).priceOp.updateOne.update.$set;
    expect(out.globalPrice).toBeLessThan(500);
    expect(out.scarcityMult).toBeLessThan(6.25);
  });

  it("unwinds sticky caps on country-book domestic services using composite country lane clearing prices", () => {
    const before = commodityPrice({
      commodity: "freight",
      basePrice: 100,
      globalPrice: 942,
      scarcityMult: 4,
    });
    const ctx = pricingContext(
      { supply: 1000, demand: 1000 },
      {
        fundedPricing: true,
        commodityNominalPriceIndex: 2.355,
        laneClearingPrices: { "freight|country:US": 130 },
        fundedPricePace: { maxMove: 0.15, maxMultiplier: 4 },
        existingPriceMap: new Map([["freight", before]]),
      }
    );
    ctx.global.set("freight", { supply: 1870, demand: 1000 });
    ctx.byCountry.get("US")!.set("freight", { supply: 1870, demand: 1000 });
    const out = priceCommodity(ctx, "freight", new Set()).priceOp.updateOne.update.$set;
    expect(out.globalPrice).toBeLessThan(942);
    expect(out.scarcityMult).toBeLessThan(4);
  });

  it("unwinds open world-book importers off the ceiling during a global glut while preserving embargoed scarcity", () => {
    const baseSteel = 800;
    const nominalIndex = 2.4414;
    const ceiling = Math.round(baseSteel * nominalIndex * 4 * 100) / 100;
    const before = commodityPrice({
      commodity: "steel",
      basePrice: baseSteel,
      globalPrice: 2562.85,
      scarcityMult: 1.025,
      nationalPrices: { US: 488.29, DE: ceiling, FR: ceiling, RU: ceiling },
      reachablePrices: { US: 559.33, DE: ceiling, FR: ceiling, RU: ceiling },
      scarcityMultByCountry: { US: 0.28, DE: 4, FR: 4, RU: 4 },
      statePrices: { s_us: 500, s_de: ceiling, s_fr: ceiling, s_ru: ceiling },
    });
    const one = () => ({ supply: 0, demand: 0 });
    const makeMap = (steel: { supply: number; demand: number }) =>
      new Map(COMMODITY_TYPES.map((c) => [c, c === "steel" ? steel : one()]));
    const byCountry: CountryLedger = new Map([
      ["US", makeMap({ supply: 1_456_158_296, demand: 670_000_000 })],
      ["DE", makeMap({ supply: 61_821, demand: 195_187 })],
      ["FR", makeMap({ supply: 5_744, demand: 334_667 })],
      ["RU", makeMap({ supply: 3_270, demand: 23_214 })],
    ]);
    const byState: StateLedger = new Map([
      ["s_us", makeMap({ supply: 1_456_158_296, demand: 670_000_000 })],
      ["s_de", makeMap({ supply: 61_821, demand: 195_187 })],
      ["s_fr", makeMap({ supply: 5_744, demand: 334_667 })],
      ["s_ru", makeMap({ supply: 3_270, demand: 23_214 })],
    ]);
    const global: GlobalLedger = new Map(
      COMMODITY_TYPES.map((c) => [
        c,
        c === "steel" ? { supply: 1_458_095_294, demand: 699_847_772 } : one(),
      ])
    );
    const ctx = pricingContext(
      { supply: 100, demand: 100 },
      {
        ledgerBasePrices: { ...BASE, steel: baseSteel },
        commodityNominalPriceIndex: nominalIndex,
        scarcityDriftEnabled: true,
        fundedPricing: true,
        fundedPricePace: { maxMove: 0.04, scarcityMaxMove: 0.025, maxMultiplier: 4 },
        laneClearingPrices: { "steel|world": 375.33 },
        existingPriceMap: new Map([["steel", before]]),
        global,
        byCountry,
        byState,
        allStates: [{ _id: "s_us" }, { _id: "s_de" }, { _id: "s_fr" }, { _id: "s_ru" }],
        stateToCountry: new Map([
          ["s_us", "US"],
          ["s_de", "DE"],
          ["s_fr", "FR"],
          ["s_ru", "RU"],
        ]),
      }
    );
    ctx.reachableBooks.set(
      "US",
      new Map([
        [
          "steel",
          {
            supply: 1_456_158_296,
            demand: 674_971_150,
            domesticDemand: 670_000_000,
            imports: 0,
            exports: 4_971_150,
            blockedSupply: 0,
            untradedSupply: 0,
          },
        ],
      ])
    );
    ctx.reachableBooks.set(
      "DE",
      new Map([
        [
          "steel",
          {
            supply: 61_821,
            demand: 95_618,
            domesticDemand: 195_187,
            imports: 99_569,
            exports: 0,
            blockedSupply: 0,
            untradedSupply: 0,
          },
        ],
      ])
    );
    ctx.reachableBooks.set(
      "FR",
      new Map([
        [
          "steel",
          {
            supply: 5_744,
            demand: 16_587,
            domesticDemand: 334_667,
            imports: 318_081,
            exports: 0,
            blockedSupply: 0,
            untradedSupply: 0,
          },
        ],
      ])
    );
    // RU is fully embargoed from world steel supply and imports zero.
    ctx.reachableBooks.set(
      "RU",
      new Map([
        [
          "steel",
          {
            supply: 3_270,
            demand: 23_214,
            domesticDemand: 23_214,
            imports: 0,
            exports: 0,
            blockedSupply: 1_458_095_294,
            untradedSupply: 0,
          },
        ],
      ])
    );

    const out = priceCommodity(ctx, "steel", new Set()).priceOp.updateOne.update.$set;
    expect(out.nationalPrices?.DE).toBeLessThan(ceiling);
    expect(out.nationalPrices?.FR).toBeLessThan(ceiling);
    expect(out.reachablePrices?.DE).toBeLessThan(ceiling);
    expect(out.reachablePrices?.FR).toBeLessThan(ceiling);
    expect(out.scarcityMultByCountry?.DE).toBeLessThan(4);
    expect(out.scarcityMultByCountry?.FR).toBeLessThan(4);
    // Fully embargoed country stays on isolated scarcity ceiling price,
    // stepping smoothly down by maxMove (2.5%) toward its finite S/D target.
    expect(out.nationalPrices?.RU).toBeCloseTo(ceiling, 2);
    expect(out.scarcityMultByCountry?.RU).toBeCloseTo(3.9, 5);
  });

  it("does not let stale low clearing asks pull global or national prices down during an active shortage", () => {
    const basePharma = 1200;
    const nominalIndex = 2.4414;
    const before = commodityPrice({
      commodity: "pharmaceuticals",
      basePrice: basePharma,
      globalPrice: 1001.48,
      scarcityMult: 0.342,
      nationalPrices: { US: 732.44, CA: 7106.76 },
      reachablePrices: { US: 822.5, CA: 3353.68 },
      scarcityMultByCountry: { US: 0.297, CA: 0.417 },
      statePrices: { s_us: 800, s_ca: 4000 },
    });
    const one = () => ({ supply: 0, demand: 0 });
    const makeMap = (pharma: { supply: number; demand: number }) =>
      new Map(COMMODITY_TYPES.map((c) => [c, c === "pharmaceuticals" ? pharma : one()]));
    const byCountry: CountryLedger = new Map([
      ["US", makeMap({ supply: 301_641_150, demand: 394_887_592 })],
      ["CA", makeMap({ supply: 171, demand: 1_339_810 })],
    ]);
    const byState: StateLedger = new Map([
      ["s_us", makeMap({ supply: 301_641_150, demand: 394_887_592 })],
      ["s_ca", makeMap({ supply: 171, demand: 1_339_810 })],
    ]);
    const global: GlobalLedger = new Map(
      COMMODITY_TYPES.map((c) => [
        c,
        c === "pharmaceuticals" ? { supply: 302_324_947, demand: 402_778_595 } : one(),
      ])
    );
    const ctx = pricingContext(
      { supply: 100, demand: 100 },
      {
        ledgerBasePrices: { ...BASE, pharmaceuticals: basePharma },
        commodityNominalPriceIndex: nominalIndex,
        scarcityDriftEnabled: true,
        fundedPricing: true,
        fundedPricePace: { maxMove: 0.04, scarcityMaxMove: 0.025, maxMultiplier: 4 },
        laneClearingPrices: { "pharmaceuticals|world": 524.31 },
        existingPriceMap: new Map([["pharmaceuticals", before]]),
        global,
        byCountry,
        byState,
        allStates: [{ _id: "s_us" }, { _id: "s_ca" }],
        stateToCountry: new Map([
          ["s_us", "US"],
          ["s_ca", "CA"],
        ]),
      }
    );
    ctx.reachableBooks.set(
      "US",
      new Map([
        [
          "pharmaceuticals",
          {
            supply: 301_641_150,
            demand: 399_150_374,
            domesticDemand: 394_887_592,
            imports: 622_044,
            exports: 4_884_826,
            blockedSupply: 0,
            untradedSupply: 0,
          },
        ],
      ])
    );
    ctx.reachableBooks.set(
      "CA",
      new Map([
        [
          "pharmaceuticals",
          {
            supply: 171,
            demand: 239_810,
            domesticDemand: 1_339_810,
            imports: 1_100_000,
            exports: 0,
            blockedSupply: 0,
            untradedSupply: 0,
          },
        ],
      ])
    );

    const out = priceCommodity(ctx, "pharmaceuticals", new Set()).priceOp.updateOne.update.$set;
    expect(out.globalPrice).toBeGreaterThan(1001.48);
    expect(out.scarcityMult).toBeGreaterThan(0.342);
    expect(out.nationalPrices?.US).toBeGreaterThan(732.44);
    expect(out.nationalPrices?.CA).toBeLessThan(7106.76);
  });

  it("ignores stale low country clearing asks during an active domestic shortage", () => {
    const before = commodityPrice({
      commodity: "real_estate_services",
      turn: 894,
      globalPrice: 21_804.29,
      scarcityMult: 3.865,
      nationalPrices: { US: 2_671.9 },
      scarcityMultByCountry: { US: 0.47 },
      reachablePrices: { US: 2_671.9 },
      statePrices: { s_us: 2_671.9 },
    });
    const global: GlobalLedger = new Map([
      ["real_estate_services", { supply: 154_362_130, demand: 172_568_685 }],
    ]);
    const byCountry: CountryLedger = new Map([
      ["US", new Map([["real_estate_services", { supply: 150_548_745, demand: 167_508_081 }]])],
    ]);
    const byState: StateLedger = new Map([
      ["s_us", new Map([["real_estate_services", { supply: 150_548_745, demand: 167_508_081 }]])],
    ]);
    const ctx = pricingContext(
      { supply: 154_362_130, demand: 172_568_685 },
      {
        turn: 895,
        ledgerBasePrices: {
          ...Object.fromEntries(COMMODITY_TYPES.map((c) => [c, 100])),
          real_estate_services: 2_200,
        } as Record<CommodityType, number>,
        commodityNominalPriceIndex: 2.54,
        scarcityDriftEnabled: true,
        fundedPricing: true,
        fundedPricePace: { maxMove: 0.04, scarcityMaxMove: 0.025, maxMultiplier: 4 },
        laneClearingPrices: { "real_estate_services|country:US": 2_671.9 },
        existingPriceMap: new Map([["real_estate_services", before]]),
        global,
        byCountry,
        byState,
        allStates: [{ _id: "s_us" }],
        stateToCountry: new Map([["s_us", "US"]]),
      }
    );
    ctx.reachableBooks.set(
      "US",
      new Map([
        [
          "real_estate_services",
          {
            supply: 150_548_745,
            demand: 167_508_081,
            domesticDemand: 167_508_081,
            imports: 0,
            exports: 0,
            blockedSupply: 0,
            untradedSupply: 0,
          },
        ],
      ])
    );

    const out = priceCommodity(ctx, "real_estate_services", new Set()).priceOp.updateOne.update
      .$set;
    expect(out.nationalPrices?.US).toBeGreaterThan(2_671.9);
    expect(out.scarcityMultByCountry?.US).toBeGreaterThan(0.47);
  });
});

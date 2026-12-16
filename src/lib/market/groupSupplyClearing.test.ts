import { resolveSupplyPolicies } from "./internalSupply/rules";
import { describe, it, expect } from "vitest";
import { computeClearingFactors } from "./clearing";
import { COMMODITY_BASE_PRICES, eraScaledBasePrices } from "@/lib/constants/commodities";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { stateHops } from "@/lib/logistics/stateDistance";
import { SEA_FREIGHT_HOP_EQUIV } from "@/lib/logistics/sourcingConstants";
import { coordinationFixture } from "@/lib/corporations/groups/rules/testFixtures";
import {
  estimateGroupSupply,
  type GroupForecastBasis,
} from "@/lib/corporations/groups/rules/forecast";
function clearingFixture(scale = 1) {
  const f = coordinationFixture();
  f.buyers = [{ ...f.buyers[0], requiredUnits: 30 }];
  const context: NonNullable<Parameters<typeof computeClearingFactors>[0]["groupSupply"]> = {
    turn: 10,
    members: f.members,
    buyersByCommodity: new Map([["steel", f.buyers]]),
    locationBySector: new Map([["ss", { countryId: "US", stateId: "CA" }]]),
    physicalBySectorCommodity: new Map([["ss", new Map([["steel", 100]])]]),
    receipts: [],
    availabilityBySector: new Map(),
    inputAllocationsBySector: new Map(),
    localInputAvailabilityByState: new Map([["CA", new Map([["steel", 1]])]]),
    localBalancesByState: new Map([["CA", new Map([["steel", { demand: 50 }]])]]),
  };
  const args: Parameters<typeof computeClearingFactors>[0] = {
    sectors: [
      {
        sectorId: "ss",
        revenue: COMMODITY_BASE_PRICES.steel * 100,
        supplyRates: { steel: 1 },
        producedUnits: 100,
        posture: 0.2,
      },
      {
        sectorId: "public",
        revenue: COMMODITY_BASE_PRICES.steel * 100,
        supplyRates: { steel: 1 },
        producedUnits: 100,
        posture: 0,
      },
    ],
    balances: new Map([["steel", { supply: 200, demand: 50 }]]),
    priceRatioByCommodity: new Map([["steel", 1]]),
    basePrices: eraScaledBasePrices(scale),
    plantsEnabled: true,
    sectorCorpId: new Map([
      ["ss", "s"],
      ["public", "outside"],
    ]),
    groupSupply: context,
  };
  return { args, context };
}
describe("group supply in the actual clearing pass", () => {
  it("reserves finite NPP output at exactly the benchmark and leaves the residual public", () => {
    const { args, context } = clearingFixture();
    const results = computeClearingFactors(args);
    expect(context.receipts).toHaveLength(1);
    expect(context.receipts[0].units).toBeCloseTo(30);
    expect(results.get("ss")!.factor).toBeCloseTo(0.3);
    expect(results.get("public")!.soldFraction).toBeCloseTo(0.2);
    expect(context.receipts[0].amountAnchor).toBeCloseTo((30 * COMMODITY_BASE_PRICES.steel) / 24);
  });
  it("honors existing agreements before group allocation and does not duplicate settlement units", () => {
    const { args, context } = clearingFixture();
    args.contractedByCorpCommodity = new Map([["s", new Map([["steel", 20]])]]);
    args.contractSettlementOut = new Map();
    const result = computeClearingFactors(args);
    expect(context.receipts[0].units).toBeCloseTo(30);
    expect(args.contractSettlementOut.get("s")!.get("steel")).toBeCloseTo(20);
    expect(result.get("ss")!.factor).toBeCloseTo(0.54);
    expect(result.get("public")!.soldFraction).toBeCloseTo(0);
  });
  it("uses the correct era units for the single input-cost rail", () => {
    const { args, context } = clearingFixture(100);
    computeClearingFactors(args);
    expect(context.inputAllocationsBySector!.get("bb")!.get("steel")!.units).toBeCloseTo(
      30 / 100 / 24
    );
    expect(context.inputAllocationsBySector!.get("bb")!.get("steel")!.marketFactor).toBe(1);
  });
  it("keeps independent policy and a missing coordination context byte-equivalent", () => {
    const { args, context } = clearingFixture();
    context.activeRoots = new Set();
    const independent = computeClearingFactors(args);
    args.groupSupply = undefined;
    expect(computeClearingFactors(args)).toEqual(independent);
    expect(context.receipts).toEqual([]);
  });
  it("captures only bounded group rows for private forecasts", () => {
    const { args, context } = clearingFixture();
    const basis: GroupForecastBasis = {
      turn: 10,
      rootId: "r",
      memberIds: ["s", "b"],
      cashByMember: {},
      books: [],
      complete: true,
    };
    context.forecastByRoot = new Map([["r", basis]]);
    computeClearingFactors(args);
    expect(basis.books).toHaveLength(1);
    expect(basis.books[0].sellers.map((s) => s.memberId)).toEqual(["s"]);
    expect(basis.books[0].buyers.map((b) => b.memberId)).toEqual(["b"]);
    basis.books = Array.from({ length: 128 }, () => basis.books[0]);
    computeClearingFactors({
      ...args,
      groupSupply: { ...context, receipts: [], availabilityBySector: new Map() },
    });
    expect(basis.complete).toBe(false);
    expect(basis.books).toHaveLength(128);
  });
});

it("never combines Group allocations with the older internal priority reservations or discounts", () => {
  const { args, context } = clearingFixture();
  args.internalSupply = {
    policies: resolveSupplyPolicies([
      {
        id: "s",
        totalShares: 1,
        holders: [{ shares: 1 }],
        policy: { priority: "own", discount: 0.2 },
      },
    ]),
    buyers: [{ sectorId: "ownBuyer", corporationId: "s", demand: new Map([["steel", 100]]) }],
    availabilityOut: new Map(),
    discountCostOut: new Map(),
    tradesOut: [],
  };
  const expected = computeClearingFactors({ ...args, internalSupply: undefined });
  context.receipts.length = 0;
  context.availabilityBySector.clear();
  context.inputAllocationsBySector?.clear();
  expect(computeClearingFactors(args)).toEqual(expected);
  expect(context.receipts).toHaveLength(1);
  expect(args.internalSupply.tradesOut).toEqual([]);
  expect(args.internalSupply.discountCostOut.size).toBe(0);
});

describe("cross-state and cross-border group supply in computeClearingFactors", () => {
  it("pairs a seller with cross-state buyers via groupSupplyLaneQuote when freight is configured, and falls back to local-only without freight", () => {
    const { args, context } = clearingFixture();
    context.members = context.members.map((m) =>
      m.id === "b" ? { ...m, cashAvailableAnchor: 10_000 } : m
    );
    context.buyersByCommodity = new Map([
      ["steel", [{ ...context.buyersByCommodity.get("steel")![0], stateId: "NY" }]],
    ]);
    context.localInputAvailabilityByState = new Map([["NY", new Map([["steel", 1]])]]);
    context.localBalancesByState = new Map([["NY", new Map([["steel", { demand: 50 }]])]]);

    // No freight config -> preserves local-only fallback (0 group units moved).
    const noFreight = computeClearingFactors(args);
    expect(context.receipts).toEqual([]);
    expect(noFreight.get("ss")!.soldFraction).toBeCloseTo(0);

    // Enable freight -> CA seller supplies NY buyer across interstate hops.
    const perHop = 0.5;
    const expectedHops = stateHops("US", "CA", "NY")!;
    expect(expectedHops).toBeGreaterThan(0);
    context.freightUnitChargePerHopByCommodity = new Map([["steel", perHop]]);
    context.availabilityBySector.clear();
    context.inputAllocationsBySector?.clear();

    const withFreight = computeClearingFactors(args);
    expect(context.receipts).toHaveLength(1);
    const [receipt] = context.receipts;
    expect(receipt.units).toBeCloseTo(30);
    expect(receipt.freightHops).toBe(expectedHops);
    expect(receipt.freightPerUnitAnchor).toBeCloseTo(perHop * expectedHops);
    expect(receipt.freightAnchor).toBeCloseTo(30 * perHop * expectedHops);
    expect(context.inputAllocationsBySector!.get("bb")!.get("steel")!.units).toBeCloseTo(
      30 / TURNS_PER_DAY
    );
    expect(context.inputAllocationsBySector!.get("bb")!.get("steel")!.freightAnchor).toBeCloseTo(
      30 * perHop * expectedHops
    );
    expect(withFreight.get("ss")!.factor).toBeCloseTo(0.3);
  });

  it("pairs cross-border sellers with buyers in non-producing countries across partitioned country books and guards against double-allocation", () => {
    const f = coordinationFixture();
    const s2 = {
      ...f.members[0],
      id: "s_us",
      cashAvailableAnchor: 1000,
    };
    const buyerMember = {
      ...f.members[1],
      cashAvailableAnchor: 100_000,
    };
    const members = [f.members[0], s2, buyerMember];
    const basis: GroupForecastBasis = {
      turn: 10,
      rootId: "r",
      memberIds: ["s", "s_us", "b"],
      cashByMember: { s: 1000, s_us: 1000, b: 100_000 },
      books: [],
      complete: true,
    };
    const perHop = 0.25;
    const context: NonNullable<Parameters<typeof computeClearingFactors>[0]["groupSupply"]> = {
      turn: 10,
      members,
      forecastByRoot: new Map([["r", basis]]),
      buyersByCommodity: new Map([
        [
          "steel",
          [
            {
              sectorId: "bb_vie",
              memberId: "b",
              countryId: "AT",
              stateId: "AT_VIE",
              requiredUnits: 70,
              contractedUnits: 0,
            },
            {
              sectorId: "bb_mad",
              memberId: "b",
              countryId: "ES",
              stateId: "ES_MAD",
              requiredUnits: 70,
              contractedUnits: 0,
            },
          ],
        ],
      ]),
      locationBySector: new Map([
        ["ss_ab", { countryId: "CA", stateId: "CA_AB" }],
        ["ss_us", { countryId: "US", stateId: "CA" }],
      ]),
      freightUnitChargePerHopByCommodity: new Map([["steel", perHop]]),
      tradeOpen: (_commodity, from, to) =>
        (from === "CA" || from === "US") && (to === "AT" || to === "ES"),
      physicalBySectorCommodity: new Map([
        ["ss_ab", new Map([["steel", 100]])],
        ["ss_us", new Map([["steel", 20]])],
      ]),
      receipts: [],
      availabilityBySector: new Map(),
      inputAllocationsBySector: new Map(),
      localInputAvailabilityByState: new Map([
        ["AT_VIE", new Map([["steel", 1]])],
        ["ES_MAD", new Map([["steel", 1]])],
      ]),
      localBalancesByState: new Map([
        ["AT_VIE", new Map([["steel", { demand: 100 }]])],
        ["ES_MAD", new Map([["steel", { demand: 100 }]])],
      ]),
    };

    const args: Parameters<typeof computeClearingFactors>[0] = {
      sectors: [
        {
          sectorId: "ss_ab",
          revenue: COMMODITY_BASE_PRICES.steel * 100,
          supplyRates: { steel: 1 },
          producedUnits: 100,
          posture: 0.2,
        },
        {
          sectorId: "ss_us",
          revenue: COMMODITY_BASE_PRICES.steel * 20,
          supplyRates: { steel: 1 },
          producedUnits: 20,
          posture: 0.2,
        },
      ],
      balances: new Map([["steel", { supply: 120, demand: 140 }]]),
      groupBySector: new Map([
        ["ss_ab", "CA"],
        ["ss_us", "US"],
        ["bb_vie", "AT"],
        ["bb_mad", "ES"],
      ]),
      balancesByGroup: new Map([
        // Note AT and ES have NO sellers in partitioned, while CA and US have separate country books.
        ["CA", new Map([["steel", { supply: 100, demand: 100 }]])],
        ["US", new Map([["steel", { supply: 20, demand: 20 }]])],
        ["AT", new Map([["steel", { supply: 0, demand: 70 }]])],
        ["ES", new Map([["steel", { supply: 0, demand: 70 }]])],
      ]),
      priceRatioByCommodity: new Map([["steel", 1]]),
      basePrices: eraScaledBasePrices(1),
      plantsEnabled: true,
      sectorCorpId: new Map([
        ["ss_ab", "s"],
        ["ss_us", "s_us"],
      ]),
      groupSupply: context,
    };

    const results = computeClearingFactors(args);
    // Total available group supply = 100 (ss_ab) + 20 (ss_us) = 120, while buyer demand = 70 + 70 = 140.
    // Every receipt must use SEA_FREIGHT_HOP_EQUIV and neither seller nor buyer may exceed capacity.
    const totalMoved = context.receipts.reduce((sum, r) => sum + r.units, 0);
    expect(totalMoved).toBeCloseTo(120);
    expect(context.receipts.every((r) => r.freightHops === SEA_FREIGHT_HOP_EQUIV)).toBe(true);
    const reservedBySeller = new Map<string, number>();
    const receivedByBuyer = new Map<string, number>();
    for (const r of context.receipts) {
      reservedBySeller.set(
        r.supplierSectorId,
        (reservedBySeller.get(r.supplierSectorId) ?? 0) + r.units
      );
      receivedByBuyer.set(r.buyerSectorId, (receivedByBuyer.get(r.buyerSectorId) ?? 0) + r.units);
    }
    expect(reservedBySeller.get("ss_ab")).toBeCloseTo(100);
    expect(reservedBySeller.get("ss_us")).toBeCloseTo(20);
    expect(receivedByBuyer.get("bb_vie")!).toBeLessThanOrEqual(70 + 1e-6);
    expect(receivedByBuyer.get("bb_mad")!).toBeLessThanOrEqual(70 + 1e-6);
    expect(results.get("ss_ab")!.soldFraction).toBeCloseTo(1);
    expect(results.get("ss_us")!.soldFraction).toBeCloseTo(1);

    // Forecast basis must be plain JSON (serializable) and yield matching internalTradingValue.
    expect(() => JSON.stringify(basis)).not.toThrow();
    const forecast = estimateGroupSupply(basis, members, 11)!;
    expect(forecast.total.internalTradingValue).toBeCloseTo(
      (120 * COMMODITY_BASE_PRICES.steel) / TURNS_PER_DAY
    );

    // Closed trade route for ES blocks ES deliveries while AT still clears its proportional slice (60).
    context.receipts.length = 0;
    context.availabilityBySector.clear();
    context.inputAllocationsBySector?.clear();
    context.forecastByRoot = undefined;
    context.tradeOpen = (_commodity, from, to) => (from === "CA" || from === "US") && to === "AT";
    computeClearingFactors(args);
    expect(context.receipts.every((r) => r.buyerSectorId === "bb_vie")).toBe(true);
    expect(context.receipts.reduce((sum, r) => sum + r.units, 0)).toBeCloseTo(60);
  });
});

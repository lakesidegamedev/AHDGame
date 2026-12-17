import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { types } from "node:util";
import { feasibleProduction } from "./productionFeasibilityRules";
import { settleProducerMarket } from "./rules";
import { settleProducerMarketOnHost } from "./settleProducerMarketHost";
import { forEachProducerTradeFlowIndexed, rustBinaryFillViews } from "./producerQuotes";
import { rustBinaryReceiptOrderIndices } from "./wideEconomyRules";
import { prepareRustSettleProducerMarket } from "./rustPreparedMarket";
import {
  planFundedGroupSupplyRebates,
  type FundedGroupMember,
  type FundedGroupReservationMeta,
} from "@/lib/corporations/groups/rules/fundedGroupSupply";
import {
  diffProducerMarketResults,
  marketOrderAccountIndex,
  marketQuantityGroup,
  packRustMarket,
  runRustFeasibleProduction,
  runRustFeasibleProductionSparse,
  runRustSettleProducerMarket,
  rustProducerMarketMode,
  type RustMarketInput,
} from "./rustBridge";

describe("rustBridge (AHD_RUST_PRODUCER_MARKET)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects repeated and empty identities before continuing a market pack", () => {
    const account = { id: "buyer", cash: 20 };
    const offer = {
      id: "food",
      accountId: "buyer",
      commodity: "food",
      book: "world",
      units: 1,
      unitPrice: 1,
    };
    const order = {
      id: "bid",
      accountId: "buyer",
      commodity: "food",
      book: "world",
      units: 1,
      maximumUnitPrice: 1,
    };
    const input = { turn: 1, accounts: [account], offers: [offer], orders: [order] };
    for (const id of ["", account.id])
      expect(() =>
        packRustMarket({ ...input, accounts: [account, { ...account, id }] }, true)
      ).toThrow("Duplicate or empty account id");
    for (const id of ["", offer.id])
      expect(() => packRustMarket({ ...input, offers: [offer, { ...offer, id }] }, true)).toThrow(
        "Duplicate or empty offer id"
      );
    for (const id of ["", order.id])
      expect(() =>
        packRustMarket(
          { ...input, orders: [order, { ...order, id: "other" }, { ...order, id }] },
          true
        )
      ).toThrow("Duplicate or empty order id");
  });

  it("checks every quantity group against its first order across intervening lanes", () => {
    const order = {
      id: "first",
      accountId: "buyer",
      commodity: "food",
      book: "world",
      countryId: "US",
      units: 2,
      maximumUnitPrice: 1,
      quantityGroup: { id: "a", maximumUnits: 3 },
    };
    const middle = {
      ...order,
      id: "middle",
      book: "state:TX",
      quantityGroup: { id: "b", maximumUnits: 5 },
    };
    const pack = (change: Partial<typeof order>, owned: boolean) =>
      packRustMarket(
        {
          turn: 1,
          accounts: [
            { id: "buyer", cash: 20 },
            { id: "other", cash: 10 },
          ],
          offers: [],
          orders: [order, middle, { ...order, id: "last", ...change }],
        },
        owned
      );
    for (const owned of [false, true]) {
      const packed = pack({}, owned);
      expect([0, 1, 2].map((i) => marketQuantityGroup(packed, i))).toEqual([0, 1, 0]);
      for (const change of [
        { accountId: "other" },
        { countryId: "DE" },
        { commodity: "steel" },
        { book: "state:TX" },
        { quantityGroup: { id: "a", maximumUnits: 5 } },
      ])
        expect(() => pack(change, owned)).toThrow("Inconsistent purchase group");
    }
  });

  it("keeps owned rows intact across shared packs with large eligibility tails", () => {
    const input: RustMarketInput = {
      turn: 1,
      accounts: [
        { id: "seller", cash: 0 },
        { id: "buyer", cash: 20 },
      ],
      offers: ["b", "a"].map((id) => ({
        id,
        accountId: "seller",
        commodity: "food",
        book: "world",
        units: 10,
        unitPrice: 1,
      })),
      orders: ["z", "x"].map((id) => ({
        id,
        accountId: "buyer",
        commodity: "food",
        book: "world",
        units: 3,
        maximumUnitPrice: 1,
      })),
    };
    // Use the same empty spillover list for prepared and stateless calls.
    const noHouseholds = new Set<string>();
    const first = packRustMarket(input, true, noHouseholds);
    const expectedRows = first.u32s.slice();
    const expectedAmounts = first.f64s.slice();
    const wide = {
      ...input,
      orders: input.orders.map((order) => ({
        ...order,
        eligibleOfferIds: Array<string>(100).fill("a"),
      })),
    };
    const grown = packRustMarket(wide, true, noHouseholds);
    for (const [market, expected] of [
      [wide, grown],
      [input, first],
      [wide, grown],
    ] as const) {
      const current = packRustMarket(market, false);
      expect(current.u32s).toEqual(expected.u32s);
      expect(current.f64s).toEqual(expected.f64s);
      expect(marketOrderAccountIndex(current, 0)).toBe(1);
      expect(marketOrderAccountIndex(current, 1)).toBe(1);
    }
    expect(first.u32s).toEqual(expectedRows);
    expect(first.f64s).toEqual(expectedAmounts);
  });

  it("keeps exact supplier slots through interleaved books, skips and repeated IDs", () => {
    const eligibleOfferIds = ["a", "b", "b", "missing", "c", "e", "a", "island", "d", "c"];
    const market = {
      turn: 1,
      accounts: [
        { id: "seller", cash: 0 },
        { id: "buyer", cash: 100 },
      ],
      offers: ["a", "island", "b", "c", "d", "e"].map((id) => ({
        id,
        accountId: "seller",
        commodity: "food",
        book: id === "island" ? "state:2" : "world",
        units: 10,
        unitPrice: 1,
      })),
      orders: [
        {
          id: "buy",
          accountId: "buyer",
          commodity: "food",
          book: "world",
          units: 1,
          maximumUnitPrice: 1,
          eligibleOfferIds,
        },
      ],
    };
    for (const owned of [false, true]) {
      const packed = packRustMarket(market, owned);
      const routes = packed.resolvedEligibility!;
      expect(routes.lists[routes.indices.get(eligibleOfferIds)!]).toEqual(
        Uint32Array.of(0, 2, 2, 3, 5, 0, 1, 4, 3)
      );
    }
  });

  it("reuses eligibility indices only while the receipt keeps the packed offer order", () => {
    const eligibleOfferIds = ["b", "b", "missing"];
    const market = runRustSettleProducerMarket({
      turn: 1,
      accounts: [
        { id: "seller", cash: 0 },
        { id: "buyer", cash: 100 },
      ],
      offers: ["a", "b"].map((id) => ({
        id,
        accountId: "seller",
        commodity: "food",
        book: "world",
        units: 10,
        unitPrice: 1,
      })),
      orders: [
        {
          id: "order",
          accountId: "buyer",
          commodity: "food",
          book: "world",
          units: 2,
          maximumUnitPrice: 1,
          eligibleOfferIds,
        },
      ],
    })!;
    const receipt = market.tradeReceipt;
    const routes = rustBinaryFillViews.get(receipt.fills)!.eligibility!;
    expect(routes.lists[routes.indices.get(eligibleOfferIds)!]).toEqual(Uint32Array.of(1, 1));
    for (const offers of [receipt.offers, [...receipt.offers].reverse()]) {
      const deliveries: [string, number][] = [];
      forEachProducerTradeFlowIndexed({ ...receipt, offers }, (_sale, offer, _order, units) => {
        deliveries.push([offers[offer].id, units]);
      });
      expect(deliveries).toEqual([["b", 2]]);
    }
  });

  it("materializes large binary fill arrays only when indexed", () => {
    const make = (count: number) =>
      runRustSettleProducerMarket({
        turn: 1,
        accounts: [
          { id: "seller", cash: 0 },
          { id: "buyer", cash: count },
        ],
        offers: [
          {
            id: "offer",
            accountId: "seller",
            commodity: "food",
            book: "world",
            units: count,
            unitPrice: 1,
          },
        ],
        orders: Array.from({ length: count }, (_, index) => ({
          id: `order:${index}`,
          accountId: "buyer",
          commodity: "food",
          book: "world",
          units: 1,
          maximumUnitPrice: 1,
        })),
      })!.tradeReceipt.fills;
    const small = make(128);
    const large = make(129);
    expect(types.isProxy(small)).toBe(false);
    expect(types.isProxy(large)).toBe(true);
    expect(Object.keys(large)).toEqual([]);
    let trades = 0;
    forEachProducerTradeFlowIndexed(
      {
        turn: 1,
        offers: [
          {
            id: "offer",
            accountId: "seller",
            commodity: "food",
            book: "world",
            units: 129,
            unitPrice: 1,
          },
        ],
        orders: Array.from({ length: 129 }, (_, index) => ({
          id: `order:${index}`,
          accountId: "buyer",
          commodity: "food",
          book: "world",
          units: 1,
          maximumUnitPrice: 1,
        })),
        fills: large,
        tradeCount: 129,
      },
      () => {
        trades++;
      }
    );
    expect(trades).toBe(129);
    expect(Object.keys(large)).toEqual([]);
    expect(large[0]).toEqual(small[0]);
    expect(Object.keys(large)).toEqual(["0"]);
    expect(large.map((fill) => fill.orderId)).toHaveLength(129);
    expect([...large]).toHaveLength(129);
  });
  it("defaults to on and parses off/shadow/on", () => {
    const prev = process.env.AHD_RUST_PRODUCER_MARKET;
    try {
      delete process.env.AHD_RUST_PRODUCER_MARKET;
      expect(rustProducerMarketMode()).toBe("on");
      process.env.AHD_RUST_PRODUCER_MARKET = "off";
      expect(rustProducerMarketMode()).toBe("off");
      process.env.AHD_RUST_PRODUCER_MARKET = "shadow";
      expect(rustProducerMarketMode()).toBe("shadow");
      process.env.AHD_RUST_PRODUCER_MARKET = "on";
      expect(rustProducerMarketMode()).toBe("on");
    } finally {
      if (prev === undefined) delete process.env.AHD_RUST_PRODUCER_MARKET;
      else process.env.AHD_RUST_PRODUCER_MARKET = prev;
    }
  });

  it("matches feasibleProduction in Rust/WASM", () => {
    const input = {
      activities: [
        { id: "p1", value: 10 },
        { id: "p2", value: 15 },
        { id: "p3", value: 8 },
      ],
      constraints: [
        { available: 12, coefficients: [6, 8, 4] },
        { available: 10, coefficients: [3, 6, 5] },
      ],
    };
    const ts = feasibleProduction(input);
    const rust = runRustFeasibleProduction(input);
    expect(rust).not.toBeNull();
    expect(
      runRustFeasibleProductionSparse({
        colPtr: Uint32Array.of(0, 2, 4, 6),
        rowIdx: Uint32Array.of(0, 1, 0, 1, 0, 1),
        vals: Float64Array.of(6, 3, 8, 6, 4, 5),
        available: Float64Array.of(12, 10),
        values: Float64Array.of(10, 15, 8),
      })
    ).toEqual(rust);
    expect(rust!.values.length).toBe(ts.length);
    for (let i = 0; i < ts.length; i++) {
      expect(rust!.values[i]).toBeCloseTo(ts[i], 9);
    }
  });

  it("matches the JSON solver above the former dense bridge limit", () => {
    const n = 500;
    const m = 401;
    const input = {
      activities: Array.from({ length: n }, (_, j) => ({ id: `site:${j}`, value: 0 })),
      constraints: Array.from({ length: m }, (_, i) => ({
        available: 1,
        coefficients: Array.from({ length: n }, (_, j) => (j === i ? 1 : 0)),
      })),
    };
    const binary = runRustFeasibleProductionSparse({
      colPtr: Uint32Array.from({ length: n + 1 }, (_, j) => Math.min(j, m)),
      rowIdx: Uint32Array.from({ length: m }, (_, i) => i),
      vals: new Float64Array(m).fill(1),
      available: new Float64Array(m).fill(1),
      values: new Float64Array(n),
    });
    expect(binary).toEqual(runRustFeasibleProduction(input));
    expect(feasibleProduction(input)).toEqual(binary?.values);
  });

  it("matches settleProducerMarket in Rust/WASM on pooled and fair-share clearing", () => {
    const input = {
      turn: 10,
      accounts: [
        { id: "s1", cash: 0 },
        { id: "s2", cash: 0 },
        { id: "b1", cash: 100 },
        { id: "b2", cash: 100 },
      ],
      offers: [
        {
          id: "o1",
          accountId: "s1",
          commodity: "steel",
          book: "global",
          units: 6,
          unitPrice: 10,
          countryId: "US",
        },
        {
          id: "o2",
          accountId: "s2",
          commodity: "steel",
          book: "global",
          units: 4,
          unitPrice: 10,
          countryId: "DE",
        },
      ],
      orders: [
        {
          id: "r1",
          accountId: "b1",
          commodity: "steel",
          book: "global",
          units: 8,
          maximumUnitPrice: 15,
          fairShare: true,
          countryId: "FR",
        },
        {
          id: "r2",
          accountId: "b2",
          commodity: "steel",
          book: "global",
          units: 8,
          maximumUnitPrice: 15,
          fairShare: true,
          countryId: "UK",
        },
      ],
      trackCountryBooks: true,
    };
    const ts = settleProducerMarket(input);
    const rust = runRustSettleProducerMarket(input);
    expect(rust).not.toBeNull();
    expect(diffProducerMarketResults(ts, rust!)).toEqual([]);

    const checkBudget = vi.fn();
    const hostInput = { ...input, checkBudget };
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
    expect(settleProducerMarketOnHost(hostInput)).toStrictEqual(ts);
    const tsChecks = checkBudget.mock.calls.length;

    checkBudget.mockClear();
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    expect(settleProducerMarketOnHost(hostInput)).toStrictEqual(rust);
    expect(checkBudget).toHaveBeenCalledTimes(1);

    checkBudget.mockClear();
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "shadow");
    expect(settleProducerMarketOnHost(hostInput)).toStrictEqual(ts);
    expect(checkBudget).toHaveBeenCalledTimes(tsChecks + 1);
  });

  it("uses the grid ledger on the host when electricity routing is enforced", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const input: RustMarketInput = {
      turn: 1,
      accounts: [
        { id: "seller", cash: 0 },
        { id: "buyer", cash: 10 },
      ],
      offers: [
        {
          id: "offer",
          accountId: "seller",
          commodity: "energy",
          book: "world",
          countryId: "US",
          units: 10,
          unitPrice: 1,
        },
      ],
      orders: [
        {
          id: "order",
          accountId: "buyer",
          commodity: "energy",
          book: "world",
          countryId: "CA",
          units: 10,
          maximumUnitPrice: 1,
        },
      ],
      electricityNetwork: { mode: "enforced", version: "test", year: 2000, links: [], notes: [] },
    };
    const result = settleProducerMarketOnHost(input);
    expect(result).toStrictEqual(settleProducerMarket(input));
    expect(result.orders[0].deliveredUnits).toBe(0);
  });

  it("clears credit between settlements that reuse the binary buffers", () => {
    const input = {
      turn: 10,
      accounts: [
        { id: "seller", cash: 0 },
        { id: "buyer", cash: 0 },
      ],
      offers: [
        {
          id: "offer",
          accountId: "seller",
          commodity: "steel",
          book: "global",
          units: 1,
          unitPrice: 10,
        },
      ],
      orders: [
        {
          id: "order",
          accountId: "buyer",
          commodity: "steel",
          book: "global",
          units: 1,
          maximumUnitPrice: 10,
        },
      ],
    };
    const credited = runRustSettleProducerMarket({ ...input, credit: { buyer: 10 } });
    const cashOnly = runRustSettleProducerMarket(input);
    expect(credited?.orders[0].deliveredUnits).toBe(1);
    expect(cashOnly?.orders[0].deliveredUnits).toBe(0);
  });

  it("remaps binary fill order slots through rustBinaryReceiptOrderIndices when template orders are omitted", () => {
    const offers = [
      {
        id: "seller:offer",
        accountId: "seller",
        commodity: "steel",
        book: "global",
        units: 5,
        unitPrice: 10,
      },
    ];
    const activeOrder = {
      id: "buyer:active",
      accountId: "buyer",
      commodity: "steel",
      book: "global",
      units: 2,
      maximumUnitPrice: 10,
      supplierOfferId: "seller:offer",
    };
    const templateOrder = {
      id: "buyer:template-omitted",
      accountId: "buyer2",
      commodity: "steel",
      book: "global",
      units: 1,
      maximumUnitPrice: 10,
    };

    const prepared = prepareRustSettleProducerMarket(
      {
        turn: 11,
        accounts: [
          { id: "seller", cash: 0 },
          { id: "buyer", cash: 100 },
          { id: "buyer2", cash: 100 },
        ],
        offers,
        orders: [templateOrder, activeOrder],
      },
      [activeOrder.id],
      [templateOrder.id]
    );
    expect(prepared).not.toBeNull();
    expect(prepared!.patchBuyerOrdersIfCompatible([activeOrder])).toBe(true);
    const settled = prepared!.settleFullPass();
    expect(settled.tradeReceipt.orders).toHaveLength(1);
    expect(settled.tradeReceipt.orders[0]!.id).toBe(activeOrder.id);

    const settledSeen: Array<{ offerIdx: number; orderIdx: number; units: number }> = [];
    forEachProducerTradeFlowIndexed(settled.tradeReceipt, (_isSale, offerIdx, orderIdx, units) => {
      settledSeen.push({ offerIdx, orderIdx, units });
    });
    expect(settledSeen).toEqual([{ offerIdx: 0, orderIdx: 0, units: 2 }]);

    const groupMembers = new Map<string, FundedGroupMember>([
      [
        "seller",
        {
          id: "seller",
          rootId: "root",
          ceoId: "npp:seller",
          operator: "npp",
          vacant: false,
          stateOwned: false,
          policy: "members",
        },
      ],
      [
        "buyer",
        {
          id: "buyer",
          rootId: "root",
          ceoId: "npp:buyer",
          operator: "npp",
          vacant: false,
          stateOwned: false,
          policy: "members",
        },
      ],
    ]);
    const reservationMeta = new Map<string, FundedGroupReservationMeta>([
      [
        activeOrder.id,
        {
          channel: "group",
          rootId: "root",
          supplierCorpId: "seller",
          buyerCorpId: "buyer",
          commodity: "steel",
        },
      ],
    ]);
    const buildRebateInput = (tradeReceipt: typeof settled.tradeReceipt) => ({
      tradeReceipt,
      rootByCorpId: new Map([
        ["seller", "root"],
        ["buyer", "root"],
      ]),
      members: groupMembers,
      discountByRootId: new Map([["root", 1]]),
      reservationMetaByOrderId: reservationMeta,
      closingCash: new Map([
        ["seller", 100],
        ["buyer", 80],
      ]),
    });

    const settledRebates = planFundedGroupSupplyRebates(buildRebateInput(settled.tradeReceipt));
    expect(settledRebates.transfers).toEqual([
      {
        reason: "group_supply_rebate",
        fromAccountId: "seller",
        toAccountId: "buyer",
        amountAnchor: 20,
      },
    ]);

    const binaryFills = new Array(1) as typeof settled.tradeReceipt.fills;
    rustBinaryFillViews.set(binaryFills, {
      fillsU32: Uint32Array.of(1, 0, 0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff, 0),
      fillsF64: Float64Array.of(10, 2, 2),
      supSetTable: [],
      books: [],
      states: [],
    });
    rustBinaryReceiptOrderIndices.set(binaryFills, Uint32Array.of(0xffffffff, 0));
    const receipt = {
      turn: 11,
      offers,
      orders: settled.tradeReceipt.orders,
      fills: binaryFills,
      tradeCount: 1,
    };

    const seen: Array<{ offerIdx: number; orderIdx: number; units: number }> = [];
    forEachProducerTradeFlowIndexed(receipt, (_isSale, offerIdx, orderIdx, units) => {
      seen.push({ offerIdx, orderIdx, units });
    });
    expect(seen).toEqual([{ offerIdx: 0, orderIdx: 0, units: 2 }]);

    const contractSeen: number[] = [];
    forEachProducerTradeFlowIndexed(
      receipt,
      (_isSale, _offerIdx, orderIdx) => {
        contractSeen.push(orderIdx);
      },
      undefined,
      new Set(["buyer"]),
      new Map([["buyer", new Map([["steel", new Set(["seller"])]])]])
    );
    expect(contractSeen).toEqual([0]);

    const rebates = planFundedGroupSupplyRebates(buildRebateInput(receipt));
    expect(rebates.transfers).toEqual([
      {
        reason: "group_supply_rebate",
        fromAccountId: "seller",
        toAccountId: "buyer",
        amountAnchor: 20,
      },
    ]);
  });

  describe("Phase 0b reservation and lane-scoped sellOutsideFirst TS/Rust parity", () => {
    const fixture = (): RustMarketInput => ({
      turn: 644,
      ownSitesFirst: true,
      trackCountryBooks: true,
      accounts: [
        { id: "corp-parent", cash: 5_000 },
        { id: "corp-sub", cash: 5_000 },
        { id: "corp-outside", cash: 5_000 },
        { id: "seller-ext", cash: 0 },
        { id: "partner-jp", cash: 0 },
      ],
      offers: [
        {
          id: "parent-ads-out",
          accountId: "corp-parent",
          commodity: "advertising",
          book: "world",
          units: 10,
          unitPrice: 5,
          countryId: "US",
          sellOutsideFirst: true,
        },
        {
          id: "ext-ads",
          accountId: "seller-ext",
          commodity: "advertising",
          book: "world",
          units: 10,
          unitPrice: 5,
          countryId: "US",
        },
        {
          id: "parent-steel-own",
          accountId: "corp-parent",
          commodity: "steel",
          book: "world",
          units: 20,
          unitPrice: 10,
          countryId: "US",
        },
        {
          id: "sub-steel",
          accountId: "corp-sub",
          commodity: "steel",
          book: "world",
          units: 15,
          unitPrice: 10,
          countryId: "US",
        },
        {
          id: "ext-steel",
          accountId: "seller-ext",
          commodity: "steel",
          book: "world",
          units: 45,
          unitPrice: 10,
          countryId: "US",
        },
        {
          id: "partner-copper-jp",
          accountId: "partner-jp",
          commodity: "copper",
          book: "world",
          units: 12,
          unitPrice: 12,
          countryId: "JP",
        },
        {
          id: "ext-copper-us",
          accountId: "seller-ext",
          commodity: "copper",
          book: "world",
          units: 12,
          unitPrice: 11,
          countryId: "US",
        },
      ],
      orders: [
        // Outside US buyer sorts first on steel in Phase 1b.
        {
          id: "aaa-outside-steel",
          accountId: "corp-outside",
          commodity: "steel",
          book: "world",
          units: 40,
          maximumUnitPrice: 20,
          priority: 1,
          countryId: "US",
          homeCountryFirst: true,
          fairShare: true,
        },
        // Parent's own-site and group-priority reservations (priority > 1) + open fallback.
        {
          id: "zzz-parent-steel-own",
          accountId: "corp-parent",
          commodity: "steel",
          book: "world",
          units: 20,
          maximumUnitPrice: 20,
          priority: 2.1,
          supplierOfferId: "parent-steel-own",
          countryId: "US",
          quantityGroup: { id: "qg-parent-steel", maximumUnits: 40 },
        },
        {
          id: "zzz-parent-steel-sub",
          accountId: "corp-parent",
          commodity: "steel",
          book: "world",
          units: 15,
          maximumUnitPrice: 20,
          priority: 1.55,
          supplierOfferId: "sub-steel",
          countryId: "US",
          quantityGroup: { id: "qg-parent-steel", maximumUnits: 40 },
        },
        {
          id: "zzz-parent-steel-open",
          accountId: "corp-parent",
          commodity: "steel",
          book: "world",
          units: 40,
          maximumUnitPrice: 20,
          priority: 1,
          countryId: "US",
          homeCountryFirst: true,
          fairShare: true,
          quantityGroup: { id: "qg-parent-steel", maximumUnits: 40 },
        },
        // Advertising: parent has sellOutsideFirst on advertising, so it skips Phase 1b & defers.
        {
          id: "parent-ads-order",
          accountId: "corp-parent",
          commodity: "advertising",
          book: "world",
          units: 6,
          maximumUnitPrice: 10,
          priority: 1,
          countryId: "US",
          homeCountryFirst: true,
          fairShare: true,
        },
        {
          id: "outside-ads-order",
          accountId: "corp-outside",
          commodity: "advertising",
          book: "world",
          units: 4,
          maximumUnitPrice: 10,
          priority: 1,
          countryId: "US",
          homeCountryFirst: true,
          fairShare: true,
        },
        // Copper: priority-1 contract reservation protects quantityGroup from Phase 1b.
        {
          id: "parent-copper-contract",
          accountId: "corp-parent",
          commodity: "copper",
          book: "world",
          units: 12,
          maximumUnitPrice: 15,
          priority: 1,
          supplierOfferId: "partner-copper-jp",
          contractUnitPrice: 8,
          countryId: "US",
          quantityGroup: { id: "qg-parent-copper", maximumUnits: 12 },
        },
        {
          id: "parent-copper-open",
          accountId: "corp-parent",
          commodity: "copper",
          book: "world",
          units: 12,
          maximumUnitPrice: 15,
          priority: 0,
          countryId: "US",
          homeCountryFirst: true,
          quantityGroup: { id: "qg-parent-copper", maximumUnits: 12 },
        },
      ],
    });

    it("matches TS across stateless Rust binary and PreparedBinMarket", () => {
      const input = fixture();
      const js = settleProducerMarket(input);

      vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
      const rustBin = runRustSettleProducerMarket(input)!;
      const prepared = prepareRustSettleProducerMarket(input)!;
      const rustPrepared = prepared.settleFullPass();

      expect(diffProducerMarketResults(rustBin, js)).toEqual([]);
      expect(diffProducerMarketResults(rustPrepared, js)).toEqual([]);
      expect(js.orders.find((o) => o.id === "zzz-parent-steel-own")).toMatchObject({
        deliveredUnits: 20,
        cost: 0,
      });
      expect(js.orders.find((o) => o.id === "zzz-parent-steel-sub")).toMatchObject({
        deliveredUnits: 15,
        cost: 150,
      });
      expect(js.orders.find((o) => o.id === "zzz-parent-steel-open")).toMatchObject({
        deliveredUnits: 5,
        cost: 50,
      });
      expect(js.orders.find((o) => o.id === "parent-ads-order")).toMatchObject({
        deliveredUnits: 6,
        cost: 0,
      });
      expect(js.orders.find((o) => o.id === "parent-copper-contract")).toMatchObject({
        deliveredUnits: 12,
        cost: 96,
      });
      expect(js.orders.find((o) => o.id === "parent-copper-open")!.deliveredUnits).toBe(0);
    });

    it("matches TS across the Rust JSON solver (settle_producer_market_json)", () => {
      const input = fixture();
      const js = settleProducerMarket(input);

      const req = createRequire(import.meta.url);
      const wasm = req(
        path.resolve(process.cwd(), "rust/producer-market-wasm/pkg/producer_market_wasm.js")
      ) as { settle_producer_market_json(json: string): string };
      const rustJson = JSON.parse(wasm.settle_producer_market_json(JSON.stringify(input)));

      expect(diffProducerMarketResults(rustJson, js)).toEqual([]);
    });
  });
});

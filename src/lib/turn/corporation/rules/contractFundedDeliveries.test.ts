import { describe, expect, it } from "vitest";
import {
  fundedContractDeliveries,
  fundedContractTradesOf,
  fundedPairFlowKey,
  fundedPairFlows,
  fundedPairKeysOf,
  fundedSupplySettlementSummary,
  seedFundedSupplySettlementSummary,
  realisedSupplierPrices,
  type FundedContractTrade,
} from "./contractFundedDeliveries";
import type { ProducerTradeReceipt } from "@/lib/market/producerMarket/rules";
import {
  forEachProducerTradeFlowIndexed,
  rustBinaryFillViews,
} from "@/lib/market/producerMarket/producerQuotes";
import { summarizeProducerTradeFlows } from "@/lib/market/producerMarket/tradeFlowSummary";

it("keeps contract buyer flows and prices after skipping unrelated pooled buyers", () => {
  const receipt = {
    turn: 7,
    offers: [
      { id: "s1", accountId: "S", commodity: "steel", book: "global", units: 10, unitPrice: 5 },
      { id: "s2", accountId: "T", commodity: "steel", book: "global", units: 10, unitPrice: 5 },
    ],
    orders: [
      {
        id: "x",
        accountId: "X",
        commodity: "steel",
        book: "global",
        units: 4,
        maximumUnitPrice: 5,
      },
      {
        id: "b",
        accountId: "B",
        commodity: "steel",
        book: "global",
        units: 6,
        maximumUnitPrice: 5,
      },
    ],
    fills: [
      { orderId: "x", kind: "sale", unitPrice: 5, units: 4 },
      { orderId: "b", kind: "sale", unitPrice: 5, units: 6 },
    ],
    tradeCount: 4,
  } as ProducerTradeReceipt;
  const collect = (buyers?: ReadonlySet<string>) => {
    const flows: Array<[string, number, number]> = [];
    forEachProducerTradeFlowIndexed(
      receipt,
      (_isSale, offerIdx, orderIdx, units, price) => {
        if (receipt.orders[orderIdx]!.accountId === "B")
          flows.push([receipt.offers[offerIdx]!.accountId, units, price]);
      },
      undefined,
      buyers
    );
    return flows;
  };
  expect(collect(new Set(["B"]))).toEqual(collect());
});

it("uses a seeded pair summary and replays decoded receipts without a seed", () => {
  const receipt = {
    turn: 1,
    offers: [
      {
        id: "offer",
        accountId: "S",
        commodity: "steel",
        book: "world",
        units: 2,
        unitPrice: 3,
        stateId: "US",
      },
    ],
    orders: [
      {
        id: "order",
        accountId: "B",
        commodity: "steel",
        book: "world",
        units: 2,
        maximumUnitPrice: 3,
      },
    ],
    fills: [{ orderId: "order", kind: "sale", unitPrice: 3, units: 2 }],
    tradeCount: 1,
  } as ProducerTradeReceipt;
  const agreements = [
    { supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", stateId: "US", volumeCap: 2 },
  ];
  const replayed = fundedSupplySettlementSummary({ ...receipt }, agreements);
  const flows = new Map(replayed.pairFlows);
  seedFundedSupplySettlementSummary(receipt, flows);
  expect(fundedSupplySettlementSummary(receipt, agreements)).toStrictEqual(replayed);
  expect(fundedSupplySettlementSummary({ ...receipt }, agreements)).toStrictEqual(replayed);
});

const sale = (
  seller: string,
  buyer: string,
  units: number,
  extra: Partial<FundedContractTrade> = {}
): FundedContractTrade => ({
  kind: "sale",
  sellerAccountId: seller,
  buyerAccountId: buyer,
  commodity: "steel",
  units,
  ...extra,
});

describe("fundedPairFlows", () => {
  it("sums sales between the pair and ignores own-site transfers and other buyers", () => {
    const flows = fundedPairFlows([
      sale("S", "B", 2),
      sale("S", "B", 3),
      sale("S", "X", 50),
      sale("S", "S", 40),
      sale("S", "B", 9, { kind: "internalTransfer" }),
      sale("S", "B", 7, { commodity: "energy" }),
    ]);
    expect(flows.get(fundedPairFlowKey("S", "B", "steel"))).toBe(5);
    expect(flows.get(fundedPairFlowKey("S", "B", "energy"))).toBe(7);
    expect(flows.get(fundedPairFlowKey("S", "S", "steel"))).toBeUndefined();
  });

  it("also books sales under the selling plant's state", () => {
    const flows = fundedPairFlows([
      sale("S", "B", 2, { sellerStateId: "TX" }),
      sale("S", "B", 3, { sellerStateId: "NY" }),
    ]);
    expect(flows.get(fundedPairFlowKey("S", "B", "steel"))).toBe(5);
    expect(flows.get(fundedPairFlowKey("S", "B", "steel@TX"))).toBe(2);
  });

  it("keeps only the requested pairs", () => {
    const pairs = fundedPairKeysOf([
      { supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", volumeCap: 1 },
    ]);
    const flows = fundedPairFlows([sale("S", "B", 1), sale("T", "B", 1)], pairs);
    expect([...flows.keys()]).toEqual([fundedPairFlowKey("S", "B", "steel")]);
  });
});

describe("fundedContractDeliveries", () => {
  const flows = (entries: [string, number][]) =>
    new Map(entries.map(([scope, units]) => [fundedPairFlowKey("S", "B", scope), units]));

  it("credits the pair's per-turn trade on the daily basis", () => {
    const out = fundedContractDeliveries({
      agreements: [{ supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", volumeCap: 100 }],
      flows: flows([["steel", 2]]),
      turnsPerDay: 24,
    });
    expect(out.get(0)).toBe(48);
  });

  it("caps the credit at the contracted volume", () => {
    const out = fundedContractDeliveries({
      agreements: [{ supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", volumeCap: 30 }],
      flows: flows([["steel", 10]]),
      turnsPerDay: 24,
    });
    expect(out.get(0)).toBe(30);
  });

  it("credits nothing to a pair that never traded", () => {
    const out = fundedContractDeliveries({
      agreements: [{ supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", volumeCap: 30 }],
      flows: new Map([[fundedPairFlowKey("S", "OTHER", "steel"), 10]]),
      turnsPerDay: 24,
    });
    expect(out.get(0)).toBe(0);
  });

  it("splits one pair's delivery across its contracts by volume cap, each capped", () => {
    const agreements = [
      { supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", volumeCap: 100 },
      { supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", volumeCap: 300 },
    ];
    const half = fundedContractDeliveries({
      agreements,
      flows: flows([["steel", 200 / 24]]),
      turnsPerDay: 24,
    });
    expect(half.get(0)).toBeCloseTo(50);
    expect(half.get(1)).toBeCloseTo(150);
    const over = fundedContractDeliveries({
      agreements,
      flows: flows([["steel", 1000 / 24]]),
      turnsPerDay: 24,
    });
    expect(over.get(0)).toBe(100);
    expect(over.get(1)).toBe(300);
  });

  it("credits a state contract from its state, and a wide contract only from the rest", () => {
    const out = fundedContractDeliveries({
      agreements: [
        {
          supplierCorpId: "S",
          buyerCorpId: "B",
          commodity: "freight",
          stateId: "TX",
          volumeCap: 24,
        },
        { supplierCorpId: "S", buyerCorpId: "B", commodity: "freight", volumeCap: 1000 },
      ],
      flows: flows([
        ["freight", 5],
        ["freight@TX", 3],
      ]),
      turnsPerDay: 24,
    });
    expect(out.get(0)).toBe(24);
    // 5 × 24 = 120 in total, 24 already credited to the Texas contract.
    expect(out.get(1)).toBe(96);
  });

  it("does not share deliveries between different buyers", () => {
    const out = fundedContractDeliveries({
      agreements: [
        { supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", volumeCap: 100 },
        { supplierCorpId: "S", buyerCorpId: "C", commodity: "steel", volumeCap: 100 },
      ],
      flows: flows([["steel", 1]]),
      turnsPerDay: 24,
    });
    expect(out.get(0)).toBe(24);
    expect(out.get(1)).toBe(0);
  });
});

describe("fundedContractTradesOf", () => {
  it("replays a settled receipt into seller-to-buyer trades with the seller's state", () => {
    const receipt: ProducerTradeReceipt = {
      turn: 7,
      offers: [
        {
          id: "o1",
          accountId: "S",
          commodity: "steel",
          book: "global",
          units: 10,
          unitPrice: 5,
          stateId: "TX",
          countryId: "US",
        },
      ],
      orders: [
        {
          id: "d1",
          accountId: "B",
          commodity: "steel",
          book: "global",
          units: 4,
          maximumUnitPrice: 10,
        },
      ],
      fills: [{ orderId: "d1", kind: "sale", unitPrice: 5, units: 4 }],
      tradeCount: 1,
    } as ProducerTradeReceipt;
    const trades = [...fundedContractTradesOf(receipt)];
    expect(trades).toEqual([
      {
        kind: "sale",
        sellerAccountId: "S",
        buyerAccountId: "B",
        commodity: "steel",
        units: 4,
        amount: 20,
        sellerStateId: "TX",
      },
    ]);
  });
});

describe("fundedSupplySettlementSummary", () => {
  it("matches full binary replay when other books have fills", () => {
    const fills = [
      { orderId: "regional", kind: "sale", unitPrice: 5, units: 3, reservedUnits: 3 },
      {
        orderId: "regionalNamed",
        kind: "sale",
        unitPrice: 5,
        units: 2,
        reservedUnits: 2,
        supplierOfferIds: ["s"],
      },
      { orderId: "contract", kind: "sale", unitPrice: 5, units: 4 },
    ] as ProducerTradeReceipt["fills"];
    const receipt = {
      turn: 9,
      offers: [
        { id: "s", accountId: "S", commodity: "steel", book: "global", units: 10, unitPrice: 5 },
        {
          id: "u",
          accountId: "U",
          commodity: "steel",
          book: "regional",
          units: 10,
          unitPrice: 5,
        },
      ],
      orders: [
        {
          id: "regional",
          accountId: "X",
          commodity: "steel",
          book: "regional",
          units: 3,
          maximumUnitPrice: 5,
        },
        {
          id: "regionalNamed",
          accountId: "X",
          commodity: "steel",
          book: "regional",
          units: 2,
          maximumUnitPrice: 5,
        },
        {
          id: "contract",
          accountId: "B",
          commodity: "steel",
          book: "global",
          units: 4,
          maximumUnitPrice: 5,
        },
      ],
      fills,
      tradeCount: 3,
    } as ProducerTradeReceipt;
    rustBinaryFillViews.set(fills, {
      fillsU32: Uint32Array.from([
        0, 0, 0, 0, 0xffffffff, 0xffffffff, 0xffffffff, 0, 1, 0, 0, 0, 0xffffffff, 0xffffffff, 0, 0,
        2, 0, 0, 0, 0xffffffff, 0xffffffff, 0xffffffff, 0,
      ]),
      fillsF64: Float64Array.from([5, 3, 3, 5, 2, 2, 5, 4, NaN]),
      supSetTable: [["s"]],
      books: [],
      states: [],
    });
    const collect = (selectContracts: boolean) => {
      const flows: number[] = [];
      forEachProducerTradeFlowIndexed(
        receipt,
        (_isSale, _offerIdx, orderIdx, units) => {
          if (receipt.orders[orderIdx]!.accountId === "B") flows.push(units);
        },
        undefined,
        selectContracts ? new Set(["B"]) : undefined,
        selectContracts ? new Map([["B", new Map([["steel", new Set(["S"])]])]]) : undefined
      );
      return flows;
    };
    expect(collect(true)).toEqual(collect(false));
  });

  it("matches full replay across irrelevant books and spills into a contract book", async () => {
    const { fundedSupplySettlementSummary } = await import("./contractFundedDeliveries");
    const receipt = {
      turn: 9,
      offers: [
        { id: "s", accountId: "S", commodity: "steel", book: "global", units: 10, unitPrice: 5 },
        { id: "t", accountId: "T", commodity: "steel", book: "global", units: 10, unitPrice: 5 },
        { id: "u", accountId: "U", commodity: "steel", book: "regional", units: 10, unitPrice: 5 },
      ],
      orders: [
        {
          id: "regional",
          accountId: "X",
          commodity: "steel",
          book: "regional",
          units: 3,
          maximumUnitPrice: 5,
        },
        {
          id: "spill",
          accountId: "X",
          commodity: "steel",
          book: "regional",
          units: 4,
          maximumUnitPrice: 5,
          eligibleOfferIds: ["s"],
        },
        {
          id: "contract",
          accountId: "B",
          commodity: "steel",
          book: "global",
          units: 6,
          maximumUnitPrice: 5,
        },
      ],
      fills: [
        { orderId: "regional", kind: "sale", unitPrice: 5, units: 3 },
        { orderId: "spill", kind: "sale", unitPrice: 5, units: 4, spillBook: "global" },
        { orderId: "contract", kind: "sale", unitPrice: 5, units: 6 },
      ],
      tradeCount: 4,
    } as ProducerTradeReceipt;
    const agreements = [
      { supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", volumeCap: 10 },
    ];
    let expected = 0;
    forEachProducerTradeFlowIndexed(receipt, (isSale, offerIdx, orderIdx, units) => {
      if (
        isSale &&
        receipt.offers[offerIdx]!.accountId === "S" &&
        receipt.orders[orderIdx]!.accountId === "B"
      )
        expected += units;
    });
    expect(fundedSupplySettlementSummary(receipt, agreements).pairFlows).toEqual(
      new Map([[fundedPairFlowKey("S", "B", "steel"), expected]])
    );
  });

  it("keeps contract pair units while pooling other commodities for the same buyer", async () => {
    const { fundedSupplySettlementSummary } = await import("./contractFundedDeliveries");
    const receipt = {
      turn: 8,
      offers: [
        { id: "s", accountId: "S", commodity: "steel", book: "global", units: 10, unitPrice: 5 },
        { id: "t", accountId: "T", commodity: "steel", book: "global", units: 10, unitPrice: 5 },
        { id: "c", accountId: "T", commodity: "copper", book: "global", units: 10, unitPrice: 3 },
      ],
      orders: [
        {
          id: "x",
          accountId: "X",
          commodity: "steel",
          book: "global",
          units: 4,
          maximumUnitPrice: 5,
        },
        {
          id: "b",
          accountId: "B",
          commodity: "steel",
          book: "global",
          units: 6,
          maximumUnitPrice: 5,
        },
        {
          id: "bc",
          accountId: "B",
          commodity: "copper",
          book: "global",
          units: 5,
          maximumUnitPrice: 3,
        },
      ],
      fills: [
        { orderId: "x", kind: "sale", unitPrice: 5, units: 4 },
        { orderId: "b", kind: "sale", unitPrice: 5, units: 6 },
        { orderId: "bc", kind: "sale", unitPrice: 3, units: 5 },
      ],
      tradeCount: 6,
    } as ProducerTradeReceipt;
    const agreements = [
      { supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", volumeCap: 10 },
    ];
    const expected = new Map<string, number>();
    forEachProducerTradeFlowIndexed(receipt, (isSale, offerIdx, orderIdx, units) => {
      if (!isSale) return;
      const offer = receipt.offers[offerIdx]!;
      const order = receipt.orders[orderIdx]!;
      if (offer.accountId !== "S" || order.accountId !== "B" || order.commodity !== "steel") return;
      const key = fundedPairFlowKey("S", "B", "steel");
      expected.set(key, (expected.get(key) ?? 0) + units);
    });
    const summary = fundedSupplySettlementSummary(receipt, agreements);
    expect(summary.pairFlows).toEqual(expected);
    expect(summary.realisedPrices).toEqual(
      summarizeProducerTradeFlows(receipt).realisedSupplierPrices
    );
  });

  it("caches each receipt and only records state lanes requested by agreements", async () => {
    const { fundedSupplySettlementSummary } = await import("./contractFundedDeliveries");
    const receipt = {
      turn: 7,
      offers: [
        {
          id: "o1",
          accountId: "S",
          commodity: "steel",
          book: "global",
          units: 10,
          unitPrice: 5,
          stateId: "TX",
          countryId: "US",
        },
      ],
      orders: [
        {
          id: "d1",
          accountId: "B",
          commodity: "steel",
          book: "global",
          units: 4,
          maximumUnitPrice: 10,
        },
      ],
      fills: [{ orderId: "d1", kind: "sale", unitPrice: 5, units: 4 }],
      tradeCount: 1,
    } as ProducerTradeReceipt;
    const agreements = [
      { supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", volumeCap: 5 },
    ];
    const first = fundedSupplySettlementSummary(receipt, agreements);
    expect(first.pairFlows.get(fundedPairFlowKey("S", "B", "steel"))).toBe(4);
    expect(first.pairFlows.has(fundedPairFlowKey("S", "B", "steel@TX"))).toBe(false);
    expect(first.realisedPrices).toEqual(
      summarizeProducerTradeFlows(receipt).realisedSupplierPrices
    );
    expect(fundedSupplySettlementSummary(receipt, agreements)).toBe(first);
    const scoped = fundedSupplySettlementSummary(receipt, [{ ...agreements[0], stateId: "TX" }]);
    expect(scoped.pairFlows.get(fundedPairFlowKey("S", "B", "steel@TX"))).toBe(4);
  });
});

describe("realisedSupplierPrices", () => {
  it("averages what a supplier's units cleared for, by commodity and state", () => {
    const prices = realisedSupplierPrices([
      {
        kind: "sale",
        sellerAccountId: "S",
        buyerAccountId: "B",
        commodity: "steel",
        units: 2,
        amount: 10,
        sellerStateId: "TX",
      },
      {
        kind: "sale",
        sellerAccountId: "S",
        buyerAccountId: "C",
        commodity: "steel",
        units: 2,
        amount: 14,
        sellerStateId: "OH",
      },
      {
        kind: "internalTransfer",
        sellerAccountId: "S",
        buyerAccountId: "S",
        commodity: "steel",
        units: 9,
        amount: 0,
      },
    ]);
    expect(prices.get("S")?.get("steel")).toBe(6);
    expect(prices.get("S")?.get("steel@TX")).toBe(5);
    expect(prices.get("S")?.get("steel@OH")).toBe(7);
  });
});

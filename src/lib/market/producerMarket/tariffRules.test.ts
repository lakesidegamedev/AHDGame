import { afterEach, describe, expect, it, vi } from "vitest";
import { buildTradeAffinity } from "@/lib/trade/tradeAffinity";
import type { CommodityType } from "@/lib/constants/commodities";
import type { Tariff } from "@/lib/db/types/tariff";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import { advanceProducerEconomy, type ProductionPlan } from "./production";
import * as preparedMarket from "./rustPreparedMarket";
import * as rustBridge from "./rustBridge";
import { settleProducerMarketOnHost } from "./settleProducerMarketHost";
import {
  producerTrades,
  type MarketAccount,
  type ProducerOffer,
  type PurchaseOrder,
} from "./rules";
import { routeEligibility } from "./routeRules";
import {
  fundedTariffs,
  importTariffKey,
  importTariffRate,
  importTariffTable,
  landedPriceGate,
  type ImportTariffTable,
} from "./tariffRules";

// A US mill makes 10 steel a turn from 10 iron, paying at most 2 for iron.
// France sells iron at 1 and wants steel; a US mine sells iron at 1.5.
const mill: ProductionPlan = {
  id: "us-mill",
  accountId: "us-corp",
  capacityUnits: 10,
  activeFraction: 1,
  outputMultiplier: 1,
  labourCost: 10,
  otherOperatingCost: 5,
  labourRecipientAccountId: "us-households",
  operatingRecipientAccountId: "us-services",
  inputs: [{ commodity: "iron", unitsPerOutput: 1, book: "world", maximumUnitPrice: 2 }],
  outputs: [
    {
      commodity: "steel",
      unitsPerOutput: 1,
      book: "world",
      policy: { kind: "manual", unitPrice: 8 },
      referenceUnitPrice: 8,
      storable: false,
    },
  ],
  inputStock: [],
  outputStock: [],
};
const frIron: ProducerOffer = {
  id: "fr-iron",
  accountId: "fr-wallet",
  commodity: "iron",
  book: "world",
  units: 6,
  unitPrice: 1,
  countryId: "FR",
};
const usIron: ProducerOffer = {
  id: "us-iron",
  accountId: "us-mine",
  commodity: "iron",
  book: "world",
  units: 20,
  unitPrice: 1.5,
  countryId: "US",
};
const frSteel: PurchaseOrder = {
  id: "fr-steel",
  accountId: "fr-wallet",
  commodity: "steel",
  book: "world",
  units: 4,
  maximumUnitPrice: 10,
  maximumSpend: 40,
  countryId: "FR",
};
const opening: MarketAccount[] = [
  { id: "us-corp", cash: 1000 },
  { id: "us-mine", cash: 0 },
  { id: "us-households", cash: 0 },
  { id: "us-services", cash: 0 },
  { id: "fr-wallet", cash: 40 },
];

function settle(importTariffs?: ImportTariffTable) {
  return advanceProducerEconomy({
    turn: 7,
    accounts: opening,
    producers: [mill],
    externalOffers: [frIron, usIron],
    externalOrders: [frSteel],
    countryOfProducer: () => "US",
    ...(importTariffs ? { importTariffs } : {}),
  });
}

const bought = (result: ReturnType<typeof settle>, seller: string) =>
  [...producerTrades(result.tradeReceipt)]
    .filter((t) => t.sellerAccountId === seller && t.buyerAccountId === "us-corp")
    .reduce((n, t) => n + t.units, 0);

const table = (rates: Record<string, number>): ImportTariffTable =>
  Object.fromEntries(
    Object.entries(rates).map(([route, rate]) => {
      const [c, e, i] = route.split(">");
      return [importTariffKey(c, e, i), rate];
    })
  );

describe("import tariff table", () => {
  it("keeps only open routes with a positive tariff, never a domestic one", () => {
    const t = importTariffTable({
      sellerCountriesByCommodity: new Map([
        ["iron", new Set(["FR", "US", "RU"])],
        ["steel", new Set(["US"])],
      ]),
      buyerCountries: new Set(["US", "FR", "RU"]),
      importCostMultiplier: (c, _e, i) => (i === "US" && c === "iron" ? 1.25 : 1),
      open: (_c, e, i) => !(e === "RU" && i === "US"),
    });
    expect(t).toEqual({ [importTariffKey("iron", "FR", "US")]: 0.25 });
    expect(importTariffRate(t, "iron", "FR", "US")).toBe(0.25);
    expect(importTariffRate(t, "iron", "US", "US")).toBe(0);
    expect(importTariffRate(t, "iron", undefined, "US")).toBe(0);
  });

  it("reads country-wide, sector and targeted tariffs from the trade system", () => {
    const tariffs = [
      { countryId: "US", scopeType: "economy_wide", rate: 10 },
      { countryId: "US", scopeType: "origin_country", targetOriginCountryId: "CN", rate: 25 },
    ] as unknown as Tariff[];
    const fns = buildTradeAffinity({
      ftaPairs: new Set(),
      blocsByCountry: new Map(),
      tariffs,
      embargoes: [],
    });
    const t = importTariffTable({
      sellerCountriesByCommodity: new Map([["iron", new Set(["CN", "FR"])]]),
      buyerCountries: new Set(["US"]),
      importCostMultiplier: (c, e, i) =>
        fns.importCostMultiplierFor(c as CommodityType, e as never, i as never),
      open: (c, e, i) => fns.affinityFor(c as CommodityType, e as never, i as never) > 0,
    });
    expect(importTariffRate(t, "iron", "FR", "US")).toBeCloseTo(0.1, 12);
    expect(importTariffRate(t, "iron", "CN", "US")).toBeCloseTo(0.35, 12);
  });
});

describe("landed-price gate", () => {
  const order: PurchaseOrder = {
    id: "o",
    accountId: "buyer",
    commodity: "iron",
    book: "world",
    units: 5,
    maximumUnitPrice: 2,
    countryId: "US",
  };

  it("drops an import whose landed price passes the buyer's limit", () => {
    const gate = landedPriceGate([frIron, usIron], table({ "iron>FR>US": 1.5 }));
    const [gated] = gate([order]);
    expect(gated.eligibleOfferIds).toEqual(["us-iron"]);
  });

  it("leaves an affordable import, a buyer's own site and agreed prices alone", () => {
    const gate = landedPriceGate([frIron, usIron], table({ "iron>FR>US": 0.5 }));
    expect(gate([order])[0]).toBe(order);
    const dear = landedPriceGate([frIron, usIron], table({ "iron>FR>US": 3 }));
    const own = { ...order, accountId: "fr-wallet" };
    expect(dear([own])[0]).toBe(own);
    const contract = { ...order, contractUnitPrice: 1, supplierOfferId: "fr-iron" };
    expect(dear([contract])[0]).toBe(contract);
    const stateless = { ...order, countryId: undefined };
    expect(dear([stateless])[0]).toBe(stateless);
  });

  it("narrows an existing route list and shares lists between equal orders", () => {
    const gate = landedPriceGate([frIron, usIron], table({ "iron>FR>US": 3 }));
    const routed = { ...order, eligibleOfferIds: ["fr-iron", "us-iron"] };
    const [a, b] = gate([routed, { ...routed, id: "o2" }]);
    expect(a.eligibleOfferIds).toEqual(["us-iron"]);
    expect(b.eligibleOfferIds).toBe(a.eligibleOfferIds);
    const already = { ...order, eligibleOfferIds: ["us-iron"] };
    expect(gate([already])[0]).toBe(already);
  });

  it("matches a linear scan for shuffled books, tariff boundaries and own offers", () => {
    let seed = 0x1234abcd;
    const pick = <T>(values: readonly T[]): T => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return values[Math.floor((seed / 2 ** 32) * values.length)];
    };
    const commodities = ["iron", "steel"];
    const books = ["world", "state:CA", "state:NY"];
    const countries = ["US", "CA", "FR", undefined];
    const accounts = ["mill", "mine", "maker", "buyer"];
    const prices = [0, 0.1, 0.3, 1, 3, 5, 10, Number.MAX_VALUE, Infinity, NaN];
    const offers: ProducerOffer[] = Array.from({ length: 240 }, (_, i) => ({
      ...frIron,
      id: `${i},${i + 1}`,
      commodity: pick(commodities),
      book: pick(books),
      unitPrice: pick(prices),
      accountId: pick(accounts.slice(0, 3)),
      countryId: pick(countries),
    }));
    const tariffs = table({
      "iron>FR>US": 1.5,
      "iron>CA>US": 0.3,
      "iron>US>CA": Number.MAX_VALUE,
      "iron>FR>CA": 0.05,
      "steel>US>FR": 0.1,
      "steel>FR>US": 0.7,
      "steel>FR>CA": 0.1,
    });
    const gate = landedPriceGate(offers, tariffs);
    const orders = Array.from({ length: 800 }, (_, i): PurchaseOrder => {
      const offer = pick(offers);
      const countryId = pick(countries);
      const rate = importTariffRate(tariffs, offer.commodity, offer.countryId, countryId);
      const boundary = (offer.unitPrice * (1 + rate)) / (1 + 1e-12);
      return {
        ...order,
        id: `order-${i}`,
        commodity: offer.commodity,
        book: i % 23 === 0 ? "missing" : offer.book,
        countryId,
        accountId: pick(accounts),
        maximumUnitPrice: pick([
          boundary,
          boundary * (1 - 2 * Number.EPSILON),
          boundary * (1 + 2 * Number.EPSILON),
          pick(prices),
        ]),
        ...(i % 5 === 0 ? { eligibleOfferIds: [] } : {}),
        ...(i % 5 === 1
          ? { eligibleOfferIds: [pick(offers).id, offer.id, "external", offer.id] }
          : {}),
        ...(i % 17 === 0 ? { supplierOfferId: offer.id } : {}),
        ...(i % 19 === 0 ? { contractUnitPrice: 0 } : {}),
      };
    });
    const actual = gate(orders);
    for (const [i, row] of orders.entries()) {
      const lane = offers.filter((o) => o.commodity === row.commodity && o.book === row.book);
      const excluded = new Set(
        row.countryId && !row.supplierOfferId && row.contractUnitPrice == null
          ? lane
              .filter((o) => {
                const rate = importTariffRate(tariffs, row.commodity, o.countryId, row.countryId);
                return (
                  o.accountId !== row.accountId &&
                  rate > 0 &&
                  o.unitPrice * (1 + rate) > row.maximumUnitPrice * (1 + 1e-12)
                );
              })
              .map((o) => o.id)
          : []
      );
      const base = row.eligibleOfferIds ?? lane.map((o) => o.id);
      if (!base.some((id) => excluded.has(id))) expect(actual[i]).toBe(row);
      else
        expect(actual[i]).toStrictEqual({
          ...row,
          eligibleOfferIds: base.filter((id) => !excluded.has(id)),
        });
    }
  });

  it("reuses one excluded set across distinct prior lists and subsequent gates", () => {
    const gate = landedPriceGate([frIron, usIron], table({ "iron>FR>US": 3 }));
    const rows = Array.from({ length: 12 }, (_, i) => ({
      ...order,
      id: `order-${i}`,
      maximumUnitPrice: 2 + i / 100,
      eligibleOfferIds: [frIron.id, `other-${i}`, usIron.id],
    }));
    let builds = 0;
    class CountingSet<T> extends Set<T> {
      constructor(values?: Iterable<T> | null) {
        super(values);
        if (Array.isArray(values) && values.length === 1 && values[0] === frIron.id) builds++;
      }
    }
    vi.stubGlobal("Set", CountingSet);
    let first: PurchaseOrder[];
    let second: PurchaseOrder[];
    try {
      first = gate(rows);
      second = gate(rows);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(builds).toBe(1);
    for (const [i, row] of first.entries()) {
      expect(row.eligibleOfferIds).toEqual([`other-${i}`, usIron.id]);
      expect(second[i].eligibleOfferIds).toBe(row.eligibleOfferIds);
    }
  });
});

describe("tariffs in a funded market", () => {
  it("with no tariff the clearing is byte-identical to a market without the table", () => {
    const off = JSON.stringify(settle());
    expect(JSON.stringify(settle({}))).toBe(off);
    expect(JSON.stringify(settle(table({ "iron>FR>RU": 0.5 })))).toBe(off);
  });

  it("a prohibitive tariff turns the mill to home iron", () => {
    const free = settle();
    expect(bought(free, "fr-wallet")).toBeCloseTo(6, 9);
    const walled = settle(table({ "iron>FR>US": 1.5 }));
    expect(bought(walled, "fr-wallet")).toBe(0);
    expect(bought(walled, "us-mine")).toBeCloseTo(10, 9);
  });

  it("an affordable tariff moves revenue to the importer and conserves money", () => {
    const rates = table({ "iron>FR>US": 0.5, "steel>US>FR": 0.25 });
    const result = settle(rates);
    const trades = [...producerTrades(result.tradeReceipt)];
    const collector = (c: string) => `tariff:${c}`;
    const cash = new Map(result.accounts.map((a) => [a.id, a.cash]));
    const due = fundedTariffs({
      trades,
      table: rates,
      collectorOf: collector,
      cashOf: (id) => cash.get(id) ?? 0,
    });
    const frIronValue = trades
      .filter((t) => t.sellerAccountId === "fr-wallet")
      .reduce((n, t) => n + t.amount, 0);
    const usSteelValue = trades
      .filter((t) => t.buyerAccountId === "fr-wallet")
      .reduce((n, t) => n + t.amount, 0);
    expect(frIronValue).toBeGreaterThan(0);
    expect(usSteelValue).toBeGreaterThan(0);
    expect(due.collectedByImporter.get("US")).toBeCloseTo(frIronValue * 0.5, 9);
    expect(due.paidByAccount.get("us-corp")).toBeCloseTo(frIronValue * 0.5, 9);
    expect(due.shortfall).toBe(0);
    // France had spent its whole budget on steel, so it pays what it has left.
    const frLeft = cash.get("fr-wallet")!;
    expect(due.collectedByImporter.get("FR") ?? 0).toBeCloseTo(
      Math.min(frLeft, usSteelValue * 0.25),
      9
    );
    // Money is moved, never created: market plus transfers sum to the opening.
    for (const t of due.transfers) {
      cash.set(t.fromAccountId, cash.get(t.fromAccountId)! - t.amount);
      cash.set(t.toAccountId, (cash.get(t.toAccountId) ?? 0) + t.amount);
    }
    const sum = (xs: Iterable<number>) => [...xs].reduce((n, x) => n + x, 0);
    expect(sum(cash.values())).toBeCloseTo(sum(opening.map((a) => a.cash)), 9);
    expect([...cash.values()].every((x) => x >= -1e-9)).toBe(true);
  });

  it("never charges more than the buyer holds and counts the rest as shortfall", () => {
    const due = fundedTariffs({
      trades: [
        {
          kind: "sale",
          buyerAccountId: "b",
          commodity: "iron",
          amount: 100,
          sellerCountry: "FR",
          buyerCountry: "US",
        },
        {
          kind: "internalTransfer",
          buyerAccountId: "b",
          commodity: "iron",
          amount: 100,
          sellerCountry: "FR",
          buyerCountry: "US",
        },
      ],
      table: table({ "iron>FR>US": 0.5 }),
      collectorOf: () => "t",
      cashOf: () => 20,
    });
    expect(due.transfers).toEqual([
      { fromAccountId: "b", toAccountId: "t", amount: 20, importer: "US", commodity: "iron" },
    ]);
    expect(due.shortfall).toBeCloseTo(30, 12);
  });
});

describe("embargoes and blockades close funded routes", () => {
  const offers = [
    { id: "fr-iron", commodity: "iron", sellerCountry: "FR" },
    { id: "us-iron", commodity: "iron", sellerCountry: "US" },
  ];
  const base = { ftaPairs: new Set<string>(), blocsByCountry: new Map(), tariffs: [] };
  const routesFor = (fns: ReturnType<typeof buildTradeAffinity>) =>
    routeEligibility(
      [{ id: "o", commodity: "iron", buyerCountry: "US" }],
      offers,
      (c, e, i) => fns.affinityFor(c as CommodityType, e as never, i as never) > 0
    );

  it("a targeted embargo blocks the import and leaves no tariff on it", () => {
    const embargoes = [
      {
        sourceCountry: "US",
        targetCountry: "FR",
        commodity: "iron",
        direction: "import",
        mode: "block",
      },
    ] as unknown as TradeEmbargo[];
    const fns = buildTradeAffinity({ ...base, embargoes });
    expect(routesFor(fns).o).toEqual(["us-iron"]);
    const t = importTariffTable({
      sellerCountriesByCommodity: new Map([["iron", new Set(["FR"])]]),
      buyerCountries: new Set(["US"]),
      importCostMultiplier: () => 1.5,
      open: (c, e, i) => fns.affinityFor(c as CommodityType, e as never, i as never) > 0,
    });
    expect(t).toEqual({});
  });

  it("a full blockade of either end closes the route; a partial one does not", () => {
    const full = buildTradeAffinity({
      ...base,
      embargoes: [],
      blockadeClosure: new Map([["FR", 1]]),
    });
    expect(routesFor(full).o).toEqual(["us-iron"]);
    const partial = buildTradeAffinity({
      ...base,
      embargoes: [],
      blockadeClosure: new Map([["FR", 0.5]]),
    });
    expect(routesFor(partial).o).toBeUndefined();
  });
});

describe("tariff worlds stay on the Rust market kernel", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const marketInput = () => ({
    turn: 11,
    accounts: [
      { id: "us-mill", cash: 1000 },
      { id: "fr-iron-co", cash: 0 },
      { id: "us-iron-co", cash: 0 },
    ],
    offers: [
      {
        id: "fr-iron",
        accountId: "fr-iron-co",
        commodity: "iron" as const,
        book: "world",
        units: 10,
        unitPrice: 9,
        countryId: "FR",
      },
      {
        id: "us-iron",
        accountId: "us-iron-co",
        commodity: "iron" as const,
        book: "world",
        units: 10,
        unitPrice: 10,
        countryId: "US",
      },
    ],
    orders: [
      {
        id: "us-order",
        accountId: "us-mill",
        commodity: "iron" as const,
        book: "world",
        units: 4,
        maximumUnitPrice: 15,
        countryId: "US",
      },
    ],
    importTariffs: table({ "iron>FR>US": 0.5 }),
  });

  it("runs the Rust clearing when import tariffs are active", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const rust = vi.spyOn(rustBridge, "runRustSettleProducerMarket");
    try {
      const host = settleProducerMarketOnHost(marketInput());
      expect(rust).toHaveBeenCalledTimes(1);
      expect([...producerTrades(host.tradeReceipt)].map((t) => t.sellerAccountId)).toEqual([
        "fr-iron-co",
      ]);
    } finally {
      rust.mockRestore();
    }
  });

  it("keeps the prepared market for a tariffed producer turn", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const full = vi.spyOn(preparedMarket.PreparedRustMarket.prototype, "settleFullPass");
    try {
      settle(table({ "iron>FR>US": 0.5 }));
      expect(full).toHaveBeenCalled();
    } finally {
      full.mockRestore();
    }
  });
});

import { describe, expect, it } from "vitest";
import { laneKeyOf } from "./laneKey";
import { rustBinaryFillViews, type ProducerOffer, type PurchaseOrder } from "./producerQuotes";
import {
  WIDE_ECONOMY_DEMAND_SHARE,
  WIDE_ECONOMY_MAX_SHARE,
  rustBinaryReceiptOrderIndices,
  wideEconomyLaneShortage,
  wideEconomyShortageBoost,
  wideEconomySurplusBoost,
  wideEconomyLaneSurplus,
  wideEconomyBoostedOrders,
  wideEconomyBoostOffers,
  WIDE_ECONOMY_SELLER_MARKUP,
  WIDE_ECONOMY_SUPPLY_HEADROOM,
  wideEconomyBaseline,
  wideEconomyOffers,
  wideEconomyWeights,
  wideEconomyOrderId,
  wideEconomyOrders,
  withWideEconomyFallback,
  type WideEconomyBaseline,
} from "./wideEconomyRules";

describe("wider-economy fallback eligibility", () => {
  it("matches linear filtering and shares arrays by lane, country, limit and export mode", () => {
    const offers: ProducerOffer[] = [];
    for (const commodity of ["steel", "food"])
      for (const book of ["world", "state:CA"])
        for (const countryId of ["FR", "US", "CA"])
          for (const [i, unitPrice] of [5, 0, 5 + 4 * Number.EPSILON, 4].entries())
            offers.push({
              id: JSON.stringify([commodity, book, countryId, i]),
              accountId: `wide-${countryId}`,
              commodity,
              book: `wide:${book}`,
              countryId,
              unitPrice,
              units: 1,
            });
    const exportTo = new Set(["importer-a", "importer-b"]);
    const orders: PurchaseOrder[] = [];
    for (const commodity of ["steel", "food", "missing"])
      for (const book of ["world", "state:CA"])
        for (const countryId of ["US", "CA", "DE", undefined])
          for (const maximumUnitPrice of [-0, 0, 5, 5 + 4 * Number.EPSILON, Infinity, NaN])
            for (const accountId of ["home-a", "home-b", ...exportTo, "wide-US"])
              orders.push({
                id: `order-${orders.length}`,
                accountId,
                commodity,
                book,
                countryId,
                maximumUnitPrice,
                units: orders.length + 1,
                eligibleOfferIds: ["prior"],
                ...(orders.length % 17 === 0 ? { afterMarket: true } : {}),
                ...(orders.length % 19 === 0 ? { supplierOfferId: "named" } : {}),
                ...(orders.length % 23 === 0 ? { contractUnitPrice: 0 } : {}),
                ...(orders.length % 29 === 0 ? { fallbackOfferIds: ["existing"] } : {}),
              });

    const actual = withWideEconomyFallback(orders, offers, laneKeyOf, exportTo);
    const shared = new Map<string, readonly string[]>();
    const sellers = new Set(offers.map((offer) => offer.accountId));
    for (const [i, order] of orders.entries()) {
      const isExport = exportTo.has(order.accountId);
      const fallback =
        !order.countryId ||
        order.afterMarket ||
        order.supplierOfferId ||
        order.contractUnitPrice != null ||
        sellers.has(order.accountId)
          ? []
          : offers
              .filter(
                (offer) =>
                  offer.commodity === order.commodity &&
                  offer.book === `wide:${order.book}` &&
                  offer.unitPrice <= order.maximumUnitPrice &&
                  (isExport
                    ? order.book === "world" && offer.countryId !== order.countryId
                    : offer.countryId === order.countryId)
              )
              .map((offer) => offer.id);
      if (fallback.length === 0) {
        expect(actual[i]).toBe(order);
        continue;
      }
      expect(actual[i]).toStrictEqual({ ...order, fallbackOfferIds: fallback });
      expect(actual[i].eligibleOfferIds).toBe(order.eligibleOfferIds);
      const key = JSON.stringify([
        order.commodity,
        order.book,
        order.countryId,
        String(order.maximumUnitPrice),
        isExport,
      ]);
      const cached = shared.get(key);
      if (cached) expect(actual[i].fallbackOfferIds).toBe(cached);
      else shared.set(key, actual[i].fallbackOfferIds!);
    }
  });
});

const states = [
  { stateId: "US_CA", countryId: "US", realGdp: 300 },
  { stateId: "US_NY", countryId: "US", realGdp: 100 },
  { stateId: "CA_ON", countryId: "CA", realGdp: 100 },
];

describe("wideEconomyBaseline", () => {
  it("sizes each good at a share of its demand, averaged over turns", () => {
    const b = wideEconomyBaseline({
      turns: [
        [
          { commodity: "steel", supply: 100, demand: 80 },
          { commodity: "steel", supply: 20, demand: 0 },
        ],
        [{ commodity: "steel", supply: 100, demand: 100 }],
      ],
      states,
    });
    // Demand (80 + 100) / 2 = 90 per turn.
    expect(b.units.steel).toBeCloseTo(WIDE_ECONOMY_DEMAND_SHARE * 90, 9);
    expect(b.realGdp).toEqual({ CA_ON: 100, US_CA: 300, US_NY: 100 });
    expect(b.countryOfState.CA_ON).toBe("CA");
  });

  it("covers short goods too, and never ordnance", () => {
    const b = wideEconomyBaseline({
      turns: [
        [
          { commodity: "advertising", supply: 100, demand: 160 },
          { commodity: "ordnance", supply: 100, demand: 50 },
        ],
      ],
      states,
    });
    expect(b.units.advertising).toBeCloseTo(160 * WIDE_ECONOMY_DEMAND_SHARE, 9);
    expect(b.units.ordnance).toBeUndefined();
  });

  it("builds an empty baseline from no turns", () => {
    expect(wideEconomyBaseline({ turns: [], states }).units).toEqual({});
  });
});

const baseline: WideEconomyBaseline = {
  units: { steel: 50, healthcare_services: 10 },
  realGdp: { US_CA: 300, US_NY: 100, CA_ON: 100 },
  countryOfState: { US_CA: "US", US_NY: "US", CA_ON: "CA" },
};

const lineInput = (realGdpNow: Map<string, number>, price: number | null = 10) => ({
  baseline,
  realGdpNow,
  accountId: (c: string) => `wide:${c}`,
  referencePrice: () => price,
  isStateScoped: (c: string) => c === "healthcare_services",
  mapBook: (book: string) => book,
});
const build = (realGdpNow: Map<string, number>, price: number | null = 10) =>
  wideEconomyOrders(lineInput(realGdpNow, price));

const atBaseline = new Map(Object.entries(baseline.realGdp));
const H = WIDE_ECONOMY_SUPPLY_HEADROOM;

describe("wideEconomyOrders", () => {
  it("splits each good by baseline real GDP share, one world order per country", () => {
    const steel = build(atBaseline).filter((o) => o.commodity === "steel");
    const us = steel.find((o) => o.countryId === "US")!;
    const ca = steel.find((o) => o.countryId === "CA")!;
    expect(us.units).toBeCloseTo(40 * H, 9);
    expect(ca.units).toBeCloseTo(10 * H, 9);
    expect(us.book).toBe("world");
    expect(us.id).toBe(wideEconomyOrderId("US", "steel", "world"));
  });

  it("bids the reference price at most, in one tranche counted only for what it buys", () => {
    for (const o of build(atBaseline)) {
      expect(o.maximumUnitPrice).toBe(10);
      expect(o.maximumSpend).toBeCloseTo(o.units * 10, 9);
      expect(o.demandStep).toBe(1);
    }
  });

  it("orders state-scoped goods on each state's own book", () => {
    const hc = build(atBaseline).filter((o) => o.commodity === "healthcare_services");
    expect(hc.map((o) => o.book).sort()).toEqual(["state:CA_ON", "state:US_CA", "state:US_NY"]);
    expect(hc.find((o) => o.book === "state:US_CA")!.units).toBeCloseTo(6 * H, 9);
  });

  it("grows each state only with its own real GDP", () => {
    const grown = build(new Map([...atBaseline, ["US_CA", 330]]));
    const us = grown.find((o) => o.commodity === "steel" && o.countryId === "US")!;
    const ca = grown.find((o) => o.commodity === "steel" && o.countryId === "CA")!;
    // US_CA grew 10%: 50 x 330 / 500 + 50 x 100 / 500 = 43.
    expect(us.units).toBeCloseTo(43 * H, 9);
    expect(ca.units).toBeCloseTo(10 * H, 9);
  });

  it("orders nothing without a reference price or for states not in the baseline", () => {
    expect(build(atBaseline, null)).toEqual([]);
    const extra = build(new Map([...atBaseline, ["US_TX", 1000]]));
    expect(extra.some((o) => o.book === "state:US_TX")).toBe(false);
    expect(extra.find((o) => o.commodity === "steel" && o.countryId === "US")!.units).toBeCloseTo(
      40 * H,
      9
    );
  });
});

describe("wideEconomyOffers", () => {
  it("offers the baseline share a little above the reference price, so demand sits above supply", () => {
    const offers = wideEconomyOffers(lineInput(atBaseline));
    const us = offers.find((o) => o.commodity === "steel" && o.countryId === "US")!;
    expect(us.units).toBeCloseTo(40, 9);
    expect(us.unitPrice).toBeCloseTo(10 * WIDE_ECONOMY_SELLER_MARKUP, 9);
    expect(us.book).toBe("world");
    const orders = build(atBaseline);
    const sum = (xs: { units: number }[]) => xs.reduce((n, x) => n + x.units, 0);
    expect(sum(orders) / sum(offers)).toBeCloseTo(H, 9);
  });
});

describe("unfilled wider-economy orders", () => {
  it("are recorded only for what they bought, so they never read as a shortage", async () => {
    const { productionOrderOutcomes } = await import("./productionOrderOutcomes");
    const [order] = build(atBaseline).filter(
      (o) => o.commodity === "steel" && o.countryId === "US"
    );
    const outcomes = productionOrderOutcomes(
      [order],
      [{ id: order.id, requestedUnits: order.units, deliveredUnits: 3 } as never],
      new Map()
    );
    expect(outcomes).toEqual([
      expect.objectContaining({ commodity: "steel", requestedUnits: 3, deliveredUnits: 3 }),
    ]);
  });
});

describe("splitting between countries", () => {
  // A US state and a Japanese state of the same size in the anchor currency:
  // 100 in dollars at 1 per anchor, 15,000 in yen at 150 per anchor.
  const mixed = [
    { stateId: "US_CA", countryId: "US", realGdp: 100, anchorGdp: 100 },
    { stateId: "JP_TK", countryId: "JP", realGdp: 15_000, anchorGdp: 100 },
  ];
  const turnsOf = [[{ commodity: "steel", supply: 0, demand: 1000 }]];

  it("splits by real GDP in the anchor currency, not in each country's own currency", () => {
    const baseline = wideEconomyBaseline({ turns: turnsOf, states: mixed });
    expect(baseline.weight).toEqual({ JP_TK: 0.5, US_CA: 0.5 });
    const offers = wideEconomyOffers({
      ...lineInput(
        new Map([
          ["US_CA", 100],
          ["JP_TK", 15_000],
        ])
      ),
      baseline,
    });
    const units = (c: string) => offers.find((o) => o.countryId === c)!.units;
    expect(units("US")).toBeCloseTo(500 * WIDE_ECONOMY_DEMAND_SHARE, 9);
    expect(units("JP")).toBeCloseTo(500 * WIDE_ECONOMY_DEMAND_SHARE, 9);
  });

  it("grows each state with its own real GDP, so exchange rates never read as growth", () => {
    const baseline = wideEconomyBaseline({ turns: turnsOf, states: mixed });
    const offers = wideEconomyOffers({
      ...lineInput(
        new Map([
          ["US_CA", 100],
          ["JP_TK", 16_500],
        ])
      ),
      baseline,
    });
    expect(offers.find((o) => o.countryId === "JP")!.units).toBeCloseTo(
      550 * WIDE_ECONOMY_DEMAND_SHARE,
      9
    );
    expect(offers.find((o) => o.countryId === "US")!.units).toBeCloseTo(
      500 * WIDE_ECONOMY_DEMAND_SHARE,
      9
    );
  });

  it("weighs an older baseline from its stored GDP at the given rates", () => {
    expect(
      wideEconomyWeights({ US_CA: 100, JP_TK: 45_000 }, { US_CA: "US", JP_TK: "JP" }, (c) =>
        c === "JP" ? 150 : 1
      )
    ).toEqual({ JP_TK: 0.75, US_CA: 0.25 });
    expect(wideEconomyWeights({ US_CA: 100 }, { US_CA: "US" }, () => null)).toEqual({});
  });
});

describe("short-lane boost", () => {
  const turn = (u: number) => ({ "advertising|world": u, "steel|world": 0.05 });

  it("grows a lane short in every recent turn toward its unmet demand, leaving a balanced lane alone", () => {
    const boost = wideEconomyShortageBoost([turn(0.32), turn(0.3), turn(0.35)]);
    // Smallest recent shortage 30%, less the 10% target: a 20% seller over the base share.
    expect(boost.get("advertising|world")).toBeCloseTo(0.2 / WIDE_ECONOMY_DEMAND_SHARE, 9);
    expect(boost.has("steel|world")).toBe(false);
  });

  it("never goes beyond the cap", () => {
    expect(
      wideEconomyShortageBoost([turn(0.9), turn(0.9), turn(0.9)]).get("advertising|world")
    ).toBeCloseTo(WIDE_ECONOMY_MAX_SHARE / WIDE_ECONOMY_DEMAND_SHARE, 9);
  });

  it("needs every recent turn short, and shrinks back as real supply grows", () => {
    expect(wideEconomyShortageBoost([turn(0.3), turn(0.1), turn(0.3)]).size).toBe(0);
    expect(wideEconomyShortageBoost([turn(0.3), turn(0.3)]).size).toBe(0);
    // Real supply grew: the smallest shortage is now 11%, so the seller is back near base.
    expect(wideEconomyShortageBoost([turn(0.11), turn(0.25), turn(0.3)]).size).toBe(0);
  });

  it("adds the extra units as separate offers on the boosted lane only, never to the buyer", () => {
    const base = wideEconomyOffers(lineInput(atBaseline));
    const extra = wideEconomyBoostOffers(base, new Map([["steel|world", 3]]), laneKeyOf);
    expect(extra.map((o) => o.commodity)).toEqual(["steel", "steel"]);
    const us = extra.find((o) => o.countryId === "US")!;
    expect(us.units).toBeCloseTo(80, 9);
    expect(us.unitPrice).toBeCloseTo(
      base.find((o) => o.commodity === "steel" && o.countryId === "US")!.unitPrice,
      9
    );
    expect(JSON.parse(us.id).at(-1)).toBe("boost");
    expect(
      wideEconomyOrders(lineInput(atBaseline)).find(
        (o) => o.commodity === "steel" && o.countryId === "US"
      )!.units
    ).toBeCloseTo(40 * H, 9);
  });
});

describe("real lane shortage", () => {
  it("adds aliased books in order and leaves the last matching order responsible for seeded fills", () => {
    const order = { id: "same", commodity: "food", book: "world" };
    const outcome = { accountId: "farm", commodity: "food", requestedUnits: 10, deliveredUnits: 8 };
    const shortage = wideEconomyLaneShortage(
      {
        orders: [{ ...order, commodity: "oil" }, order],
        outcomes: [
          { ...outcome, book: "north" },
          { ...outcome, book: "south" },
          { ...outcome, book: "north" },
        ],
        fills: [],
        isWideAccount: () => false,
        laneKey: (commodity) => commodity,
      },
      new Map([["same", 3]])
    );
    expect(shortage).toEqual({ food: 0.3 });
  });

  it("matches object fills with sparse order slots, spillover and missing books", () => {
    const orders = [
      { id: "real", commodity: "food", book: "world" },
      { id: "spill", commodity: "food", book: "state:NY" },
    ];
    const input = {
      orders,
      outcomes: [
        {
          accountId: "hh",
          commodity: "food",
          book: "world",
          requestedUnits: 30,
          deliveredUnits: 23,
          spilloverRequestedUnits: 10,
          spilloverOrderId: "spill",
        },
        {
          accountId: "other",
          commodity: "food",
          book: "state:NY",
          requestedUnits: 10,
          deliveredUnits: 10,
        },
      ],
      isWideAccount: () => false,
      laneKey: laneKeyOf,
    };
    const objectFills = [
      { orderId: "real", units: 2, spillBook: "wide:world" },
      { orderId: "spill", units: 6, spillBook: "wide:state:NY" },
      { orderId: "real", units: 15 },
      { orderId: "real", units: 50, spillBook: "state:NY" },
      { orderId: "missing", units: 50, spillBook: "wide:world" },
      { orderId: "real", units: NaN, spillBook: "wide:world" },
    ];
    const binaryFills = new Proxy(objectFills, {
      get(target, key, receiver) {
        if (key !== "length") throw new Error("Binary fills were materialized");
        return Reflect.get(target, key, receiver);
      },
    });
    const none = 0xffffffff;
    const fillsU32 = new Uint32Array(objectFills.length * 8);
    const fillsF64 = new Float64Array(objectFills.length * 3);
    const books = ["wide:world", "wide:state:NY", "state:NY"];
    for (const [i, fill] of objectFills.entries()) {
      fillsU32[i * 8] = fill.orderId === "missing" ? 9 : fill.orderId === "real" ? 1 : 2;
      fillsU32[i * 8 + 5] = fill.spillBook ? books.indexOf(fill.spillBook) : none;
      fillsF64[i * 3 + 1] = fill.units;
    }
    rustBinaryFillViews.set(binaryFills, {
      fillsU32,
      fillsF64,
      books,
      states: [],
      supSetTable: [],
    });
    rustBinaryReceiptOrderIndices.set(binaryFills, Uint32Array.of(none, 0, 1));
    const expected = wideEconomyLaneShortage({ ...input, fills: objectFills });
    expect(expected).toEqual({ "food|state:NY": 0, "food|world": 0.25 });
    expect(wideEconomyLaneShortage({ ...input, fills: binaryFills })).toEqual(expected);
  });

  it("counts what the wider economy filled as unmet, and leaves its own buyer out", () => {
    const shortage = wideEconomyLaneShortage({
      outcomes: [
        {
          accountId: "bank",
          commodity: "advertising",
          book: "world",
          requestedUnits: 100,
          deliveredUnits: 90,
        },
        {
          accountId: "wide:US",
          commodity: "advertising",
          book: "world",
          requestedUnits: 50,
          deliveredUnits: 50,
        },
      ],
      orders: [{ id: "o", commodity: "advertising", book: "world" }],
      fills: [
        { orderId: "o", units: 20, spillBook: "wide:world" },
        { orderId: "o", units: 70 },
      ],
      isWideAccount: (id) => id.startsWith("wide:"),
      laneKey: laneKeyOf,
    });
    // 100 asked, 90 received, 20 of it from the wider economy: real unmet 30%.
    expect(shortage["advertising|world"]).toBeCloseTo(0.3, 9);
  });

  it("subtracts fallback fills before capping credited first-choice delivery", () => {
    const shortage = wideEconomyLaneShortage({
      outcomes: [
        {
          accountId: "hh",
          commodity: "food",
          book: "world",
          requestedUnits: 30,
          deliveredUnits: 30,
          spilloverRequestedUnits: 20,
          spilloverOrderId: "o",
        },
      ],
      orders: [{ id: "o", commodity: "food", book: "world" }],
      fills: [
        { orderId: "o", units: 20, spillBook: "wide:world" },
        { orderId: "o", units: 10 },
      ],
      isWideAccount: (id) => id.startsWith("wide:"),
      laneKey: laneKeyOf,
    });
    expect(shortage["food|world"]).toBe(0);
  });

  it("excludes spillover units from lane shortage and surplus real-short checks", () => {
    const shortage = wideEconomyLaneShortage({
      outcomes: [
        {
          accountId: "hh",
          commodity: "food",
          book: "world",
          requestedUnits: 150,
          deliveredUnits: 105,
          spilloverRequestedUnits: 50,
        },
      ],
      orders: [],
      fills: [],
      isWideAccount: (id) => id.startsWith("wide:"),
      laneKey: laneKeyOf,
    });
    expect(shortage["food|world"]).toBe(0);

    const surplus = wideEconomyLaneSurplus({
      products: [{ commodity: "food", book: "world", producedUnits: 100, soldUnits: 60 }],
      outcomes: [
        {
          accountId: "hh",
          commodity: "food",
          book: "world",
          requestedUnits: 120,
          deliveredUnits: 60,
          spilloverRequestedUnits: 60,
        },
      ],
      isWideAccount: (id) => id.startsWith("wide:"),
      laneKey: laneKeyOf,
    });
    expect(surplus["food|world"]).toBeCloseTo(0.4, 9);
  });

  it("caps credited first-choice deliveries per order so one household's substitution cannot hide another's shortage", () => {
    const shortage = wideEconomyLaneShortage({
      outcomes: [
        // Household A: 20 units bought purely via spillover (0 first-choice demand).
        {
          accountId: "hh:a",
          commodity: "food",
          book: "world",
          requestedUnits: 20,
          deliveredUnits: 20,
          spilloverRequestedUnits: 20,
        },
        // Household B: 30 first-choice units requested, only 10 delivered (20 unfilled).
        {
          accountId: "hh:b",
          commodity: "food",
          book: "world",
          requestedUnits: 30,
          deliveredUnits: 10,
          spilloverRequestedUnits: 0,
        },
      ],
      orders: [],
      fills: [],
      isWideAccount: (id) => id.startsWith("wide:"),
      laneKey: laneKeyOf,
    });
    expect(shortage["food|world"]).toBeCloseTo(20 / 30, 9);
  });
});

describe("the buyer on oversupplied lanes", () => {
  const WIDE = "wide-us";
  const lane = laneKeyOf("steel", "world");

  it("reads only new output: sales and own-site deliveries count first, old stock never", () => {
    const surplus = wideEconomyLaneSurplus({
      products: [
        // Made 100, sold 50 and handed 20 to its own sites; it also offered old stock.
        {
          commodity: "steel",
          book: "world",
          producedUnits: 100,
          soldUnits: 50,
          internalDeliveredUnits: 20,
        },
        // Sold all it made plus some stock: never more than fully taken.
        { commodity: "oil", book: "world", producedUnits: 10, soldUnits: 15 },
      ],
      outcomes: [
        // 10 of the steel sales went to the wider economy's own buyer: not real demand.
        { accountId: WIDE, commodity: "steel", book: "world", deliveredUnits: 10 },
        { accountId: "corp", commodity: "steel", book: "world", deliveredUnits: 40 },
      ],
      isWideAccount: (id) => id === WIDE,
      laneKey: laneKeyOf,
    });
    expect(surplus[lane]).toBeCloseTo(0.4, 9);
    expect(surplus[laneKeyOf("oil", "world")]).toBe(0);
  });

  it("never calls a lane oversupplied while its real buyers went short (output priced out)", () => {
    const surplus = wideEconomyLaneSurplus({
      products: [{ commodity: "steel", book: "world", producedUnits: 10, soldUnits: 0 }],
      outcomes: [
        {
          accountId: "public",
          commodity: "steel",
          book: "world",
          requestedUnits: 5,
          deliveredUnits: 1,
        },
      ],
      isWideAccount: (id) => id === WIDE,
      laneKey: laneKeyOf,
    });
    expect(surplus[lane]).toBe(0);
  });

  it("grows only after three oversupplied turns, toward 10% unsold, capped at 2.5x", () => {
    const turn = (u: number) => ({ [lane]: u });
    expect(wideEconomySurplusBoost([turn(0.3), turn(0.3)]).size).toBe(0);
    expect(wideEconomySurplusBoost([turn(0.3), turn(0.1), turn(0.3)]).size).toBe(0);
    // Smallest of the three, 0.3, less the 10% target: a 20% buyer over the base share.
    expect(wideEconomySurplusBoost([turn(0.35), turn(0.3), turn(0.4)]).get(lane)).toBeCloseTo(
      Math.min(WIDE_ECONOMY_MAX_SHARE, 0.2) / WIDE_ECONOMY_DEMAND_SHARE,
      9
    );
    expect(wideEconomySurplusBoost([turn(0.9), turn(0.9), turn(0.9)]).get(lane)).toBeCloseTo(
      0.25 / WIDE_ECONOMY_DEMAND_SHARE,
      9
    );
    // Just past the threshold: below the base share after the target, so no boost.
    expect(wideEconomySurplusBoost([turn(0.11), turn(0.11), turn(0.11)]).size).toBe(0);
  });

  it("scales the boosted lane's units and spend, and leaves other lanes alone", () => {
    const base = [
      {
        id: "a",
        accountId: WIDE,
        commodity: "steel",
        book: "world",
        units: 10,
        maximumUnitPrice: 5,
        maximumSpend: 50,
      },
      {
        id: "b",
        accountId: WIDE,
        commodity: "oil",
        book: "world",
        units: 4,
        maximumUnitPrice: 2,
        maximumSpend: 8,
      },
    ];
    const out = wideEconomyBoostedOrders(base, new Map([[lane, 2]]), laneKeyOf);
    expect(out[0]).toMatchObject({ units: 20, maximumSpend: 100, maximumUnitPrice: 5 });
    expect(out[1]).toBe(base[1]);
  });
});

import { expect, it } from "vitest";
import { productionOrderOutcomes } from "./productionOrderOutcomes";
import { fundedLedgerRows } from "./fundedLedgerRules";
import { bookPressure } from "./shortageGrowthRules";
import { wideEconomyLaneSurplus } from "./wideEconomyRules";
import { settleProducerMarket, type ProducerMarketResult, type PurchaseOrder } from "./rules";

it("matches cleared IDs across exclusions, public spillover and lower demand steps", () => {
  const base = {
    accountId: "gov",
    commodity: "iron",
    book: "world",
    stateId: "s",
    units: 10,
    maximumUnitPrice: 4,
  };
  const orders: PurchaseOrder[] = [
    { ...base, id: "public:iron" },
    { ...base, id: "excluded" },
    { ...base, id: "buyer", demandStep: 1 },
  ];
  const results: ProducerMarketResult["orders"] = ["buyer", "public:iron"].map((id) => ({
    id,
    requestedUnits: 10,
    deliveredUnits: 4,
    cost: 8,
  }));
  const spill = new Map(orders.map((o) => [o.id, 12]));
  const indexed = new Map(orders.map((o) => [o.id, o]));
  const expected = [
    { commodity: "iron", book: "world", accountId: "gov", requestedUnits: 4, deliveredUnits: 4 },
    {
      commodity: "iron",
      book: "world",
      accountId: "gov",
      stateId: "s",
      requestedUnits: 10,
      deliveredUnits: 4,
      spilloverRequestedUnits: 10,
      spilloverOrderId: "public:iron",
    },
  ];
  expect(productionOrderOutcomes(orders, results, spill)).toStrictEqual(expected);
  expect(productionOrderOutcomes(indexed, results, spill)).toStrictEqual(expected);
});

it("omits missing buyers without leaving holes or changing the receipt key order", () => {
  const base = {
    accountId: "local",
    commodity: "food",
    book: "north",
    stateId: "s",
    units: 7,
    maximumUnitPrice: 1,
  };
  const orders = ["public:food", "private"].map((id) => ({ ...base, id }));
  const results = ["absent", "private", "missing", "public:food"].map((id) => ({
    id,
    requestedUnits: 7,
    deliveredUnits: 4,
    cost: 4,
  }));
  const observations = productionOrderOutcomes(orders, results, new Map([["private", 2]]));
  expect(observations).toHaveLength(2);
  const identity = ["commodity", "book", "accountId"];
  const amounts = ["requestedUnits", "deliveredUnits"];
  expect(Object.keys(observations[0])).toEqual([
    ...identity,
    ...amounts,
    "spilloverRequestedUnits",
    "spilloverOrderId",
  ]);
  expect(observations[0].spilloverOrderId).toBe("private");
  expect(Object.keys(observations[1])).toEqual([...identity, "stateId", ...amounts]);
  expect(observations[1].stateId).toBe("s");
});

it("collapses quantityGroup reservation and fallback legs into one group-capped outcome", () => {
  const quantityGroup = { id: "plant:1:coal", maximumUnits: 100 };
  const base = {
    accountId: "corpA",
    commodity: "coal",
    book: "world",
    countryId: "US",
    maximumUnitPrice: 200,
    quantityGroup,
  };
  const orders: PurchaseOrder[] = [
    { ...base, id: "input:1:coal:reserve:0", units: 100, supplierOfferId: "offer:sub1" },
    { ...base, id: "input:1:coal:reserve:1", units: 100, supplierOfferId: "offer:sub2" },
    { ...base, id: "input:1:coal", units: 100 },
  ];
  const results: ProducerMarketResult["orders"] = [
    { id: "input:1:coal:reserve:0", requestedUnits: 100, deliveredUnits: 60, cost: 0 },
    { id: "input:1:coal:reserve:1", requestedUnits: 100, deliveredUnits: 40, cost: 0 },
    { id: "input:1:coal", requestedUnits: 100, deliveredUnits: 0, cost: 0 },
  ];

  const observations = productionOrderOutcomes(orders, results, new Map());
  expect(observations).toStrictEqual([
    {
      commodity: "coal",
      book: "world",
      accountId: "corpA",
      requestedUnits: 100,
      deliveredUnits: 100,
    },
  ]);
  expect(Object.keys(observations[0]!)).toEqual([
    "commodity",
    "book",
    "accountId",
    "requestedUnits",
    "deliveredUnits",
  ]);
});

it("reconciles settled outcomes, funded ledger, bookPressure, and surplus check with countryBooks.requested", () => {
  const quantityGroup = { id: "plant:tx:coal", maximumUnits: 100 };
  const orders: PurchaseOrder[] = [
    {
      id: "input:tx:coal:reserve:0",
      accountId: "buyer",
      commodity: "coal",
      book: "world",
      countryId: "US",
      units: 100,
      maximumUnitPrice: 150,
      supplierOfferId: "offer:1",
      priority: 1.5,
      quantityGroup,
    },
    {
      id: "input:tx:coal",
      accountId: "buyer",
      commodity: "coal",
      book: "world",
      countryId: "US",
      units: 100,
      maximumUnitPrice: 150,
      quantityGroup,
    },
  ];
  const market = settleProducerMarket({
    turn: 1,
    trackCountryBooks: true,
    accounts: [
      { id: "buyer", cash: 100_000 },
      { id: "seller1", cash: 0 },
      { id: "seller2", cash: 0 },
    ],
    offers: [
      {
        id: "offer:1",
        accountId: "seller1",
        commodity: "coal",
        book: "world",
        countryId: "US",
        units: 60,
        unitPrice: 100,
      },
      {
        id: "offer:2",
        accountId: "seller2",
        commodity: "coal",
        book: "world",
        countryId: "US",
        units: 90,
        unitPrice: 100,
      },
    ],
    orders,
  });

  const outcomes = productionOrderOutcomes(orders, market.orders, new Map());
  const usBook = market.countryBooks!.find((b) => b.countryId === "US" && b.commodity === "coal")!;
  const ledger = fundedLedgerRows({
    outcomes,
    products: market.offers.map((o) => ({
      producerId: o.id,
      commodity: "coal",
      book: "world",
      offeredUnits: o.offeredUnits,
    })),
    stateOfAccount: () => "TX",
    stateOfProducer: () => "TX",
    unitScale: 1,
  });

  // Raw book demand counts both legs (200), while requested and all outcome consumers see 100.
  expect(usBook.demand).toBe(200);
  expect(usBook.requested).toBe(100);
  expect(usBook.filled).toBe(100);
  expect(outcomes).toHaveLength(1);
  expect(outcomes[0]).toMatchObject({ requestedUnits: 100, deliveredUnits: 100 });
  expect(ledger[0]!.demand).toBe(usBook.requested);
  expect(ledger[0]!.supply).toBe(usBook.supply);
  expect(bookPressure(outcomes)).toEqual({ "coal|world": 1 });
  // With 150 offered and 100 requested (100 filled), 50 unsold units are a genuine surplus lane.
  const surplus = wideEconomyLaneSurplus({
    products: market.offers.map((o) => ({
      commodity: "coal",
      book: "world",
      producedUnits: o.offeredUnits,
      soldUnits: o.deliveredUnits,
    })),
    outcomes,
    isWideAccount: () => false,
    laneKey: (c, b) => `${c}|${b}`,
  });
  expect(surplus["coal|world"]).toBeCloseTo(50 / 150, 9);
});

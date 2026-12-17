import { expect, it } from "vitest";
import { productionOrderOutcomes } from "./productionOrderOutcomes";
import type { PurchaseOrder, ProducerMarketResult } from "./rules";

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

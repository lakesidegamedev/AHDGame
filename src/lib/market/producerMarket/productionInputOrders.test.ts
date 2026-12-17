import { describe, expect, it, vi } from "vitest";
import * as laneBooks from "./laneQuoteBook";
import { laneKeyOf } from "./laneKey";
import * as feasibility from "./productionFeasibilityRules";
import {
  inputOrderId,
  inputReservationId,
  buildProducerInputOrders,
} from "./productionInputOrders";
import { buildPlanningTables } from "./planningTables";
import type { ProductionPlan } from "./productionPlan";
import type { ProducerEconomyInput } from "./productionTypes";
import type { ProducerOffer, PurchaseOrder } from "./producerQuotes";

it("encodes input IDs exactly as JSON for printable ASCII and escaped strings", () => {
  const values = ["", "site 42_:?\x7f", '"', "\\", "end\n", "\r", "\x00", "\x1f", "鋼", "\ud800"];
  for (const id of values)
    for (const commodity of values)
      expect(inputOrderId(id, commodity)).toBe(JSON.stringify([id, "input", commodity]));
});

const output = (
  commodity: string,
  book: string,
  unitsPerOutput: number,
  policy: ProductionPlan["outputs"][number]["policy"]
) => ({ commodity, book, unitsPerOutput, policy, referenceUnitPrice: 8, storable: true });

const recipe = (commodity: string, book: string, unitsPerOutput: number) => ({
  commodity,
  book,
  unitsPerOutput,
  maximumUnitPrice: 5,
});

const plan = (id: string, changes: Partial<ProductionPlan>): ProductionPlan => ({
  id,
  accountId: "company",
  capacityUnits: 8,
  activeFraction: 1,
  outputMultiplier: 1,
  inputs: [],
  outputs: [],
  inputStock: [],
  outputStock: [],
  labourCost: 1,
  otherOperatingCost: 1,
  labourRecipientAccountId: "workers",
  operatingRecipientAccountId: "services",
  ...changes,
});

const supplier: ProducerOffer = {
  id: "iron-supplier",
  accountId: "supplier",
  commodity: "iron",
  book: "world",
  units: 4,
  unitPrice: 4,
};

const outsideBuyer: PurchaseOrder = {
  id: "outside-buyer",
  accountId: "buyer",
  commodity: "chemicals",
  book: "world",
  units: 7,
  maximumUnitPrice: 4.5,
};

function setup(
  plans: ProductionPlan[],
  maximum: number,
  priority?: number,
  eligibleOffersByOrder?: ProducerEconomyInput["eligibleOffersByOrder"]
) {
  const externalOffers = [supplier];
  const externalOrders = [outsideBuyer];
  const accounts = ["company", "supplier", "buyer"].map((id) => ({ id, cash: 100 }));
  const input: ProducerEconomyInput = {
    turn: 1,
    producers: plans,
    accounts,
    externalOffers,
    externalOrders,
    eligibleOffersByOrder,
    inputReservations: [
      {
        id: "contract",
        producerId: "maker",
        commodity: "iron",
        supplierOfferId: supplier.id,
        ...(priority !== undefined ? { priority } : {}),
        units: 1.5,
        unitPrice: 3,
      },
    ],
    askBuyerTieBreak: true,
    askCompetitorsMatch: true,
    resilientProfitability: true,
    stockCoverTurns: 4,
  };
  const plannedById = new Map(plans.map((p) => [p.id, maximum]));
  const orders = [...externalOrders];
  const offers = [...externalOffers];
  const result = buildProducerInputOrders({
    plans,
    plannedById,
    input,
    countryOfProducer: () => "US",
    orders,
    cash: new Map(accounts.map((a) => [a.id, a.cash])),
    inputCredit: {},
    offers,
  });
  return { ...result, plannedById, orders, offers };
}

describe("production input order stock indexes", () => {
  it("counts the public bid once and only excludes demand on lanes the buyer sells", () => {
    const books = vi.spyOn(laneBooks, "compileLaneQuoteBooks");
    try {
      const manual = { kind: "manual", unitPrice: 5 } as const;
      const maker = plan("maker", {
        inputs: [recipe("iron", "world", 1), recipe("coal", "world", 1)],
        inputStock: [{ commodity: "coal", units: 2, value: 0 }],
        outputs: [output("chemicals", "world", 1, manual)],
      });
      const mine = plan("mine", {
        outputs: [output("iron", "world", 1, manual), output("coal", "local", 1, manual)],
      });
      const { orders } = setup([maker, mine], 2);
      const [demand] = books.mock.calls[0];
      const iron = demand.get(laneKeyOf("iron", "world"))!;
      const bid = orders.find((o) => o.id === inputOrderId("maker", "iron"))!;
      expect(orders.some((o) => o.supplierOfferId === supplier.id)).toBe(true);
      expect(bid.units).toBeGreaterThan(0);
      expect([...iron.levels]).toEqual([[5, bid.units]]);
      expect(iron.owners.get("company")?.get(5)).toBe(bid.units);
      expect(demand.get(laneKeyOf("coal", "world"))?.owners.size).toBe(0);
      expect(demand.get(laneKeyOf("chemicals", "world"))?.levels.get(4.5)).toBe(7);
    } finally {
      books.mockRestore();
    }
  });

  it("keeps empty stocks independent of repeated balances in the same lane", () => {
    const steel = output("steel", "world", 1, { kind: "manual", unitPrice: 5 });
    const empty = { commodity: "iron", units: 0, value: 0 };
    const unsold = { commodity: "steel", book: "world", units: 0 };
    const common = { inputs: [recipe("iron", "world", 1)], outputs: [steel] };
    const maker = plan("maker", { ...common, inputStock: [empty], outputStock: [unsold] });
    const second = plan("next", {
      ...common,
      inputStock: [empty, { ...empty, units: 1 }, empty, { ...empty, units: 2 }],
      outputStock: [unsold, { ...unsold, units: 4 }, unsold],
    });
    const actual = setup([maker, second], 8);
    const expected = setup(
      [
        plan("maker", common),
        plan("next", {
          ...common,
          inputStock: [{ ...empty, units: 3 }],
          outputStock: [{ ...unsold, units: 4 }],
        }),
      ],
      8
    );
    expect(actual.orders).toEqual(expected.orders);
    expect(actual.offers).toEqual(expected.offers);
    expect(actual.plannedById).toEqual(expected.plannedById);
    expect(maker.inputStock).toEqual([empty]);
    expect(maker.outputStock).toEqual([unsold]);
  });

  it("keeps unique stock and priority breaks in order before the next plant", () => {
    const solve = vi.spyOn(feasibility, "feasibleProductionSparse");
    try {
      const maker = plan("maker", {
        inputs: [
          recipe("iron", "world", 1),
          recipe("coal", "world", 1),
          recipe("water", "world", 1),
        ],
        inputStock: [
          { commodity: "iron", units: 2, value: 0 },
          { commodity: "coal", units: 4, value: 0 },
          { commodity: "water", units: 4, value: 0 },
        ],
        outputs: [output("steel", "world", 1, { kind: "manual", unitPrice: 5 })],
      });
      const next = plan("next", {
        outputs: [output("food", "world", 1, { kind: "manual", unitPrice: 6 })],
      });
      const { plannedById } = setup([maker, next], 8, 2);
      expect(solve.mock.calls[0][0].activities).toEqual([
        { id: '["maker",0]', value: 16 * 1.0001 },
        { id: '["maker",1]', value: 12 * 1.0001 },
        { id: '["maker",2]', value: 4 },
        { id: '["maker",3]', value: 32 },
        { id: '["next",0]', value: 64 },
      ]);
      expect(plannedById.get("maker")).toBeCloseTo(4);
      expect(plannedById.get("next")).toBeCloseTo(8);
    } finally {
      solve.mockRestore();
    }
  });

  it("keeps escaped input IDs and book-specific stock separate across sites", () => {
    const commodity = 'steel"\\鋼';
    const maker = plan("maker", { inputs: [recipe("iron", "world", 1)] });
    const sites = ["world", "country:US", "world"].map((book, index) =>
      plan(`site\n"${index}`, {
        inputs: [recipe(commodity, book, 1)],
        outputs: [output(commodity, book, 1, { kind: "manual", unitPrice: 5 })],
        outputStock: [
          { commodity, book: "world", units: 7 },
          { commodity, book: "country:US", units: 3 },
        ],
      })
    );
    const { orders, offers, plannedById } = setup([maker, ...sites], 2);
    for (const site of sites) {
      const id = JSON.stringify([site.id, "input", commodity]);
      const book = site.inputs[0].book;
      expect(orders.find((order) => order.id === id)?.book).toBe(book);
      const offer = offers.find((row) => row.id === JSON.stringify([site.id, "output", commodity]));
      expect(offer?.units).toBe((book === "world" ? 7 : 3) + plannedById.get(site.id)!);
    }
  });

  it("preserves JSON output offer IDs for ASCII and escaped recipe names", () => {
    const maker = plan("maker", { inputs: [recipe("iron", "world", 1)] });
    const producer = plan('site "β"\n', {
      outputs: ["steel", 'steel"\\'].map((commodity) =>
        output(commodity, "world", 1, { kind: "manual", unitPrice: 5 })
      ),
    });
    expect(
      setup([maker, producer], 2)
        .offers.slice(1)
        .map(({ id }) => id)
    ).toEqual(
      producer.outputs.map(({ commodity }) => JSON.stringify([producer.id, "output", commodity]))
    );
  });

  it("matches linear stock sums for offers, feasible runs and retried input orders", () => {
    let seed = 0x134c2208;
    const pick = <T>(values: readonly T[]): T => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return values[Math.floor((seed / 2 ** 32) * values.length)];
    };
    for (let trial = 0; trial < 60; trial++) {
      const units = () => pick([0, 0.1, 0.2, 1 / 3, 0.75, 2, 4]);
      const stock = Array.from({ length: 8 }, () => ({
        commodity: pick(["chemicals", "steel", "decoy"]),
        book: pick(["world", "state:CA", "state:NY"]),
        units: units(),
      }));
      const maker = plan("maker", {
        inputs: [recipe("iron", "world", 1)],
        inputStock: Array.from({ length: 5 }, () => ({
          commodity: "iron",
          units: units(),
          value: 0,
        })),
        outputs: [
          output("chemicals", "world", 1, { kind: "automatic", targetMarkup: 0.1 }),
          output("steel", "state:CA", 0, { kind: "manual", unitPrice: 5 }),
        ],
        outputStock: stock,
        recentSoldUnits: 1,
      });
      const sister = plan("sister", {
        outputs: [output("chemicals", "world", 0.25, { kind: "automatic", targetMarkup: 0 })],
        outputStock: [{ commodity: "chemicals", book: "world", units: 0.1 }],
      });
      const receiver = plan("receiver", {
        inputs: [recipe("chemicals", "world", 1)],
        outputs: [output("goods", "world", 1, { kind: "manual", unitPrice: 9 })],
      });
      const maximum = pick([0, 1, 4.75, 8, 12]);
      const before = setup([maker, sister, receiver], maximum);
      const inputUnits = maker.inputStock.reduce((sum, lot) => sum + lot.units, 0);
      const collapsed = maker.outputs.map(({ commodity, book }) => ({
        commodity,
        book,
        units: stock
          .filter((lot) => lot.commodity === commodity && lot.book === book)
          .reduce((sum, lot) => sum + lot.units, 0),
      }));
      const normalized = setup(
        [
          {
            ...maker,
            inputStock: [{ commodity: "iron", units: inputUnits, value: 0 }],
            outputStock: collapsed,
          },
          sister,
          receiver,
        ],
        maximum
      );
      expect(before.proposedById).toStrictEqual(normalized.proposedById);
      expect(before.offers).toStrictEqual(normalized.offers);
      expect(before.orders).toStrictEqual(normalized.orders);
      expect(before.inputOrderRows).toStrictEqual(normalized.inputOrderRows);
      expect(before.askBrackets).toStrictEqual(normalized.askBrackets);
      for (const [i, stock] of collapsed.entries()) {
        const offer = before.offers.find(
          (o) => o.id === JSON.stringify([maker.id, "output", stock.commodity])
        );
        expect(offer?.units).toBe(
          stock.units + before.proposedById.get(maker.id)! * maker.outputs[i].unitsPerOutput
        );
      }

      const retriedUnits = before.plannedById.get(maker.id)! / 2;
      before.plannedById.set(maker.id, retriedUnits);
      normalized.plannedById.set(maker.id, retriedUnits);
      const retriedOrders = before.inputOrders();
      expect(retriedOrders).toStrictEqual(normalized.inputOrders());
      const id = inputOrderId(maker.id, "iron");
      const reservedId = inputReservationId(id, "contract");
      const shortfall = Math.max(0, retriedUnits - inputUnits);
      expect(before.orderIdsForInput(maker.id, "iron")).toEqual([id, reservedId]);
      expect(retriedOrders.find((o) => o.id === id)?.units).toBe(shortfall);
      expect(retriedOrders.find((o) => o.id === reservedId)?.units).toBe(Math.min(1.5, shortfall));
    }
  });

  it("reuses recipe data across plans and resolves reserved and inactive inputs in order", () => {
    const plans = [
      plan("empty", {}),
      plan("maker", {
        inputs: [
          recipe("iron", "world", 19),
          recipe("unused", "world", 0),
          recipe("steel", "world", 1),
        ],
      }),
      plan("last", { inputs: [recipe("wood", "world", 3)] }),
      plan("tail", {}),
    ];
    const orders = setup(plans, 2);
    const input = {
      plans,
      physicalMaximum: new Map(plans.map((p) => [p.id, 2])),
      buildOrderIdsForInput: orders.orderIdsForInput,
      consumerOrders: [],
      storeSites: [],
      storeCapacityByState: new Map<string, number>(),
    };
    const tables = buildPlanningTables({
      ...input,
      plannedById: new Map(orders.plannedById),
      planningRows: orders.planningRows,
    });
    const rebuilt = buildPlanningTables({
      ...input,
      plannedById: new Map(orders.plannedById),
      inputOrderRows: orders.inputOrderRows,
    });
    const [iron, inactive, steel, wood] = orders.inputOrderRows;
    expect(tables.planPlanningInputs[1][0]).toBe(iron);
    expect(tables.planningInputs[1]).toEqual([iron, steel]);
    expect(
      [iron, inactive, steel, wood].map((r) => [r.orderIndexOffset, r.inputShare, r.minor])
    ).toEqual([
      [0, 0.95, false],
      [2, 0, false],
      [3, 0.05, true],
      [4, 1, false],
    ]);
    const ids = [
      wood.orderIds[0],
      iron.orderIds[1],
      inactive.orderIds[0],
      steel.orderIds[0],
      iron.orderIds[0],
    ];
    const resolve = (id: string) => ids.indexOf(id);
    tables.resolveOrderIndices(resolve);
    rebuilt.resolveOrderIndices(resolve);
    expect([...tables.orderIndexData]).toEqual([4, 1, 2, 3, 0]);
    expect(tables.orderIndexData).toEqual(rebuilt.orderIndexData);
    expect(tables.planningInputs).toMatchObject(rebuilt.planningInputs);
    expect(tables.planPlanningInputs).toMatchObject(rebuilt.planPlanningInputs);
  });

  it.each([false, true])("preserves receipt key order with internal pricing %s", (priced) => {
    const maker = plan("maker", { stateId: "NY", inputs: [recipe("iron", "world", 1)] });
    const sibling = plan("second", {
      internalTransferPricing: { mode: priced ? "cost" : "free" },
    });
    const { orders } = setup([maker, sibling], 2);
    const [opening, contract] = orders.slice(-2);
    const common = [
      "id",
      ...(priced ? ["internalAccountingSiteId"] : []),
      "accountId",
      "commodity",
      "book",
      "units",
      "maximumUnitPrice",
      "priority",
      "fairShare",
      "eligibleOfferIds",
      "countryId",
      "stateId",
    ];
    expect(Object.keys(opening)).toEqual([...common, "quantityGroup"]);
    expect(Object.keys(contract)).toEqual([
      ...common,
      "contractUnitPrice",
      "supplierOfferId",
      "quantityGroup",
    ]);
    for (const order of [opening, contract])
      expect(order.internalAccountingSiteId).toBe(priced ? "maker" : undefined);
  });

  it("keeps a contract-specific supplier list separate from the public bid", () => {
    const maker = plan("maker", { inputs: [recipe("iron", "world", 1)] });
    const bid = inputOrderId(maker.id, "iron");
    const contract = inputReservationId(bid, "contract");
    const publicSellers = [supplier.id];
    const { orders } = setup([maker], 2, 3, { [bid]: publicSellers, [contract]: [] });
    expect(orders.at(-2)).toMatchObject({ id: bid, eligibleOfferIds: publicSellers, priority: 1 });
    expect(orders.at(-1)).toMatchObject({ id: contract, eligibleOfferIds: [], priority: 3 });
    const fallback = setup([maker], 2, 3, { [bid]: publicSellers });
    expect(fallback.orders.at(-1)?.eligibleOfferIds).toBe(publicSellers);
  });

  it("shares order IDs and keeps the original reservation limit across trials", () => {
    const maker = plan("maker", { inputs: [recipe("iron", "world", 1)] });
    const result = setup([maker], 2);
    const ids = result.orderIdsForInput(maker.id, "iron");
    expect(result.inputOrderRows[0].orderIds).toBe(ids);
    const opening = result.orders.slice(-2);
    const group = opening[0].quantityGroup!;
    const original = group.maximumUnits;
    expect(opening[1].quantityGroup).toBe(group);
    expect(opening[1].units).toBe(Math.min(1.5, original));
    for (const units of [0, 0.75, 2]) {
      result.plannedById.set(maker.id, units);
      const orders = result.inputOrders();
      expect(orders[1].units).toBe(Math.min(1.5, units));
      const reserved = result.planningRows.rows[0][0].reserved![0];
      expect(reserved.baseReservedOrder.id).toBe(ids[1]);
      expect(reserved.reservation.units).toBe(1.5);
      expect(orders[0].quantityGroup).toBe(orders[1].quantityGroup);
      expect(orders[0].quantityGroup).not.toBe(group);
      expect(opening[0].units).toBe(original);
      expect(opening[1].units).toBe(Math.min(1.5, original));
      expect(group.maximumUnits).toBe(original);
    }
  });

  it("reuses unchanged routed groups only for the first trial and rebuilds changed shortfalls", () => {
    const maker = plan("maker", { inputs: [recipe("iron", "world", 1)] });
    const result = setup([maker], 2);
    const seed = result.inputOrders();
    seed[0].fallbackOfferIds = ["fallback"];
    const first = result.inputOrders(seed);
    expect(first[0]).toBe(seed[0]);
    expect(first[1]).toBe(seed[1]);
    const oldLimit = seed[0].quantityGroup!.maximumUnits;
    const updated = oldLimit === 0 ? 2 : 0;
    result.plannedById.set(maker.id, updated);
    const changed = result.inputOrders(seed);
    expect(changed).toStrictEqual(result.inputOrders());
    expect(changed[0].quantityGroup).toBe(changed[1].quantityGroup);
    expect(changed[1].units).toBe(Math.min(1.5, updated));
    expect(seed[0].quantityGroup!.maximumUnits).toBe(oldLimit);
    expect(result.inputOrders()[0]).not.toBe(changed[0]);
  });

  it("appends more than 150,000 input orders without overflowing the JS argument stack", () => {
    const maker = plan("maker", { inputs: [recipe("iron", "world", 1)] });
    const count = 150_000;
    const inputReservations = Array.from({ length: count }, (_, index) => ({
      id: `res-${index}`,
      producerId: maker.id,
      commodity: "iron",
      supplierOfferId: supplier.id,
      units: 0.001,
      unitPrice: 3,
    }));
    const input: ProducerEconomyInput = {
      turn: 1,
      producers: [maker],
      accounts: [
        { id: "company", cash: 100 },
        { id: "supplier", cash: 100 },
      ],
      externalOffers: [supplier],
      externalOrders: [],
      inputReservations,
    };
    const orders: PurchaseOrder[] = [];
    const offers: ProducerOffer[] = [supplier];
    const result = buildProducerInputOrders({
      plans: [maker],
      plannedById: new Map([[maker.id, 8]]),
      input,
      countryOfProducer: () => "US",
      orders,
      cash: new Map([
        ["company", 100],
        ["supplier", 100],
      ]),
      inputCredit: {},
      offers,
    });
    expect(orders.length).toBe(count + 1);
    const row = result.inputOrderRows[0];
    expect(row.orderIds).toHaveLength(count + 1);
    expect(row.orderIds[0]).toBe(orders[0].id);
    expect(row.reserved).toHaveLength(count);
    for (const index of [0, 1, count / 2, count - 1]) {
      expect(row.orderIds[index + 1]).toBe(orders[index + 1].id);
      expect(row.reserved![index].reservation).toBe(inputReservations[index]);
      expect(row.reserved![index].baseReservedOrder).toBe(orders[index + 1]);
    }
  });
});

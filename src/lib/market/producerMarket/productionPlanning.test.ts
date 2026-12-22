import { describe, expect, it, vi } from "vitest";
import * as planningTables from "./planningTables";
import { makeDoOutput } from "./makeDoRules";
import { listStageTiming, recordPlanningPass, type StageTimings } from "./stageTimings";
import { advanceProducerEconomy, type ProductionPlan } from "./production";

import { buildProducerInputOrders, inputOrderId, outputOfferId } from "./productionInputOrders";
import type { ProducerOffer } from "./rules";

function request() {
  const common = {
    capacityUnits: 100,
    activeFraction: 1,
    outputMultiplier: 1,
    labourCost: 0,
    otherOperatingCost: 0,
    labourRecipientAccountId: "households",
    operatingRecipientAccountId: "households",
    inputStock: [],
    outputStock: [],
  };
  const output = (commodity: string) => [
    {
      commodity,
      book: "world",
      unitsPerOutput: 1,
      policy: { kind: "manual" as const, unitPrice: 1 },
      referenceUnitPrice: 1,
      storable: true,
    },
  ];
  const producers: ProductionPlan[] = [
    {
      ...common,
      id: "factory",
      accountId: "factory",
      inputs: [{ commodity: "energy", book: "world", unitsPerOutput: 1, maximumUnitPrice: 1 }],
      outputs: output("goods"),
    },
    { ...common, id: "power", accountId: "power", inputs: [], outputs: output("energy") },
  ];
  return {
    turn: 1,
    maximumPlanningPasses: 64,
    producers,
    accounts: ["factory", "power", "households"].map((id) => ({ id, cash: 1000 })),
    externalOrders: [
      {
        id: "priority-buyer",
        accountId: "households",
        commodity: "energy",
        book: "world",
        units: 100,
        maximumUnitPrice: 1,
        priority: 2,
      },
    ],
  };
}

it("prices a factory using eligible supply from a later site in the same company", () => {
  const opening = request();
  const [factory, power] = opening.producers;
  power.accountId = factory.accountId;
  factory.inputs[0].maximumUnitPrice = 2;
  factory.outputs[0].policy = { kind: "automatic", targetMarkup: 0 };
  const price = (allowed: string[], override?: string[]) => {
    const offers: ProducerOffer[] = [];
    buildProducerInputOrders({
      plans: opening.producers,
      plannedById: new Map(opening.producers.map((p) => [p.id, p.capacityUnits])),
      input: {
        ...opening,
        ownSitesFirst: true,
        clearingPriceByLane: { "energy|world": 2 },
        inputRoutes: new Map([[factory.id, new Map([["energy", allowed]])]]),
        eligibleOffersByOrder: override
          ? { [inputOrderId(factory.id, "energy")]: override }
          : undefined,
      },
      cash: new Map(opening.accounts.map((a) => [a.id, a.cash])),
      inputCredit: {},
      orders: [],
      offers,
      countryOfProducer: undefined,
    });
    return offers.find((o) => o.commodity === "goods")!.unitPrice;
  };
  expect(price([outputOfferId(power.id, "energy")])).toBe(1);
  expect(price([])).toBe(2);
  expect(price([outputOfferId(power.id, "energy")], [])).toBe(2);
  expect(price([], [outputOfferId(power.id, "energy")])).toBe(1);
});

describe("internal demand after clearing", () => {
  it("shares orders by output capacity and excludes each supplier's own request", () => {
    const input = request();
    const [factory, power] = input.producers;
    const small = {
      ...power,
      accountId: factory.accountId,
      inputs: [{ ...factory.inputs[0], unitsPerOutput: 0.25 }],
    };
    const large = { ...power, id: "large", accountId: factory.accountId, capacityUnits: 200 };
    const result = advanceProducerEconomy({
      ...input,
      ownSitesFirst: true,
      producers: [factory, small, large],
      externalOrders: [],
    });
    const product = (id: string) => result.producers.find((p) => p.id === id)!.products[0];
    // The factory asks for 100 and the smaller supplier asks for 25.
    expect(product(small.id).ownSiteDemandUnits).toBeCloseTo(100 / 3);
    expect(product(large.id).ownSiteDemandUnits).toBeCloseTo((125 * 2) / 3);
    expect(product(factory.id).ownSiteDemandUnits).toBeUndefined();
  });
});

describe("production planning execution limits", () => {
  it("checks a whole-operation deadline inside final clearing too", () => {
    const input = request();
    input.producers = input.producers.filter((p) => p.id === "power");
    let planningFinished = false;
    expect(() =>
      advanceProducerEconomy(input, {
        elapsedMs: () => {
          planningFinished = true;
          return 0;
        },
        maximumElapsedMs: 30_000,
        checkBudget: () => {
          if (planningFinished) throw new Error("deadline");
        },
      })
    ).toThrow("deadline");
  });
  it("finishes early when every site and the credit allocation stop changing", () => {
    const elapsedMs = vi.fn(() => 0);
    const result = advanceProducerEconomy(request(), { elapsedMs, maximumElapsedMs: 30_000 });
    expect(result.planning).toMatchObject({
      passes: 2,
      converged: true,
      stopReason: "converged",
      siteChanges: [],
    });
    expect(elapsedMs).toHaveBeenCalledTimes(2);
  });

  it("converges when one site's clearing target oscillates across a shortage threshold", () => {
    const input = request();
    const [factory] = input.producers;
    factory.inputStock = [{ commodity: "energy", units: 90, value: 90 }];
    input.producers = [factory];
    input.externalOrders = [];
    // The pre-pass can see this supply, but the bid cannot buy it in clearing.
    const externalOffers = [
      {
        id: "premium-energy",
        accountId: "power",
        commodity: "energy",
        book: "world",
        units: 10,
        unitPrice: 2,
      },
    ];
    const targets = vi
      .spyOn(planningTables, "planningMakeDoOutput")
      .mockImplementation((plan, previous, [energy], deliveredOf) => {
        const have =
          energy.stock +
          energy.orderIds.reduce(
            (sum, id, index) =>
              sum + (deliveredOf(id, energy.orderIndexData[energy.orderIndexOffset + index]) ?? 0),
            0
          );
        const fill = Math.min(1, have / (previous * energy.unitsPerOutput));
        return fill > 90 / 99.328 ? plan : plan * 0.9916;
      });
    try {
      const { planning } = advanceProducerEconomy({ ...input, externalOffers });
      expect(planning).toMatchObject({
        passes: 5,
        converged: true,
        stopReason: "converged",
        siteChanges: [],
      });
      expect(targets.mock.results.map(({ value }) => value)).toEqual([
        99.16, 100, 99.16, 100, 99.16,
      ]);
    } finally {
      targets.mockRestore();
    }
  });

  it("completes clearing at a runtime cutoff and can replay the actual pass count without a clock", () => {
    const result = advanceProducerEconomy(request(), {
      elapsedMs: () => 30_000,
      maximumElapsedMs: 30_000,
    });
    expect(result.planning).toMatchObject({
      passes: 1,
      converged: false,
      stopReason: "runtime_limit",
    });
    expect(result.planning?.siteChanges).toEqual([
      expect.objectContaining({ producerId: "factory", previousUnits: 100, plannedUnits: 0 }),
    ]);
    expect(result.producers.find((p) => p.id === "factory")?.producedUnits).toBe(0);
    expect(
      result.tradeReceipt.offers
        .filter((o) => o.commodity === "goods")
        .reduce((n, o) => n + o.units, 0)
    ).toBe(0);
    expect(result.accounts.reduce((n, a) => n + a.cash, 0)).toBe(3000);
    const { planning: _limitedPlanning, ...limited } = result;
    const { planning: replayPlanning, ...replayed } = advanceProducerEconomy({
      ...request(),
      maximumPlanningPasses: result.planning!.passes,
    });
    expect(replayed).toEqual(limited);
    expect(replayPlanning?.stopReason).toBe("pass_limit");
  });

  it("does not confuse an expired budget with a converged market", () => {
    const input = request();
    input.producers = input.producers.filter((p) => p.id === "power");
    const result = advanceProducerEconomy(input, { elapsedMs: () => 100, maximumElapsedMs: 0 });
    expect(result.planning).toMatchObject({ passes: 1, converged: true, stopReason: "converged" });
  });

  it("rejects invalid clocks and budgets instead of silently removing the ceiling", () => {
    expect(() =>
      advanceProducerEconomy(request(), { elapsedMs: () => NaN, maximumElapsedMs: 1 })
    ).toThrow("elapsed time");
    expect(() =>
      advanceProducerEconomy(request(), { elapsedMs: () => 0, maximumElapsedMs: -1 })
    ).toThrow("runtime budget");
  });
});

describe("excluded buyers", () => {
  it("clears nothing for an account kept out of buying, so it cannot spend past its cash", () => {
    const delivered = (result: ReturnType<typeof advanceProducerEconomy>) =>
      result.orderOutcomes
        .filter((o) => o.accountId === "households")
        .reduce((sum, o) => sum + o.deliveredUnits, 0);
    expect(delivered(advanceProducerEconomy(request()))).toBeGreaterThan(0);
    const isolated = advanceProducerEconomy({
      ...request(),
      excludedBuyerAccounts: ["households"],
    });
    expect(delivered(isolated)).toBe(0);
    const change = isolated.cashChanges?.find((c) => c.accountId === "households")?.change ?? 0;
    expect(change).toBeGreaterThanOrEqual(0);
  });

  it("clears nothing and still builds operating results when an excluded buyer owns plants with inputs", () => {
    const isolated = advanceProducerEconomy({
      ...request(),
      excludedBuyerAccounts: ["factory"],
    });
    const delivered = isolated.orderOutcomes
      .filter((o) => o.accountId === "factory")
      .reduce((sum, o) => sum + o.deliveredUnits, 0);
    expect(delivered).toBe(0);
    const factoryResult = isolated.producers.find((p) => p.id === "factory");
    expect(factoryResult).toBeDefined();
    expect(factoryResult!.purchases).toBe(0);
    const change = isolated.cashChanges?.find((c) => c.accountId === "factory")?.change ?? 0;
    expect(change).toBeGreaterThanOrEqual(0);
  });

  it("bounds multi-plant sales-advance deferred bill transfers within Kahan cash at 1e9 scale", () => {
    const base = request();
    const plantCount = 19;
    const revenuePerPlant = 1e9 / 3;
    const producers: ProductionPlan[] = [
      ...Array.from({ length: plantCount }, (_, index) => ({
        id: `corp-plant-${index}`,
        accountId: "corp",
        capacityUnits: 1000,
        activeFraction: 1,
        outputMultiplier: 1,
        labourCost: 4e8 / 7,
        otherOperatingCost: 3e8 / 11,
        labourRecipientAccountId: "households",
        operatingRecipientAccountId: "households",
        expectedUnitRevenue: revenuePerPlant / 1000,
        inputStock: [],
        outputStock: [],
        inputs: [],
        outputs: [
          {
            commodity: "goods",
            book: "world",
            unitsPerOutput: 1,
            policy: { kind: "manual" as const, unitPrice: revenuePerPlant / 1000 },
            referenceUnitPrice: revenuePerPlant / 1000,
            storable: true,
          },
        ],
      })),
    ];
    const settled = advanceProducerEconomy({
      ...base,
      salesAdvanceAtClearing: true,
      producers,
      accounts: [
        { id: "corp", cash: 0 },
        { id: "households", cash: 1e12 },
      ],
      externalOrders: [
        {
          id: "buy-all-goods",
          accountId: "households",
          commodity: "goods",
          book: "world",
          units: plantCount * 1000,
          maximumUnitPrice: revenuePerPlant / 1000 + 1,
          priority: 1,
        },
      ],
    });
    const corp = settled.accounts.find((a) => a.id === "corp");
    expect(corp?.cash).toBeGreaterThanOrEqual(0);
  });
});

describe("planning pass timing", () => {
  it("retains the full pass count when listed timings are capped", () => {
    const timings: StageTimings = {};
    for (let pass = 1; pass <= 20; pass++) {
      recordPlanningPass(timings, pass);
      listStageTiming(timings, "planningPassMs", pass);
    }
    expect(timings.planningPasses).toBe(20);
    expect(timings.planningPassMs).toHaveLength(16);
  });
});

describe("compiled planning tables", () => {
  it("matches make-do output across input weights, minor shares, and fills", () => {
    const cases = [
      [{ units: 2, price: 4, stock: 50 }],
      [
        { units: 2, price: 10, stock: 80 },
        { units: 1, price: 0.1, stock: 0 },
        { units: 0, price: 100, stock: 0 },
      ],
      [
        { units: 1, price: 0, stock: 25 },
        { units: 3, price: 0, stock: 150 },
      ],
      [
        { units: 1, price: 5, stock: 0 },
        { units: 1, price: 5, stock: 50 },
        { units: 1, price: 5, stock: 100 },
      ],
    ];
    for (const rows of cases) {
      const p: ProductionPlan = {
        ...request().producers[0],
        inputs: rows.map((row, i) => ({
          commodity: `input${i}`,
          book: "world",
          unitsPerOutput: row.units,
          maximumUnitPrice: row.price,
        })),
        inputStock: rows.map((row, i) => ({
          commodity: `input${i}`,
          units: row.stock,
          value: row.stock * row.price,
        })),
      };
      const tables = planningTables.buildPlanningTables({
        plans: [p],
        plannedById: new Map([[p.id, 100]]),
        physicalMaximum: new Map([[p.id, 100]]),
        buildOrderIdsForInput: () => [],
        consumerOrders: [],
        storeSites: [],
        storeCapacityByState: new Map(),
      });
      const expected = makeDoOutput(
        100,
        rows.map((row) => ({
          unitsPerOutput: row.units,
          unitValue: row.price,
          fill: row.units > 0 ? Math.min(1, row.stock / (100 * row.units)) : 1,
        }))
      );
      const actual = planningTables.planningMakeDoOutput(
        tables.origPlan[0],
        tables.planned[0],
        tables.planningInputs[0],
        () => undefined
      );
      expect(actual).toBeCloseTo(expected, 12);
    }
  });
});

it("joins cached inputs by recipe when rows are reordered or missing", () => {
  const plan = request().producers[0];
  const inputs = ["energy", "steel", "glass"].map((commodity) => ({
    ...plan.inputs[0],
    commodity,
  }));
  const stock = [2, 3].map((units) => ({ commodity: "steel", units, value: units }));
  const tables = planningTables.buildPlanningTables({
    plans: [{ ...plan, inputs, inputStock: stock }],
    plannedById: new Map([[plan.id, 1]]),
    physicalMaximum: new Map([[plan.id, 1]]),
    buildOrderIdsForInput: (_id, commodity) => [commodity],
    inputOrderRows: [
      { planId: plan.id, commodity: "glass", stock: 9, orderIds: ["third"] },
      { planId: plan.id, commodity: "energy", stock: 7, orderIds: ["first"] },
    ],
    consumerOrders: [],
    storeSites: [],
    storeCapacityByState: new Map(),
  });
  expect(tables.planPlanningInputs[0].map((row) => [row.stock, row.orderIds])).toEqual([
    [7, ["first"]],
    [5, ["steel"]],
    [9, ["third"]],
  ]);
});

it("orders input slots exactly like buyers, keeping tied slots stable", () => {
  const order = (id: string, priority?: number, supplierOfferId?: string) => ({
    id,
    priority,
    supplierOfferId,
    units: 1,
    accountId: "buyer",
    commodity: "food",
    book: "world",
    maximumUnitPrice: 1,
  });
  const rows = [
    order("b"),
    order("a", 0),
    order("b", 0, "supplier"),
    order("z", 1.5),
    order("a", 0, "supplier"),
    order("b", 0),
    order("a", -1, "supplier"),
    order("b", 0, ""),
  ];
  const indices = planningTables.sortedInputOrderIndices(rows);
  expect(indices).toEqual([3, 4, 2, 1, 0, 5, 7, 6]);
  const buyers = [...rows].sort(planningTables.compareTrialOrders);
  indices.forEach((slot, index) => expect(rows[slot]).toBe(buyers[index]));
  expect(planningTables.sortedInputOrderIndices([])).toEqual([]);
});

it("tracks the original recipe slots through ties and the tail of a merge", () => {
  const order = (id: string, units: number) => ({
    id,
    units,
    accountId: "buyer",
    commodity: "food",
    book: "world",
    maximumUnitPrice: 1,
  });
  const buyers = [order("a", 1), order("b", 2)];
  const inputs = [order("d", 3), order("e", 4), order("c", 1)];
  const positions = new Int32Array(3).fill(-1);
  const merged = planningTables.mergeTrialOrders(buyers, inputs, (a, b) => a.units - b.units, {
    sortedIndices: [2, 0, 1],
    prepared: inputs,
    positions,
  });
  expect(merged.map((row) => row.id)).toEqual(["a", "c", "b", "d", "e"]);
  expect([...positions]).toEqual([3, 4, 1]);
});

it("restores routes by ID when a buyer was excluded and keeps the new quantity", () => {
  const other = {
    id: "b",
    accountId: "other",
    commodity: "food",
    book: "world",
    units: 2,
    maximumUnitPrice: 3,
  };
  const skipped = { ...other, id: "a", accountId: "excluded" };
  const routed = {
    ...other,
    units: 5,
    homeCountryFirst: true,
    eligibleOfferIds: ["seller"],
    fallbackOfferIds: ["backup"],
  };
  const merged = planningTables.mergeTrialOrders(
    [],
    [skipped, other],
    planningTables.compareTrialOrders,
    {
      sortedIndices: [0, 1],
      prepared: [routed],
      filtered: new Map([[other.id, routed]]),
      excludedBuyers: new Set(["excluded"]),
    }
  );
  expect(merged).toStrictEqual([{ ...routed, units: 2 }]);
  expect(merged[0]).toBe(other);
});

it("rebinds all recipe and reservation indices while ignoring zero requirements in make-do", () => {
  const plan = request().producers[0];
  const inputs = [0, 2].map((unitsPerOutput, i) => ({
    ...plan.inputs[0],
    commodity: String(i),
    unitsPerOutput,
  }));
  const tables = planningTables.buildPlanningTables({
    plans: [{ ...plan, inputs }],
    plannedById: new Map([[plan.id, 1]]),
    physicalMaximum: new Map([[plan.id, 1]]),
    buildOrderIdsForInput: (_id, commodity) => [commodity, commodity + "-reserved"],
    consumerOrders: [],
    storeSites: [],
    storeCapacityByState: new Map(),
  });
  const recipes = tables.planPlanningInputs[0];
  expect(recipes).toHaveLength(2);
  expect(tables.planningInputs[0]).toEqual([recipes[1]]);
  expect(recipes[1].inputShare).toBe(1);
  const merged = ["0", "0-reserved", "1", "1-reserved"].map((id) => ({ id }));
  tables.orderIndexData.set([0, 1, 3, -1]);
  const find = vi.fn((id: string) => merged.findIndex((row) => row.id === id));
  tables.resolveOrderIndices(find, merged);
  expect(find.mock.calls).toEqual([["1"], ["1-reserved"]]);
  expect([...tables.orderIndexData]).toEqual([0, 1, 2, 3]);
  tables.resolveOrderIndices((id) => ["0", "0-reserved", "1", "1-reserved"].indexOf(id));
  expect([...tables.orderIndexData]).toEqual([0, 1, 2, 3]);
  tables.resolveOrderIndices((id) =>
    new Map([
      ["1", 0],
      ["1-reserved", 2],
    ]).get(id)
  );
  expect([...tables.orderIndexData]).toEqual([-1, -1, 0, 2]);
  const delivered: number[] = [];
  planningTables.createPlanningSiteCache(tables).unchanged(0, 1, undefined, (_id, index) => {
    delivered.push(index);
    return 0;
  });
  expect(delivered).toEqual([0, 2]);
});

it("tracks missing delivery slots and switches back to lookup by ID after a rebuild", () => {
  const plan = request().producers[0];
  const tables = planningTables.buildPlanningTables({
    plans: [plan],
    plannedById: new Map([[plan.id, 10]]),
    physicalMaximum: new Map(),
    buildOrderIdsForInput: (_id, commodity) => [commodity],
    consumerOrders: [],
    storeSites: [],
    storeCapacityByState: new Map(),
  });
  const [row] = tables.planningInputs[0];
  const cache = planningTables.createPlanningSiteCache(tables);
  const lookup = vi.fn(() => 4);
  const delivered = Float64Array.of(4, 8);
  tables.resolveOrderIndices(() => 0);
  expect(cache.unchanged(0, 10, undefined, lookup, delivered)).toBe(false);
  cache.markStable(0);
  expect(cache.unchanged(0, 10, undefined, lookup, delivered)).toBe(true);
  tables.resolveOrderIndices(() => undefined);
  expect(cache.unchanged(0, 10, undefined, lookup, delivered)).toBe(false);
  const missing = planningTables.planningMakeDoOutput(10, 10, [row], lookup, delivered);
  expect(lookup).not.toHaveBeenCalled();
  expect(missing).toBe(planningTables.planningMakeDoOutput(10, 10, [row], () => undefined));
  cache.markStable(0);
  expect(cache.unchanged(0, 10, undefined, lookup)).toBe(false);
  expect(lookup).toHaveBeenCalledWith(row.orderIds[0], -1);
});

import { describe, expect, it } from "vitest";
import { computeClearingFactors, costPlusPriceFactor } from "../clearing";
import {
  COST_PLUS_MIN_UTILISATION,
  costPlusAsk,
  costPlusUnitCosts,
  fundedReceiptUnitCostByCommodity,
  hasFundedCostPlusReceipt,
  inputBasketCostIndex,
  recordCostPlusBasis,
} from "./rules";
import { computeInputsCost } from "@/lib/corporations/physicalPnl";
import { DEMAND_THROTTLE_FLOOR } from "@/lib/turn/corporation/rules/demandThrottle";
import { COMMODITY_BASE_PRICES, type CommodityType } from "@/lib/constants/commodities";

describe("cost-plus offers", () => {
  it("passes through material inflation only on the recipe's input share", () => {
    expect(costPlusPriceFactor(1.5, 0, 0.67, 0.238)).toBeCloseTo(1.243, 10);
    expect(costPlusPriceFactor(100, 0, 0.67, 0.238)).toBeCloseTo(0.238 + 0.67 * 4, 10);
    expect(costPlusPriceFactor(Number.NaN, 0.1, 0.67, 0.238)).toBeCloseTo(0.9988, 10);
    expect(
      inputBasketCostIndex(
        { energy: 0.6, iron: 0.2 },
        new Map([
          ["energy", 2.25],
          ["iron", 1],
        ])
      )
    ).toBeCloseTo((0.6 * 2.25 + 0.2 * 1) / 0.8, 10);
  });
  it("quotes actual operating cost at zero markup and retains paid overhead", () => {
    const basis = recordCostPlusBasis({
      inputsCost: 100.5,
      inputCostIndex: 1.5,
      fixedCost: 23.8,
      nominalProducedRevenue: 100,
      turn: 12,
    });
    expect(basis?.inputCostShare).toBeCloseTo(0.67);
    expect(basis?.fixedCostShare).toBeCloseTo(0.238);
    expect(basis?.turn).toBe(12);
    expect(
      costPlusPriceFactor(1.5, 0, basis!.inputCostShare, basis!.fixedCostShare) * 100
    ).toBeCloseTo(124.3);
    expect(
      costPlusPriceFactor(1.5, 0.1, basis!.inputCostShare, basis!.fixedCostShare) * 100
    ).toBeCloseTo(136.73);
    expect(
      recordCostPlusBasis({
        inputsCost: 1,
        inputCostIndex: 1,
        fixedCost: 1,
        nominalProducedRevenue: 0,
        turn: 12,
      })
    ).toBeUndefined();
  });

  it("sells behind a cheaper market offer and charges the indexed price", () => {
    const result = computeClearingFactors({
      sectors: [
        {
          sectorId: "market",
          revenue: 100_000,
          supplyRates: { steel: 1 },
          posture: 0,
          producedUnits: 100,
        },
        {
          sectorId: "indexed",
          revenue: 100_000,
          supplyRates: { steel: 1 },
          posture: 0.1,
          producedUnits: 100,
          inputCostIndex: 1.2,
        },
      ],
      balances: new Map([["steel", { supply: 200, demand: 150 }]]),
      priceRatioByCommodity: new Map([["steel", 1]]),
      basePrices: COMMODITY_BASE_PRICES,
      plantsEnabled: true,
    });
    expect(result.get("market")?.soldFraction).toBe(1);
    expect(result.get("indexed")?.soldFraction).toBe(0.5);
    expect(result.get("indexed")?.factor).toBeCloseTo(0.5 * 1.32, 10);
    expect(result.get("indexed")?.effectivePosture).toBeCloseTo(0.32, 10);
  });

  it("does not compound input and output scarcity prices", () => {
    const result = computeClearingFactors({
      sectors: [
        {
          sectorId: "indexed",
          revenue: 100_000,
          supplyRates: { steel: 1 },
          posture: 0.1,
          producedUnits: 100,
          inputCostIndex: 1.2,
        },
      ],
      balances: new Map([["steel", { supply: 100, demand: 100 }]]),
      priceRatioByCommodity: new Map([["steel", 2.25]]),
      basePrices: COMMODITY_BASE_PRICES,
      plantsEnabled: true,
    });
    expect(result.get("indexed")?.factor).toBeCloseTo(1.32, 10);
  });
  it("quotes the same input inflation the bill charges, so a sold-out plant is not loss-making", () => {
    // Defence-shaped recipe with scarce inputs: rare earth and steel both above
    // 2.25x base, so the damped basket index sits above the old 1.5 quote cap.
    const rates = { rare_earth: 0.3, steel: 0.25 };
    const ratios = new Map<CommodityType, number>([
      ["rare_earth", 3.2],
      ["steel", 3.6],
    ]);
    const nominal = 100_000;
    const bill = computeInputsCost({
      nominalDailyRevenue: nominal,
      rates,
      basePrices: COMMODITY_BASE_PRICES,
      priceRatios: ratios,
      utilization: 1,
      inputMultiplier: 1,
      turnsPerDay: 1,
    }).total;
    const index = inputBasketCostIndex(rates, ratios);
    expect(index).toBeGreaterThan(1.5);
    const fixedCost = 30_000;
    const basis = recordCostPlusBasis({
      inputsCost: bill,
      inputCostIndex: index,
      fixedCost,
      nominalProducedRevenue: nominal,
      turn: 1,
    })!;
    const quote = (markup: number) =>
      costPlusPriceFactor(index, markup, basis.inputCostShare, basis.fixedCostShare) * nominal;
    expect(quote(0)).toBeCloseTo(bill + fixedCost, 6);
    expect(quote(0.05) - (bill + fixedCost)).toBeCloseTo(0.05 * (bill + fixedCost), 6);
  });
});

describe("#4352 fixed-cost spread is bounded at the throttle floor", () => {
  it("spreads fixed cost over at least the same 10% the demand throttle keeps running", () => {
    expect(COST_PLUS_MIN_UTILISATION).toBe(DEMAND_THROTTLE_FLOOR);
  });

  it("leaves a full run's basis unchanged", () => {
    const full = recordCostPlusBasis({
      inputsCost: 100,
      fixedCost: 20,
      nominalProducedRevenue: 200,
      nominalFullRunRevenue: 200,
      inputCostIndex: 1,
      turn: 5,
    });
    expect(full?.fixedCostShare).toBeCloseTo(0.1);
  });

  it("does not multiply the quote when output falls to the floor", () => {
    // A tenth of the run: revenue 20 instead of 200. Unbounded, the fixed share
    // would be 1.0 and the quote ten times the full-run price.
    const atFloor = recordCostPlusBasis({
      inputsCost: 10,
      fixedCost: 20,
      nominalProducedRevenue: 20,
      nominalFullRunRevenue: 200,
      inputCostIndex: 1,
      turn: 5,
    });
    expect(atFloor?.fixedCostShare).toBeCloseTo(1);
    // 20 / (200 x 0.1) = 1: ten times the full-run share, exactly what a plant
    // throttled to the floor owes per unit. Without the bound a 1% run would
    // spread the same bill over a hundredth of the revenue.
    expect(atFloor!.fixedCostShare / 0.1).toBeCloseTo(10);
    const perUnit = costPlusPriceFactor(1, 0, atFloor!.inputCostShare, atFloor!.fixedCostShare);
    expect(perUnit).toBeCloseTo(1.5);
  });

  it("caps the spread below the floor instead of letting it grow without limit", () => {
    const deep = recordCostPlusBasis({
      inputsCost: 1,
      fixedCost: 20,
      nominalProducedRevenue: 2,
      nominalFullRunRevenue: 200,
      inputCostIndex: 1,
      turn: 5,
    });
    // Same cap as the floor: 20 / 20 = 1, not 20 / 2 = 10.
    expect(deep?.fixedCostShare).toBeCloseTo(1);
  });

  it("keeps the produced-revenue divisor when the full-run value is unknown", () => {
    const basis = recordCostPlusBasis({
      inputsCost: 1,
      fixedCost: 20,
      nominalProducedRevenue: 2,
      inputCostIndex: 1,
      turn: 5,
    });
    expect(basis?.fixedCostShare).toBeCloseTo(10);
  });
});

describe("cost-plus unit cost and ask", () => {
  const steel = { commodity: "steel", book: "world", unitsPerOutput: 1, referenceUnitPrice: 1000 };
  const receipt = (made: number, bill: { inputs: number; wages: number; site: number }) => ({
    capacityUnits: 100,
    inputsConsumed: bill.inputs,
    labourPaid: bill.wages,
    otherOperatingPaid: bill.site,
    products: [{ commodity: "steel", book: "world", producedUnits: made }],
  });

  it("is last run's inputs, wages and site bills per unit made", () => {
    const costs = costPlusUnitCosts({
      receipt: receipt(50, { inputs: 20000, wages: 15000, site: 5000 }),
      outputs: [steel],
    });
    expect(costs["steel|world"]).toBeCloseTo(800);
  });

  it("follows cost changes from one run to the next", () => {
    const before = costPlusUnitCosts({
      receipt: receipt(50, { inputs: 20000, wages: 15000, site: 5000 }),
      outputs: [steel],
    })["steel|world"];
    const after = costPlusUnitCosts({
      receipt: receipt(50, { inputs: 30000, wages: 15000, site: 5000 }),
      outputs: [steel],
    })["steel|world"];
    expect(after - before).toBeCloseTo(200);
  });

  it("counts unpaid wages and site bills as cost", () => {
    const costs = costPlusUnitCosts({
      receipt: {
        ...receipt(50, { inputs: 0, wages: 0, site: 0 }),
        labourArrears: 4000,
        otherOperatingArrears: 1000,
      },
      outputs: [steel],
    });
    expect(costs["steel|world"]).toBeCloseTo(100);
  });

  it("spreads wages and site bills over no less than the minimum run", () => {
    const costs = costPlusUnitCosts({
      receipt: receipt(1, { inputs: 100, wages: 10000, site: 0 }),
      outputs: [steel],
    });
    const floor = COST_PLUS_MIN_UTILISATION * 100;
    expect(costs["steel|world"]).toBeCloseTo(100 + 10000 / floor);
  });

  it("splits a two-output bill by value at the reference price", () => {
    const costs = costPlusUnitCosts({
      receipt: {
        capacityUnits: 10,
        inputsConsumed: 3000,
        labourPaid: 1000,
        products: [
          { commodity: "chemicals", book: "world", producedUnits: 10 },
          { commodity: "plastics", book: "world", producedUnits: 1 },
        ],
      },
      outputs: [
        { commodity: "chemicals", book: "world", unitsPerOutput: 1, referenceUnitPrice: 100 },
        { commodity: "plastics", book: "world", unitsPerOutput: 0.1, referenceUnitPrice: 1000 },
      ],
    });
    // Equal value at reference, so each output carries half the 4,000 bill.
    expect(costs["chemicals|world"]).toBeCloseTo(200);
    expect(costs["plastics|world"]).toBeCloseTo(2000);
  });

  it("has no cost for an output that made nothing", () => {
    expect(
      costPlusUnitCosts({
        receipt: receipt(0, { inputs: 10, wages: 10, site: 0 }),
        outputs: [steel],
      })
    ).toEqual({});
  });

  it("applies the markup to the unit cost", () => {
    const ask = costPlusAsk({
      unitCost: 800,
      markup: 0.1,
      marketUnitPrice: 2000,
      ceilingUnitPrice: 3000,
    });
    expect(ask.ask).toBeCloseTo(880);
    expect(ask).toMatchObject({ basis: "cost", capped: false });
    expect(
      costPlusAsk({ unitCost: 800, markup: -0.1, marketUnitPrice: 2000, ceilingUnitPrice: 3000 })
        .ask
    ).toBeCloseTo(720);
  });

  it("ignores an invalid markup", () => {
    expect(
      costPlusAsk({
        unitCost: 800,
        markup: Number.NaN,
        marketUnitPrice: 2000,
        ceilingUnitPrice: 3000,
      }).ask
    ).toBeCloseTo(800);
  });

  it("caps the ask at the price ceiling", () => {
    expect(
      costPlusAsk({ unitCost: 3000, markup: 0.2, marketUnitPrice: 2000, ceilingUnitPrice: 3000 })
    ).toEqual({ ask: 3000, basis: "cost", capped: true });
  });

  it("never caps a cost-plus ask below actual unit cost when the market ceiling is depressed", () => {
    const ask = costPlusAsk({
      unitCost: 6187,
      markup: 0.05,
      marketUnitPrice: 2918,
      ceilingUnitPrice: 4444,
    });
    expect(ask.ask).toBeCloseTo(6187 * 1.05, 6);
    expect(ask).toMatchObject({ basis: "cost", capped: false });
  });

  it("includes minorInputPremium and extraFixedCost in costPlusUnitCosts", () => {
    const costs = costPlusUnitCosts({
      receipt: {
        capacityUnits: 100,
        inputsConsumed: 200,
        minorInputPremium: 50,
        labourPaid: 100,
        otherOperatingPaid: 50,
        products: [{ commodity: "freight", book: "state:CA_ON", producedUnits: 10 }],
      },
      extraFixedCost: 100,
      outputs: [
        {
          commodity: "freight",
          book: "state:CA_ON",
          unitsPerOutput: 1,
          referenceUnitPrice: 30,
        },
      ],
    });
    // (200 + 50 + 100 + 50 + 100) / 10 = 50
    expect(costs["freight|state:CA_ON"]).toBeCloseTo(50, 6);
  });

  it("matches country-booked freight and construction receipts against state-scoped plan outputs", () => {
    const costs = costPlusUnitCosts({
      receipt: {
        capacityUnits: 100,
        inputsConsumed: 400,
        labourPaid: 100,
        products: [{ commodity: "freight", book: "country:CA", producedUnits: 10 }],
      },
      outputs: [
        {
          commodity: "freight",
          book: "state:CA_ON",
          unitsPerOutput: 1,
          referenceUnitPrice: 30,
        },
      ],
    });
    expect(costs["freight|state:CA_ON"]).toBeCloseTo(50, 6);
  });

  it("asks the market price without a cost history", () => {
    expect(
      costPlusAsk({
        unitCost: undefined,
        markup: 0.1,
        marketUnitPrice: 2000,
        ceilingUnitPrice: 3000,
      })
    ).toEqual({ ask: 2000, basis: "market", capped: false });
  });

  it("recognizes funded receipts with positive output and operating cost as cost-plus ready", () => {
    expect(hasFundedCostPlusReceipt(null)).toBe(false);
    expect(hasFundedCostPlusReceipt({ producedUnits: 0, inputsConsumed: 500 })).toBe(false);
    expect(hasFundedCostPlusReceipt({ producedUnits: 100, inputsConsumed: 0, labourPaid: 0 })).toBe(
      false
    );
    expect(
      hasFundedCostPlusReceipt({
        producedUnits: 100,
        inputsConsumed: 500,
        labourPaid: 200,
      })
    ).toBe(true);
  });

  it("derives per-commodity unit costs from funded receipts even while in market mode", () => {
    const costs = fundedReceiptUnitCostByCommodity(
      {
        inputsConsumed: 3000,
        labourPaid: 1000,
        products: [
          { commodity: "freight", book: "country:US", producedUnits: 10, askingUnitPrice: 100 },
          {
            commodity: "consulting_services",
            book: "country:US",
            producedUnits: 1,
            askingUnitPrice: 1000,
          },
        ],
      },
      { "freight|country:US": 100, "consulting_services|country:US": 1000 }
    );
    expect(costs.get("freight")).toBeCloseTo(200, 6);
    expect(costs.get("consulting_services")).toBeCloseTo(2000, 6);
  });
});

import { describe, expect, it } from "vitest";
import {
  clampPricingPosture,
  fundedReceiptUnitCostByCommodity,
  priceFloor,
  runUnitCosts,
  UNIT_COST_MIN_UTILISATION,
} from "./rules";
import { DEMAND_THROTTLE_FLOOR } from "@/lib/turn/corporation/rules/demandThrottle";

describe("price target", () => {
  it("stays between half and double the market price", () => {
    expect(clampPricingPosture(-0.9)).toBe(-0.5);
    expect(clampPricingPosture(3)).toBe(1);
    expect(clampPricingPosture(Number.NaN)).toBe(0);
  });
});

describe("lowest price", () => {
  it("adds the markup to last run's unit cost", () => {
    expect(priceFloor({ unitCost: 800, markup: 0.1, ceilingUnitPrice: 3000 })).toBeCloseTo(880);
  });

  it("never goes under cost, whatever the markup says", () => {
    expect(priceFloor({ unitCost: 800, markup: -0.1, ceilingUnitPrice: 3000 })).toBe(800);
    expect(priceFloor({ unitCost: 800, markup: Number.NaN, ceilingUnitPrice: 3000 })).toBe(800);
  });

  it("stops at the market's price ceiling, unless the unit cost is already above it", () => {
    expect(priceFloor({ unitCost: 2900, markup: 0.2, ceilingUnitPrice: 3000 })).toBe(3000);
    expect(priceFloor({ unitCost: 6187, markup: 0.05, ceilingUnitPrice: 4444 })).toBe(6187);
  });

  it("is no floor at all without a recorded cost", () => {
    expect(priceFloor({ unitCost: undefined, markup: 0.1, ceilingUnitPrice: 3000 })).toBe(0);
  });
});

describe("unit cost", () => {
  it("spreads fixed cost over at least the run the demand throttle keeps going", () => {
    expect(UNIT_COST_MIN_UTILISATION).toBe(DEMAND_THROTTLE_FLOOR);
  });

  const steel = { commodity: "steel", book: "world", unitsPerOutput: 1, referenceUnitPrice: 1000 };
  const receipt = (made: number, bill: { inputs: number; wages: number; site: number }) => ({
    capacityUnits: 100,
    inputsConsumed: bill.inputs,
    labourPaid: bill.wages,
    otherOperatingPaid: bill.site,
    products: [{ commodity: "steel", book: "world", producedUnits: made }],
  });

  it("is last run's inputs, wages and site bills per unit made", () => {
    const costs = runUnitCosts({
      receipt: receipt(50, { inputs: 20000, wages: 15000, site: 5000 }),
      outputs: [steel],
    });
    expect(costs["steel|world"]).toBeCloseTo(800);
  });

  it("follows cost changes from one run to the next", () => {
    const before = runUnitCosts({
      receipt: receipt(50, { inputs: 20000, wages: 15000, site: 5000 }),
      outputs: [steel],
    })["steel|world"];
    const after = runUnitCosts({
      receipt: receipt(50, { inputs: 30000, wages: 15000, site: 5000 }),
      outputs: [steel],
    })["steel|world"];
    expect(after - before).toBeCloseTo(200);
  });

  it("counts unpaid wages and site bills as cost", () => {
    const costs = runUnitCosts({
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
    const costs = runUnitCosts({
      receipt: receipt(1, { inputs: 100, wages: 10000, site: 0 }),
      outputs: [steel],
    });
    const floor = UNIT_COST_MIN_UTILISATION * 100;
    expect(costs["steel|world"]).toBeCloseTo(100 + 10000 / floor);
  });

  it("splits a two-output bill by value at the reference price", () => {
    const costs = runUnitCosts({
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
      runUnitCosts({
        receipt: receipt(0, { inputs: 10, wages: 10, site: 0 }),
        outputs: [steel],
      })
    ).toEqual({});
  });

  it("includes minorInputPremium and extraFixedCost", () => {
    const costs = runUnitCosts({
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
    const costs = runUnitCosts({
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

  it("derives per-commodity unit costs from funded receipts", () => {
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

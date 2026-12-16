import { describe, expect, it } from "vitest";
import { jointRunShare, lineSlices, type JointReceipt, type LineSlice } from "./jointRunRules";
import {
  demandPlanRunShare,
  LOW_USE_RUN_FLOOR,
  OUTPUT_GROW_STEP,
  planRecoveryRunShare,
} from "./outputResponseRules";

const FLOOR = LOW_USE_RUN_FLOOR;
const GROW = 1 + OUTPUT_GROW_STEP;
const ACTIVE = 688.8;

const plan = (r: JointReceipt | null | undefined) => demandPlanRunShare(r, FLOOR, GROW);
const linePlan = (l: LineSlice) => plan(l.receipt);

/** Run with the summed plan, then the joint rule on top, as the funded shell does. */
function run(receipt: JointReceipt, countCaptive = true): number {
  return jointRunShare(plan(receipt), receipt, lineSlices(receipt, countCaptive), linePlan);
}

/**
 * A standard chemical plant at a tenth of its run: chemicals glutted (old stock
 * on the book, a fraction sold), plastics sold out. Running cost 150 a unit.
 */
function chemicalPlant(plasticsPrice: number, overrides: Partial<JointReceipt> = {}): JointReceipt {
  const produced = ACTIVE * 0.1;
  const plastics = produced * 0.062;
  const chemicals = produced - plastics;
  const products = [
    {
      commodity: "chemicals",
      book: "world",
      producedUnits: chemicals,
      offeredUnits: 400,
      soldUnits: 60,
      revenue: 60 * 170,
    },
    {
      commodity: "plastics",
      book: "world",
      producedUnits: plastics,
      offeredUnits: plastics,
      soldUnits: plastics,
      revenue: plastics * plasticsPrice,
    },
  ];
  return {
    activeUnits: ACTIVE,
    producedUnits: produced,
    offeredUnits: 400 + plastics,
    soldUnits: 60 + plastics,
    revenue: 60 * 170 + plastics * plasticsPrice,
    inputsConsumed: produced * 50,
    labourPaid: produced * 60,
    otherOperatingPaid: produced * 40,
    plannedRunShare: 0.1,
    products,
    ...overrides,
  };
}

describe("lineSlices", () => {
  it("splits units, costs and the active run by each product's share of output", () => {
    const r = chemicalPlant(3000);
    const slices = lineSlices(r, false)!;
    expect(slices.map((s) => s.commodity)).toEqual(["chemicals", "plastics"]);
    const plastics = slices[1];
    expect(plastics.unitShare).toBeCloseTo(0.062, 6);
    expect(plastics.unitPrice).toBeCloseTo(3000, 6);
    expect(plastics.receipt.activeUnits).toBeCloseTo(ACTIVE * 0.062, 6);
    expect(plastics.receipt.inputsConsumed).toBeCloseTo(r.inputsConsumed * 0.062, 6);
    // The line runs at the same share of its slice as the plant does of its capacity.
    expect(plastics.receipt.producedUnits / plastics.receipt.activeUnits).toBeCloseTo(0.1, 9);
  });

  it("returns null for a one-product plant, even one selling on several books", () => {
    const one: JointReceipt = {
      activeUnits: 100,
      producedUnits: 40,
      offeredUnits: 40,
      soldUnits: 40,
      revenue: 4000,
      inputsConsumed: 1000,
      products: [
        { commodity: "steel", book: "world", producedUnits: 30, offeredUnits: 30, soldUnits: 30 },
        { commodity: "steel", book: "DE", producedUnits: 10, offeredUnits: 10, soldUnits: 10 },
      ],
    };
    expect(lineSlices(one, true)).toBeNull();
  });

  it("leaves out a product that made nothing last turn", () => {
    const r = chemicalPlant(3000);
    const products = [
      ...(r.products ?? []),
      { commodity: "fertilizers", book: "world", producedUnits: 0, offeredUnits: 0, soldUnits: 0 },
    ];
    expect(lineSlices({ ...r, products }, false)!.map((s) => s.commodity)).toEqual([
      "chemicals",
      "plastics",
    ]);
  });

  it("counts deliveries to the company's own sites only when asked to", () => {
    const r = chemicalPlant(3000);
    const products = (r.products ?? []).map((p) =>
      p.commodity === "chemicals" ? { ...p, internalDeliveredUnits: 40, askingUnitPrice: 170 } : p
    );
    const withCaptive = lineSlices({ ...r, products }, true)!;
    const without = lineSlices({ ...r, products }, false)!;
    expect(withCaptive[0].receipt.soldUnits).toBe(100);
    expect(without[0].receipt.soldUnits).toBe(60);
  });

  it("allocates joint costs by relative sales value when requested so low-price co-products do not read as losing", () => {
    const extraction: JointReceipt = {
      activeUnits: 1000,
      producedUnits: 1000,
      offeredUnits: 1000,
      soldUnits: 1000,
      revenue: 800 * 25 + 200 * 400, // 20k gas + 80k timber = 100k revenue
      inputsConsumed: 40_000,
      labourPaid: 15_000,
      otherOperatingPaid: 5_000, // 60k total cost -> +40% profit overall
      plannedRunShare: 1,
      products: [
        {
          commodity: "natural_gas",
          book: "world",
          producedUnits: 800,
          offeredUnits: 800,
          soldUnits: 800,
          revenue: 20_000,
          askingUnitPrice: 25,
        },
        {
          commodity: "timber",
          book: "world",
          producedUnits: 200,
          offeredUnits: 200,
          soldUnits: 200,
          revenue: 80_000,
          askingUnitPrice: 400,
        },
      ],
    };
    const byUnits = lineSlices(extraction, false, true, false)!;
    const gasByUnits = byUnits.find((s) => s.commodity === "natural_gas")!;
    // Unit-count cost allocation wrongly charges 80% of 60k (48k) against 20k of gas revenue.
    expect(gasByUnits.receipt.inputsConsumed).toBeCloseTo(32_000, 6);

    const byValue = lineSlices(extraction, false, true, true)!;
    const gasByValue = byValue.find((s) => s.commodity === "natural_gas")!;
    // Relative sales value charges 20% of 60k (12k) against 20k of gas revenue -> profitable.
    expect(gasByValue.receipt.inputsConsumed).toBeCloseTo(8_000, 6);
    expect(gasByValue.unitShare).toBeCloseTo(0.8, 6);
  });
});

describe("jointRunShare", () => {
  it("keeps a plant running at its sold-out dear line's plan when a cheap line is glutted", () => {
    const r = chemicalPlant(3000);
    const summed = plan(r);
    // The summed receipt reads the chemical stock as a glut and parks the plant.
    expect(summed).toBe(FLOOR);
    const plastics = lineSlices(r, true)!.find((s) => s.commodity === "plastics")!;
    // Sold out at a profit: the plastics line grows a step from its run.
    expect(linePlan(plastics)).toBeCloseTo(0.1 * GROW, 9);
    expect(run(r)).toBeCloseTo(0.1 * GROW, 9);
  });

  it("does not run for a sold-out line that cannot pay the whole bundle's running cost", () => {
    // Plastics at 1,429 bring 89 a unit of output against a running cost of 150.
    const r = chemicalPlant(1429);
    expect(run(r)).toBe(plan(r));
  });

  it("is the summed plan exactly for a one-product plant", () => {
    const one: JointReceipt = {
      activeUnits: 100,
      producedUnits: 40,
      offeredUnits: 90,
      soldUnits: 30,
      revenue: 3000,
      inputsConsumed: 1000,
      plannedRunShare: 0.4,
      products: [
        { commodity: "steel", book: "world", producedUnits: 40, offeredUnits: 90, soldUnits: 30 },
      ],
    };
    expect(run(one)).toBe(plan(one));
  });

  it("still sheds a plant whose every line is glutted", () => {
    const r = chemicalPlant(3000);
    const products = (r.products ?? []).map((p) =>
      p.commodity === "plastics" ? { ...p, offeredUnits: 300, soldUnits: 2, revenue: 2 * 3000 } : p
    );
    const glutted = { ...r, products, offeredUnits: 700, soldUnits: 62 };
    expect(plan(glutted)).toBe(FLOOR);
    expect(run(glutted)).toBe(FLOOR);
  });

  it("stops a glutted line's stock cancelling another line's unmet demand", () => {
    // Both lines sell; chemical stock sits on the book. Summed, that stock is
    // subtracted from plastics demand. Per line, chemicals plan their own sales.
    const r = chemicalPlant(3000);
    const products = (r.products ?? []).map((p) =>
      p.commodity === "chemicals" ? { ...p, offeredUnits: 120, soldUnits: 60 } : p
    );
    const receipt = { ...r, products, offeredUnits: 120 + 4.27, soldUnits: 64.27 };
    expect(run(receipt)).toBeGreaterThan(plan(receipt));
    expect(run(receipt)).toBeLessThanOrEqual(1);
  });

  it("never plans below the summed plan", () => {
    const r = chemicalPlant(3000);
    expect(jointRunShare(0.5, r, lineSlices(r, true), () => 0.2)).toBe(0.5);
  });

  it("returns the summed plan when there is no receipt", () => {
    expect(jointRunShare(1, null, null, linePlan)).toBe(1);
  });

  it("carries scaled plannedUnits into line slices for plan-scale normalization", () => {
    const active = 10_000;
    const plannedRunShare = 0.4;
    const plannedUnits = active * plannedRunShare * 0.9; // 3,600 (0.90 output multiplier)
    const first = plannedUnits * 0.44;
    const second = plannedUnits - first;
    const r: JointReceipt = {
      activeUnits: active,
      plannedRunShare,
      plannedUnits,
      producedUnits: plannedUnits,
      offeredUnits: plannedUnits,
      soldUnits: first * 0.95 + second,
      revenue: first * 0.95 * 100 + second * 10,
      inputsConsumed: plannedUnits * 5,
      products: [
        {
          commodity: "construction_services",
          book: "country:US",
          producedUnits: first,
          offeredUnits: first,
          soldUnits: first * 0.95,
          revenue: first * 0.95 * 100,
        },
        {
          commodity: "building_materials",
          book: "world",
          producedUnits: second,
          offeredUnits: second,
          soldUnits: second,
          revenue: second * 10,
        },
      ],
    };
    const slices = lineSlices(r, true)!;
    const cs = slices.find((s) => s.commodity === "construction_services")!;
    expect(cs.receipt.plannedUnits).toBeCloseTo(first, 10);
    expect(planRecoveryRunShare(cs.receipt, { demandPlan: true, floor: FLOOR })).toBeCloseTo(
      plannedRunShare * 0.95,
      10
    );
  });
});

/**
 * An oil and gas well at the probe run: oil glutted (old stock on the book,
 * none sold), gas sold out at 50. Gas is 64% of the units, so it brings 32 per
 * unit of output. Inputs, wages and the run's site bill come to 30 a unit; the
 * idle upkeep on the parked 99% adds 4, so the average cost is 34.
 */
function oilGasWell(overrides: Partial<JointReceipt> = {}): JointReceipt {
  const active = 3000;
  const produced = active * FLOOR;
  const gas = produced * 0.64;
  const oil = produced - gas;
  return {
    activeUnits: active,
    producedUnits: produced,
    offeredUnits: 200 + gas,
    soldUnits: gas,
    revenue: gas * 50,
    inputsConsumed: produced * 22,
    labourPaid: produced * 5,
    otherOperatingPaid: produced * 7,
    idleOperatingCost: produced * 4,
    plannedRunShare: FLOOR,
    products: [
      {
        commodity: "natural_gas",
        book: "world",
        producedUnits: gas,
        offeredUnits: gas,
        soldUnits: gas,
        revenue: gas * 50,
      },
      {
        commodity: "oil",
        book: "world",
        producedUnits: oil,
        offeredUnits: 200,
        soldUnits: 0,
        revenue: 0,
      },
    ],
    ...overrides,
  };
}

/** The stage 2 shell: slices carry their idle upkeep and the gate reads the margin. */
function marginalRun(receipt: JointReceipt, linePlanRule = linePlan): number {
  return jointRunShare(plan(receipt), receipt, lineSlices(receipt, true, true), linePlanRule, true);
}

describe("jointRunShare on marginal cost (stage 2)", () => {
  it("lifts a well whose sold-out gas covers its marginal but not its average cost", () => {
    const r = oilGasWell();
    expect(plan(r)).toBe(FLOOR);
    expect(run(r)).toBe(FLOOR);
    expect(marginalRun(r)).toBeCloseTo(FLOOR * GROW, 12);
  });

  it("ramps by the line's shortage growth, not in one jump", () => {
    const r = oilGasWell();
    const growth = (l: LineSlice) => demandPlanRunShare(l.receipt, FLOOR, 2);
    expect(marginalRun(r, growth)).toBeCloseTo(FLOOR * 2, 12);
  });

  it("still refuses when gas does not cover the run's own inputs, wages and site bill", () => {
    const r = oilGasWell({ inputsConsumed: oilGasWell().producedUnits * 27 });
    expect(marginalRun(r)).toBe(FLOOR);
  });

  it("never treats more than the site bill as idle upkeep", () => {
    const produced = oilGasWell().producedUnits;
    // An idle figure beyond the whole site bill only removes the site bill: 22 + 5 = 27 < 32.
    expect(marginalRun(oilGasWell({ idleOperatingCost: produced * 100 }))).toBeCloseTo(
      FLOOR * GROW,
      12
    );
    // Without the site bill to discount, 22 + 5 + 7 = 34 > 32 at stage 1.
    expect(run(oilGasWell({ idleOperatingCost: produced * 100 }))).toBe(FLOOR);
  });

  it("still sheds a well whose every line is glutted", () => {
    const r = chemicalPlant(3000, {
      offeredUnits: 1200,
      soldUnits: 2,
      revenue: 2 * 170,
      idleOperatingCost: 1000,
      products: chemicalPlant(3000).products!.map((p) => ({
        ...p,
        offeredUnits: 600,
        soldUnits: 1,
        revenue: p.commodity === "plastics" ? 3000 : 170,
      })),
    });
    expect(marginalRun(r)).toBe(FLOOR);
  });

  it("is the summed plan exactly for a one-product plant", () => {
    const one: JointReceipt = {
      activeUnits: 100,
      producedUnits: 2,
      offeredUnits: 2,
      soldUnits: 2,
      revenue: 60,
      inputsConsumed: 40,
      idleOperatingCost: 30,
      otherOperatingPaid: 35,
      plannedRunShare: 0.05,
      products: [
        {
          commodity: "iron",
          book: "world",
          producedUnits: 2,
          offeredUnits: 2,
          soldUnits: 2,
          revenue: 60,
        },
      ],
    };
    expect(lineSlices(one, true, true)).toBeNull();
    expect(marginalRun(one)).toBe(plan(one));
  });

  it("gives each line its unit share of the idle upkeep only when asked to", () => {
    const r = oilGasWell();
    const gas = lineSlices(r, true, true)!.find((s) => s.commodity === "natural_gas")!;
    expect(gas.receipt.idleOperatingCost).toBeCloseTo(r.idleOperatingCost! * 0.64, 9);
    const stage1 = lineSlices(r, true)!.find((s) => s.commodity === "natural_gas")!;
    expect(stage1.receipt.idleOperatingCost).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import {
  alignIdleCauses,
  buildRunReport,
  turnsToFullRun,
  type RunReportStages,
} from "./sectorRunReport";
import type { CorporateSector } from "@/lib/db/types/corporation";

// Live stages on the world the report was written against (turn 673).
const LIVE: RunReportStages = {
  producerCaptiveDeliveryStage: 1,
  producerDemandPlanStage: 1,
  producerLowUseCostStage: 1,
  producerRunPaceDrop: 0.25,
};
const receipt = (over: Record<string, unknown> = {}) =>
  ({
    turn: 673,
    worldEpoch: "w",
    id: "p",
    capacityUnits: 437.5,
    activeUnits: 437.5,
    plannedRunShare: 0.01,
    plannedUnits: 4.27,
    producedUnits: 4.27,
    offeredUnits: 4.27,
    soldUnits: 0,
    revenue: 0,
    inputsConsumed: 308.68,
    labourPaid: 75.02,
    otherOperatingPaid: 31.4,
    idleOperatingCost: 10.5,
    products: [
      {
        commodity: "iron",
        book: "world",
        producedUnits: 4.27,
        offeredUnits: 4.27,
        soldUnits: 0,
        internalDeliveredUnits: 4.27,
        askingUnitPrice: 43.49,
      },
    ],
    ...over,
  }) as unknown as CorporateSector["producerSettlement"];

describe("run report", () => {
  it("spreads the whole bill over units sold, so the unit margin matches realized profit when some units go unsold", () => {
    // 100 made, 88 sold at 1000 each. Costs: 200 materials + 100 wages + 40 site on the 100 made.
    const r = buildRunReport(
      receipt({
        plannedRunShare: 1,
        plannedUnits: 100,
        producedUnits: 100,
        offeredUnits: 100,
        soldUnits: 88,
        revenue: 88_000,
        inputsConsumed: 20_000,
        labourPaid: 10_000,
        otherOperatingPaid: 4_000,
        products: [],
      }),
      673,
      LIVE
    )!;
    const unitCost = r.unitMaterials! + r.unitWages! + r.unitSite!;
    expect(r.unitPrice).toBeCloseTo(1000);
    expect(unitCost).toBeCloseTo(34_000 / 88);
    // Profit per sold unit equals total profit / units sold, not the per-made figure.
    expect(r.unitPrice! - unitCost).toBeCloseTo((88_000 - 34_000) / 88);
    expect(r.unsoldShare).toBeCloseTo(0.12);
  });

  it("reports nothing unsold when every unit made sold", () => {
    const r = buildRunReport(
      receipt({
        producedUnits: 10,
        offeredUnits: 10,
        soldUnits: 10,
        revenue: 5000,
        inputsConsumed: 1000,
        products: [],
      }),
      673,
      LIVE
    )!;
    expect(r.unsoldShare).toBe(0);
  });

  it("spreads what the company's own sites charged the sector over units sold", () => {
    // 100 made, 80 sold at 1000. Receipt money is per turn: 8,000 charged by own sites on top of 20,000 materials.
    const base = {
      plannedRunShare: 1,
      plannedUnits: 100,
      producedUnits: 100,
      offeredUnits: 80,
      soldUnits: 80,
      revenue: 80_000,
      inputsConsumed: 20_000,
      labourPaid: 10_000,
      otherOperatingPaid: 4_000,
      products: [],
    };
    const charged = buildRunReport(receipt({ ...base, internalSupplyCharge: 8_000 }), 673, LIVE)!;
    expect(charged.unitOwnSiteCharge).toBeCloseTo(100);
    const unitCost =
      charged.unitMaterials! + charged.unitWages! + charged.unitSite! + charged.unitOwnSiteCharge!;
    // What is left per unit equals profit after own-site charges.
    expect(charged.unitPrice! - unitCost).toBeCloseTo((80_000 - 34_000 - 8_000) / 80);
    expect(buildRunReport(receipt(base), 673, LIVE)!.unitOwnSiteCharge).toBe(0);
    expect(
      buildRunReport(receipt({ ...base, internalSupplyCharge: Number.NaN }), 673, LIVE)!
        .unitOwnSiteCharge
    ).toBe(0);
  });

  it("has no own-site charge per unit when nothing sold", () => {
    const r = buildRunReport(receipt({ internalSupplyCharge: 500 }), 673, LIVE)!;
    expect(r.unitOwnSiteCharge).toBeNull();
  });

  it("calls an own-site iron mine whose materials cost more than its ask losing, not ramping (ticket 1765)", () => {
    const r = buildRunReport(receipt(), 673, LIVE)!;
    expect(r.reason).toBe("losing");
    expect(r.nextShare).toBeCloseTo(0.01);
    // Everything went to own sites: no outside sale to take a per-unit figure from.
    expect(r.unitPrice).toBeNull();
    expect(r.profitPerUnit).toBeNull();
    expect(r.ownSiteUnits).toBeCloseTo(4.27);
    expect(r.ownSiteValueAtAsk).toBeCloseTo(4.27 * 43.49);
    expect(r.ownSiteValued).toBe(true);
    expect(r.turnsToFull).toBeNull();
  });

  it("reads the same mine as no buyers when own-site deliveries are not counted as sales", () => {
    const r = buildRunReport(receipt(), 673, { ...LIVE, producerCaptiveDeliveryStage: 0 })!;
    expect(r.reason).toBe("no-buyers");
    expect(r.ownSiteValued).toBe(false);
  });

  it("takes profit per unit from outside sales only and reports own-site deliveries separately", () => {
    // 100 made: 60 sold outside at 1000, 30 to own sites (ask 800), 10 unsold. Bill 30,000 over 100 made.
    const r = buildRunReport(
      receipt({
        plannedRunShare: 1,
        plannedUnits: 100,
        producedUnits: 100,
        offeredUnits: 70,
        soldUnits: 60,
        revenue: 60_000,
        inputsConsumed: 20_000,
        labourPaid: 7_000,
        otherOperatingPaid: 3_000,
        products: [{ commodity: "iron", internalDeliveredUnits: 30, askingUnitPrice: 800 }],
      }),
      673,
      LIVE
    )!;
    // Outside units carry 70% of the bill (60 sold + 10 unsold): 21,000 over 60 sold.
    const unitCost = r.unitMaterials! + r.unitWages! + r.unitSite!;
    expect(r.unitPrice).toBeCloseTo(1000);
    expect(unitCost).toBeCloseTo(21_000 / 60);
    expect(r.profitPerUnit).toBeCloseTo((60_000 - 21_000) / 60);
    expect(r.ownSiteUnits).toBe(30);
    expect(r.ownSiteValueAtAsk).toBe(24_000);
    // Lines up with the whole sector: outside profit plus the own-site share's value less its cost.
    const outsideProfit = r.profitPerUnit! * 60;
    expect(outsideProfit + (24_000 - 9_000)).toBeCloseTo(60_000 + 24_000 - 30_000);
  });

  it("says stepping up, with a turn count, for a sold-out run that paid", () => {
    const r = buildRunReport(
      receipt({
        plannedRunShare: 0.4,
        producedUnits: 175,
        offeredUnits: 175,
        soldUnits: 175,
        revenue: 175 * 200,
        inputsConsumed: 175 * 50,
        products: [],
      }),
      673,
      LIVE
    )!;
    expect(r.reason).toBe("stepping-up");
    expect(r.nextShare).toBeCloseTo(0.472);
    // 0.472 -> 1 at x1.18 a turn takes 5 more turns, plus next turn itself.
    expect(r.turnsToFull).toBe(6);
  });

  it("says kept low after a cut when a sold-out run that paid was cut by cash", () => {
    const r = buildRunReport(
      receipt({
        plannedRunShare: 0.8,
        producedUnits: 100,
        offeredUnits: 100,
        soldUnits: 100,
        revenue: 100 * 200,
        inputsConsumed: 100 * 50,
        runCutBy: ["cash"],
        products: [],
      }),
      673,
      LIVE
    )!;
    expect(r.reason).toBe("kept-low-after-cut");
    expect(r.cutBy).toEqual(["cash"]);
  });

  it("is absent for a stale receipt or no capacity", () => {
    expect(buildRunReport(receipt({ turn: 600 }), 673, LIVE)).toBeNull();
    expect(buildRunReport(receipt({ activeUnits: 0 }), 673, LIVE)).toBeNull();
    expect(buildRunReport(null, 673, LIVE)).toBeNull();
  });

  it("keeps its reason consistent with the direction of the plan across many receipts", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 2000; i++) {
      const active = 100;
      const produced = rnd() * active;
      const offered = produced + rnd() * 20;
      const sold = rnd() < 0.5 ? offered : rnd() * offered;
      const r = buildRunReport(
        receipt({
          activeUnits: active,
          plannedRunShare: Math.max(produced / active, rnd()),
          producedUnits: produced,
          offeredUnits: offered,
          soldUnits: sold,
          revenue: sold * (20 + rnd() * 100),
          inputsConsumed: produced * rnd() * 80,
          labourPaid: produced * rnd() * 10,
          otherOperatingPaid: produced * rnd() * 5,
          products: [],
        }),
        673,
        LIVE
      )!;
      const made = Math.max(0.01, Math.min(1, produced / active));
      if (r.reason === "losing") expect(r.nextShare).toBeLessThanOrEqual(made + 1e-9);
      if (r.reason === "stepping-up") expect(r.nextShare).toBeGreaterThanOrEqual(made - 1e-9);
    }
  });
});

describe("idle causes aligned with the report", () => {
  it("moves ramping and demand to losing when the plan is cut for a loss", () => {
    const r = buildRunReport(receipt(), 673, LIVE);
    const causes = alignIdleCauses(
      [
        { cause: "ramping", units: 10_360 },
        { cause: "staffing", units: 35 },
      ],
      r
    );
    expect(causes).toEqual([
      { cause: "losing", units: 10_360 },
      { cause: "staffing", units: 35 },
    ]);
  });

  it("leaves causes alone without a report", () => {
    expect(alignIdleCauses([{ cause: "ramping", units: 1 }], null)).toEqual([
      { cause: "ramping", units: 1 },
    ]);
  });
});

describe("turns to a full run", () => {
  it("counts multiplicative steps from the floor and additive steps under the plan stage", () => {
    expect(turnsToFullRun(0.01, false)).toBe(28);
    expect(turnsToFullRun(0.01, true)).toBe(7);
    expect(turnsToFullRun(1, false)).toBe(0);
  });
});

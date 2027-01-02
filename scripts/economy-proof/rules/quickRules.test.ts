import { describe, expect, it } from "vitest";
import type { SolvedMarket } from "../marketSolve";
import type { Limits } from "./limitReportRules";
import { changeMarket } from "./marketChangeRules";
import { quickReport } from "./quickReportRules";
import { callClaim, quickEffects, quickSpecSchema } from "./quickRules";

const limits: Limits = {
  horizon: 24,
  mostOrdersFilled: 0.9,
  mostCapacityRun: 0.8,
  slack: { orders: 0, capacity: 0 },
  goods: [{ good: "oil", mostFilled: 0.5, coverage: 0.4 }],
  bottlenecks: [{ name: "oil", kind: "good", addsAtMost: 0.02 }],
  sectors: { energy: 0.6 },
};

const market = (capacityUsed: number, revenue = 100): SolvedMarket => ({
  summary: {
    goods: { oil: { requested: 10, delivered: 5, price: 80 } },
    capacityUsed,
    madeBySector: {},
    revenue,
    profit: 10,
    wages: 30,
    householdFill: 0.7,
    goodsShort: 1,
    averageFill: 0.5,
    cashDrift: 0,
  },
  limits,
  faults: [],
  seconds: 1,
});

const claim = { metric: "share.capacityUsed", direction: "up" as const, atLeast: 0.02 };

describe("quick check", () => {
  it("calls a claim impossible when it needs more than the ceiling", () => {
    const effects = quickEffects([market(0.79)], [market(0.795)]);
    expect(callClaim(claim, effects, market(0.795)).call).toBe("impossible");
  });

  it("calls a clear first-turn move likely and a wobble no clear effect", () => {
    const now = [market(0.7), market(0.701)];
    expect(callClaim(claim, quickEffects(now, [market(0.75)]), market(0.75)).call).toBe("likely");
    expect(callClaim(claim, quickEffects(now, [market(0.702)]), market(0.702)).call).toBe(
      "no clear effect"
    );
    expect(callClaim(claim, quickEffects(now, [market(0.6)]), market(0.6)).call).toBe("unlikely");
  });

  it("compares levels in percent", () => {
    const row = quickEffects([market(0.7, 200)], [market(0.7, 210)]).find(
      (effect) => effect.metric === "level.revenue"
    );
    expect(row?.effect).toBeCloseTo(0.05, 10);
  });

  it("wants something to change before it will judge a claim", () => {
    const base = { question: "Does this do anything at all?" };
    expect(quickSpecSchema.safeParse(base).success).toBe(true);
    expect(quickSpecSchema.safeParse({ ...base, claims: [claim] }).success).toBe(false);
  });

  it("never says proven about an effect", () => {
    const report = quickReport({
      question: "Does this help?",
      changed: true,
      commits: { current: "a", proposed: "b" },
      worlds: [
        {
          world: "live",
          turn: 5,
          capturedAt: "",
          before: limits,
          after: limits,
          summary: market(0.7).summary,
          effects: quickEffects([market(0.7)], [market(0.75)]),
          claims: [{ ...claim, call: "likely", why: "It moves" }],
          faults: [],
          extremes: 0,
        },
      ],
      lessons: ["Check the reset layout first"],
      seconds: 3,
    });
    expect(report).toContain("**likely**");
    expect(report).toContain("Check the reset layout first");
    expect(report.toLowerCase()).not.toContain("proven");
  });
});

describe("what-if changes", () => {
  const input = {
    producers: [
      {
        id: "a",
        capacityUnits: 10,
        labourCost: 4,
        otherOperatingCost: 2,
        inputs: [{ commodity: "oil", unitsPerOutput: 1 }],
      },
    ],
    accounts: [
      { id: "home", cash: 100 },
      { id: "firm", cash: 50 },
    ],
    households: [{ accountId: "home" }],
    externalOrders: [{ commodity: "oil", units: 3, maximumSpend: 9 }],
  };
  const plants = { a: { sectorType: "energy", strategyId: "gas_fired" } };

  it("scales a plant's bills with its size and leaves company cash alone", () => {
    const changed = changeMarket(input, plants, {
      capacity: { "energy/gas_fired": 2 },
      householdCash: 1.5,
      outsideOrders: { oil: 2 },
      inputUse: { oil: 0.5 },
    });
    expect(changed.producers[0]).toMatchObject({ capacityUnits: 20, labourCost: 8 });
    expect(changed.producers[0].inputs[0].unitsPerOutput).toBe(0.5);
    expect(changed.accounts.map((row) => row.cash)).toEqual([150, 50]);
    expect(changed.externalOrders[0]).toMatchObject({ units: 6, maximumSpend: 18 });
    expect(input.producers[0].capacityUnits).toBe(10);
  });

  it("rejects a plant name nobody has", () => {
    expect(() => changeMarket(input, plants, { capacity: { enrgy: 2 } })).toThrow("enrgy");
  });
});

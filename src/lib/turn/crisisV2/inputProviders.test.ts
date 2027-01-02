import { describe, expect, it } from "vitest";
import {
  baselineProvider,
  deflationRealRateGapProvider,
  negativeRealRateGapProvider,
  unemploymentRateProvider,
  gdpGrowthProvider,
  bondYieldPressureProvider,
  growthGapProvider,
  layoffGapProvider,
  marketFallGapProvider,
  policyRateGapProvider,
  safetyNetGapProvider,
  shortageGapProvider,
  unemploymentGapProvider,
  unrestGapProvider,
} from "./inputProviders";
import type { CrisisInputContext } from "./registry";

function makeCtx(
  data: Record<string, unknown[]>,
  onRead?: (name: string) => void
): CrisisInputContext {
  const db = {
    collection: (name: string) => ({
      find: () => ({
        toArray: async () => {
          onRead?.(name);
          return data[name] ?? [];
        },
      }),
      findOne: async () => null,
    }),
  };
  return {
    db: db as never,
    turn: 5,
    countryIds: new Set(["US"]),
    stateIdsByCountry: new Map([["US", ["tx", "oh"]]]),
  };
}

describe("crisis input providers", () => {
  it("reads each country's fall from its recent stock index high", async () => {
    const cap = (marketIndex: number) => ({ nyse: { marketIndex, marketCap: marketIndex } });
    const ctx = makeCtx({
      marketCapHistory: [
        { turn: 3, exchangeCaps: cap(1000) },
        { turn: 5, exchangeCaps: cap(600) },
      ],
      federalBudget: [{ countryId: "US", gdp: 4000 }],
      exchangeRates: [{ countryId: "US", rate: 2 }],
    });
    expect((await marketFallGapProvider.load(ctx)).get("US")).toBeCloseTo(20);
  });

  it("reads the climb in unemployment from the national history", async () => {
    const ctx = makeCtx({
      macroMetricsHistory: [
        {
          _id: "federal",
          economic: {
            unemploymentRate: [
              { turn: 1, value: 4 },
              { turn: 5, value: 9 },
            ],
          },
        },
      ],
    });
    expect((await layoffGapProvider.load(ctx)).get("US")).toBe(3);
  });

  it("reads the worst-supplied essential from the funded market book", async () => {
    const aggregate = (pipeline: unknown[]) => {
      expect(JSON.stringify(pipeline)).toContain("epoch:5");
      return {
        toArray: async () => [
          { countryId: "US", requested: 100, spillover: 0, filled: 95 },
          { countryId: "US", requested: 100, spillover: 0, filled: 50 },
        ],
      };
    };
    const db = {
      collection: () => ({ aggregate, findOne: async () => ({ worldEpochId: "epoch" }) }),
    };
    const ctx = { ...makeCtx({}), db: db as never };
    expect((await shortageGapProvider.load(ctx)).get("US")).toBe(40);
  });

  it("shares rate and state reads within one provider context", async () => {
    const reads: string[] = [];
    const bank = { countryId: "US", primeRate: 4 };
    const ctx = makeCtx(
      {
        centralBanks: [bank],
        federalBudget: [{ countryId: "US", economicFactors: { expectedInflation: -1 } }],
        macroMetrics: [
          { _id: "tx", economic: { unemploymentRate: { value: 10 } } },
          { _id: "oh", economic: { unemploymentRate: { value: 8 }, gdpGrowth: { value: 1 } } },
        ],
      },
      (name) => reads.push(name)
    );
    const results = await Promise.all(
      [
        policyRateGapProvider,
        deflationRealRateGapProvider,
        negativeRealRateGapProvider,
        unemploymentRateProvider,
        unemploymentGapProvider,
        gdpGrowthProvider,
        growthGapProvider,
      ].map((provider) => provider.load(ctx))
    );
    expect(results.map((map) => map.get("US"))).toEqual([0.5, 3.5, 0, 9, 3, 1, 1]);
    expect(reads.filter((name) => name === "centralBanks")).toHaveLength(1);
    expect(reads.filter((name) => name === "macroMetrics")).toHaveLength(1);
    bank.primeRate = 5;
    expect((await policyRateGapProvider.load({ ...ctx, turn: 6 })).get("US")).toBe(1.5);
    expect(reads.filter((name) => name === "centralBanks")).toHaveLength(2);
  });

  it("lets a second rate provider read independently after a shared failure", async () => {
    let calls = 0;
    const ctx = makeCtx(
      {
        centralBanks: [{ countryId: "US", primeRate: 4 }],
        federalBudget: [{ countryId: "US", economicFactors: { expectedInflation: 7 } }],
      },
      (name) => {
        if (name === "centralBanks" && ++calls === 1) throw new Error("failed read");
      }
    );
    const first = policyRateGapProvider.load(ctx);
    const second = negativeRealRateGapProvider.load(ctx);
    await expect(first).rejects.toThrow("failed read");
    expect((await second).get("US")).toBe(3);
    expect(calls).toBe(2);
  });

  it("reads economic gaps from macroMetrics, not the political store", async () => {
    const ctx = makeCtx({
      macroMetrics: [
        { _id: "tx", economic: { unemploymentRate: { value: 10 }, gdpGrowth: { value: -1 } } },
        { _id: "oh", economic: { unemploymentRate: { value: 8 }, gdpGrowth: { value: 1 } } },
      ],
      stateMetrics: [{ _id: "tx", economic: { unemploymentRate: { value: 99 } } }],
    });
    expect((await unemploymentGapProvider.load(ctx)).get("US")).toBeCloseTo(3);
    expect((await growthGapProvider.load(ctx)).get("US")).toBeCloseTo(2);
  });

  it("makes more safety-net spending read as a lower gap", async () => {
    const lean = makeCtx({
      federalBudget: [{ countryId: "US", gdp: 1000, spending: { byCategory: { welfare: 30 } } }],
    });
    const generous = makeCtx({
      federalBudget: [
        {
          countryId: "US",
          gdp: 1000,
          spending: { byCategory: { welfare: 50, socialSecurity: 40 } },
        },
      ],
    });
    const leanGap = (await safetyNetGapProvider.load(lean)).get("US") as number;
    const generousGap = (await safetyNetGapProvider.load(generous)).get("US") as number;
    expect(leanGap).toBeCloseTo(-3);
    expect(generousGap).toBeCloseTo(3);
    expect(generousGap).toBeGreaterThan(leanGap);
  });

  it("sizes the safety-net share against the smoothed GDP the budget uses", async () => {
    const ctx = makeCtx({
      federalBudget: [
        {
          countryId: "US",
          gdp: 500,
          gdpSmoothed: 1000,
          spending: { byCategory: { welfare: 30, socialSecurity: 30 } },
        },
      ],
    });
    expect((await safetyNetGapProvider.load(ctx)).get("US")).toBeCloseTo(0);
  });

  it("converts investor confidence into a borrowing premium in basis points", async () => {
    const ctx = makeCtx({
      federalBudget: [{ countryId: "US", gdp: 1000, investorConfidence: 35 }],
    });
    expect((await bondYieldPressureProvider.load(ctx)).get("US")).toBeCloseTo(150);
    const calm = makeCtx({
      federalBudget: [{ countryId: "US", gdp: 1000, investorConfidence: 80 }],
    });
    expect((await bondYieldPressureProvider.load(calm)).get("US")).toBe(0);
  });

  it("reads the central bank rate and public mood against normal", async () => {
    const ctx = makeCtx({
      centralBanks: [{ countryId: "US", primeRate: 6.5 }],
      governmentApprovals: [{ _id: "US", approvalRating: 25 }],
    });
    expect((await policyRateGapProvider.load(ctx)).get("US")).toBeCloseTo(3);
    expect((await unrestGapProvider.load(ctx)).get("US")).toBeCloseTo(15);
  });

  it("supplies a constant baseline", async () => {
    expect((await baselineProvider.load(makeCtx({}))).get("US")).toBe(1);
  });
});

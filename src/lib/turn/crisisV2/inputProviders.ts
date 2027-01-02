import { getCorporationsCollection } from "@/lib/db/collections/corporations";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";
import type { GovernmentApproval } from "@/lib/db/types/governmentApproval";
import { getSovereignConfidencePremium } from "@/lib/budget/debt";
import { resolveRatioGdp } from "@/lib/budget/rules/gdpDenominator";
import type { CountryId } from "@/lib/constants/countries";
import type { CommodityPrice } from "@/lib/db/types/commodityPrice";
import {
  getCrisisInputProvider,
  registerCrisisInputProvider,
  type CrisisInputContext,
  type CrisisInputProvider,
} from "./registry";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { getInflationTarget } from "@/lib/budget/inflation";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { marketCapHistoryCollection } from "@/lib/db/repositories/marketCapHistory";
import { getExchangeApiKey } from "@/lib/stockExchange/rules/exchangeRegistry";
import {
  marketFallGap,
  MARKET_HIGH_WINDOW_TURNS,
  type MarketPoint,
} from "@/lib/crises/v2/rules/marketFall";
import {
  ESSENTIAL_GOODS,
  LAYOFF_WINDOW_TURNS,
  layoffGap,
  shortageGap,
  type EssentialOrders,
} from "@/lib/crises/v2/rules/hardship";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { macroMetricsHistoryCollection } from "@/lib/db/repositories/macroMetricsHistory";
import { producerMarketOutcomesCollection } from "@/lib/db/repositories/producerMarketOutcomes";

function averageByCountry(
  stateIdsByCountry: ReadonlyMap<string, readonly string[]>,
  countryIds: ReadonlySet<string>,
  valueByState: ReadonlyMap<string, number>
): Map<string, number> {
  const result = new Map<string, number>();
  for (const countryId of countryIds) {
    let sum = 0;
    let count = 0;
    for (const stateId of stateIdsByCountry.get(countryId) ?? []) {
      const value = valueByState.get(stateId);
      if (value === undefined || !Number.isFinite(value)) continue;
      sum += value;
      count += 1;
    }
    if (count > 0) result.set(countryId, sum / count);
  }
  return result;
}

/** The regional detector and the country averages read the same states.
 * Preserve cursor order for the detector and state order for the averages. */
export function loadStateMetrics(ctx: CrisisInputContext) {
  return shareRead(ctx, "stateMetrics", async () => {
    const unemploymentRate = new Map<string, number>();
    const gdpGrowth = new Map<string, number>();
    const stateIds =
      ctx.stateIds ?? [...ctx.countryIds].flatMap((id) => ctx.stateIdsByCountry.get(id) ?? []);
    if (stateIds.length) {
      const docs = await macroMetricsCollection(ctx.db)
        .find(
          { _id: { $in: [...stateIds] } },
          {
            // At most one document per state. Leave room to exhaust the cursor.
            batchSize: stateIds.length + 1,
            projection: { "economic.unemploymentRate.value": 1, "economic.gdpGrowth.value": 1 },
          }
        )
        .toArray();
      for (const doc of docs) {
        const jobs = doc.economic?.unemploymentRate?.value;
        const growth = doc.economic?.gdpGrowth?.value;
        if (typeof jobs === "number") unemploymentRate.set(doc._id, jobs);
        if (typeof growth === "number") gdpGrowth.set(doc._id, growth);
      }
    }
    return { unemploymentRate, gdpGrowth };
  });
}

async function loadStateMetric(
  ctx: CrisisInputContext,
  field: "unemploymentRate" | "gdpGrowth"
): Promise<Map<string, number>> {
  const valueByState = (await loadStateMetrics(ctx))[field];
  return averageByCountry(ctx.stateIdsByCountry, ctx.countryIds, valueByState);
}

/** Percent, averaged over a country's regions. Economic metrics live on `macroMetrics`. */
export const unemploymentRateProvider: CrisisInputProvider = {
  input: "unemploymentRate",
  load: (ctx) => loadStateMetric(ctx, "unemploymentRate"),
};

/** Percent growth rate, averaged over a country's regions. */
export const gdpGrowthProvider: CrisisInputProvider = {
  input: "gdpGrowth",
  load: (ctx) => loadStateMetric(ctx, "gdpGrowth"),
};

/**
 * Worst bank in the country on a 0..100 scale: a failed charter reads 100,
 * otherwise the shortfall of depositor confidence below 0.8. Banks whose
 * depositors have already been resolved no longer count.
 */
export const bankStressProvider: CrisisInputProvider = {
  input: "bankStress",
  async load(ctx) {
    if (ctx.countryIds.size === 0) return new Map();
    const corporations = await getCorporationsCollection(ctx.db);
    const banks = await corporations
      .find(
        { bankCharter: { $exists: true }, countryId: { $in: [...ctx.countryIds] as CountryId[] } },
        {
          projection: {
            countryId: 1,
            "bankCharter.status": 1,
            "bankCharter.confidence": 1,
            "bankCharter.depositorsResolvedTurn": 1,
          },
        }
      )
      .toArray();
    const result = new Map<string, number>();
    for (const bank of banks) {
      const charter = bank.bankCharter;
      const countryId = bank.countryId;
      if (!charter || !countryId || charter.depositorsResolvedTurn !== undefined) continue;
      const stress =
        charter.status === "failed" ? 100 : 100 * Math.max(0, 0.8 - (charter.confidence ?? 1));
      result.set(countryId, Math.max(result.get(countryId) ?? 0, stress));
    }
    return result;
  },
};

const memo = new WeakMap<CrisisInputContext, Map<string, Promise<unknown>>>();

/** Loads once per context, so several inputs share one read within a turn. */
function once<T>(ctx: CrisisInputContext, key: string, load: () => Promise<T>): Promise<T> {
  let cache = memo.get(ctx);
  if (!cache) {
    cache = new Map();
    memo.set(ctx, cache);
  }
  const hit = cache.get(key);
  if (hit) return hit as Promise<T>;
  const pending = load();
  cache.set(key, pending);
  return pending;
}

/** Levels at which each gap input reads zero, i.e. a normal economy. */
export const NORMAL_UNEMPLOYMENT_PCT = 6;
export const NORMAL_GROWTH_PCT = 2;
export const NORMAL_INFLATION_PCT = 2.5;
export const NORMAL_DEBT_TO_GDP_PCT = 90;
export const NORMAL_SAFETY_NET_GDP_PCT = 6;
export const NORMAL_POLICY_RATE_PCT = 3.5;
export const NORMAL_APPROVAL_PCT = 40;
export const NORMAL_ENERGY_PRICE_PREMIUM_PCT = 20;

function shifted(values: Map<string, number>, shift: (value: number) => number) {
  return new Map([...values].map(([id, value]) => [id, shift(value)]));
}

/** Unemployment above (positive) or below normal, in points. */
export const unemploymentGapProvider: CrisisInputProvider = {
  input: "unemploymentGap",
  async load(ctx) {
    const raw = await once(ctx, "unemploymentRate", () => unemploymentRateProvider.load(ctx));
    return shifted(raw, (value) => value - NORMAL_UNEMPLOYMENT_PCT);
  },
};

/** Growth shortfall (positive) or surplus against normal, in points. */
export const growthGapProvider: CrisisInputProvider = {
  input: "growthGap",
  async load(ctx) {
    const raw = await once(ctx, "gdpGrowth", () => gdpGrowthProvider.load(ctx));
    return shifted(raw, (value) => NORMAL_GROWTH_PCT - value);
  },
};

interface BudgetReading {
  gdp: number;
  debtToGdpRatio: number;
  investorConfidence?: number;
  inflationRate?: number;
  expectedInflation?: number;
  targetInflation: number;
  safetyNetSpending: number;
}

function loadBudgets(ctx: CrisisInputContext): Promise<Map<string, BudgetReading>> {
  return once(ctx, "federalBudget", async () => {
    const readings = new Map<string, BudgetReading>();
    if (ctx.countryIds.size === 0) return readings;
    const [budgets, gs] = await Promise.all([
      getFederalBudgetCollection(ctx.db),
      gameStateCollection(ctx.db).findOne({ _id: "current" }, { projection: { currentYear: 1 } }),
    ]);
    const currentYear = gs?.currentYear;
    const docs = await budgets
      .find(
        { countryId: { $in: [...ctx.countryIds] as CountryId[] } },
        {
          projection: {
            countryId: 1,
            gdp: 1,
            gdpSmoothed: 1,
            debtToGdpRatio: 1,
            investorConfidence: 1,
            "economicFactors.inflationRate": 1,
            "economicFactors.expectedInflation": 1,
            "spending.byCategory.welfare": 1,
            "spending.byCategory.socialSecurity": 1,
          },
        }
      )
      .toArray();
    for (const doc of docs) {
      const cid = String(doc.countryId);
      const byCategory = doc.spending?.byCategory ?? {};
      readings.set(cid, {
        gdp: resolveRatioGdp(doc),
        debtToGdpRatio: Number(doc.debtToGdpRatio) || 0,
        investorConfidence:
          typeof doc.investorConfidence === "number" ? doc.investorConfidence : undefined,
        inflationRate:
          typeof doc.economicFactors?.inflationRate === "number"
            ? doc.economicFactors.inflationRate
            : undefined,
        expectedInflation:
          typeof doc.economicFactors?.expectedInflation === "number"
            ? doc.economicFactors.expectedInflation
            : undefined,
        targetInflation: getInflationTarget(cid as CountryId, currentYear),
        safetyNetSpending:
          (Number(byCategory.welfare) || 0) + (Number(byCategory.socialSecurity) || 0),
      });
    }
    return readings;
  });
}

function budgetInput(
  input: string,
  read: (budget: BudgetReading) => number | undefined
): CrisisInputProvider {
  return {
    input,
    async load(ctx) {
      const result = new Map<string, number>();
      for (const [countryId, budget] of await loadBudgets(ctx)) {
        const value = read(budget);
        if (value !== undefined && Number.isFinite(value)) result.set(countryId, value);
      }
      return result;
    },
  };
}

/** Inflation above normal, in points. Clamped at 0 so deflation never calms unrest or shortages. */
export const inflationGapProvider = budgetInput("inflationGap", (budget) =>
  budget.inflationRate === undefined
    ? undefined
    : Math.max(0, budget.inflationRate - NORMAL_INFLATION_PCT)
);

/** Deflation depth below 0% CPI, in points (positive during deflation, 0 otherwise). */
export const deflationDepthProvider = budgetInput("deflationDepth", (budget) =>
  budget.inflationRate === undefined ? undefined : Math.max(0, -budget.inflationRate)
);

/** Inflation excess above the country's policy target, in points. */
export const inflationExcessProvider = budgetInput("inflationExcess", (budget) =>
  budget.inflationRate === undefined
    ? undefined
    : Math.max(0, budget.inflationRate - budget.targetInflation)
);

/** Public debt as a share of GDP above or below normal, in points. */
export const debtGapProvider = budgetInput(
  "debtGap",
  (budget) => budget.debtToGdpRatio * 100 - NORMAL_DEBT_TO_GDP_PCT
);

/** Extra borrowing premium investors demand, in basis points. Zero at normal confidence. */
export const bondYieldPressureProvider = budgetInput(
  "bondYieldPressure",
  (budget) => getSovereignConfidencePremium(budget.investorConfidence) * 10_000
);

/**
 * Welfare and social security spending above or below normal, in points of GDP.
 * Policy feedback: more safety-net spending lowers the drivers that read it.
 */
export const safetyNetGapProvider = budgetInput("safetyNetGap", (budget) =>
  budget.gdp > 0
    ? (budget.safetyNetSpending / budget.gdp) * 100 - NORMAL_SAFETY_NET_GDP_PCT
    : undefined
);

// If another provider's read fails, let this provider make its own
// attempt. The caller still handles its own errors at the provider boundary.
function shareRead<T>(ctx: CrisisInputContext, key: string, load: () => Promise<T>): Promise<T> {
  const existing = memo.get(ctx)?.get(key);
  return existing ? (existing as Promise<T>).catch(load) : once(ctx, key, load);
}

function loadBankRates(ctx: CrisisInputContext) {
  return shareRead(ctx, "bankRates", () =>
    centralBanksCollection(ctx.db)
      .find(
        { countryId: { $in: [...ctx.countryIds] as CountryId[] } },
        { projection: { countryId: 1, primeRate: 1 } }
      )
      .toArray()
  );
}

/** Central bank policy rate above or below normal, in points. Policy feedback. */
export const policyRateGapProvider: CrisisInputProvider = {
  input: "policyRateGap",
  async load(ctx) {
    const result = new Map<string, number>();
    if (ctx.countryIds.size === 0) return result;
    const banks = await loadBankRates(ctx);
    for (const bank of banks) {
      if (typeof bank.primeRate === "number") {
        result.set(String(bank.countryId), bank.primeRate - NORMAL_POLICY_RATE_PCT);
      }
    }
    return result;
  },
};

/** Government approval below (positive) or above normal, in points. Stands in for street unrest. */
export const unrestGapProvider: CrisisInputProvider = {
  input: "unrestGap",
  async load(ctx) {
    const result = new Map<string, number>();
    if (ctx.countryIds.size === 0) return result;
    const docs = await governmentApprovalsCollection(ctx.db)
      .find(
        { _id: { $in: [...ctx.countryIds] as CountryId[] } },
        { projection: { approvalRating: 1 } }
      )
      .toArray();
    for (const doc of docs) {
      if (typeof doc.approvalRating === "number") {
        result.set(String(doc._id), NORMAL_APPROVAL_PCT - doc.approvalRating);
      }
    }
    return result;
  },
};

const ENERGY_COMMODITY = "energy";

/** Regional energy price premium over its base price, in percent, above normal. */
export const energyPriceGapProvider: CrisisInputProvider = {
  input: "energyPriceGap",
  async load(ctx) {
    const doc = await commodityPricesCollection(ctx.db).findOne(
      { commodity: ENERGY_COMMODITY },
      { projection: { basePrice: 1, statePrices: 1 } }
    );
    if (!doc || !(doc.basePrice > 0)) return new Map();
    const premiumByState = new Map<string, number>();
    for (const [stateId, price] of Object.entries(doc.statePrices ?? {})) {
      if (Number.isFinite(price)) {
        premiumByState.set(
          stateId,
          (price / doc.basePrice - 1) * 100 - NORMAL_ENERGY_PRICE_PREMIUM_PCT
        );
      }
    }
    return averageByCountry(ctx.stateIdsByCountry, ctx.countryIds, premiumByState);
  },
};

/** How far each country's stock index sits below its recent high, past a normal swing. */
export const marketFallGapProvider: CrisisInputProvider = {
  input: "marketFallGap",
  async load(ctx) {
    const result = new Map<string, number>();
    const exchanges = [...ctx.countryIds].flatMap((countryId) => {
      const key = getExchangeApiKey(countryId);
      return key ? [{ countryId, key }] : [];
    });
    if (exchanges.length === 0) return result;
    const projection: Record<string, 0 | 1> = { _id: 0, turn: 1 };
    for (const { key } of exchanges) {
      projection[`exchangeCaps.${key}.marketIndex`] = 1;
      projection[`exchangeCaps.${key}.marketCap`] = 1;
    }
    const [rows, budgets, rates] = await Promise.all([
      marketCapHistoryCollection(ctx.db)
        .find(
          { turn: { $gte: ctx.turn - MARKET_HIGH_WINDOW_TURNS, $lte: ctx.turn } },
          { projection }
        )
        .toArray(),
      loadBudgets(ctx),
      exchangeRatesCollection(ctx.db)
        .find(
          { countryId: { $in: exchanges.map((e) => e.countryId as CountryId) } },
          { projection: { countryId: 1, rate: 1 } }
        )
        .toArray(),
    ]);
    const rateByCountry = new Map(rates.map((row) => [String(row.countryId), row.rate]));
    for (const { countryId, key } of exchanges) {
      const rate = rateByCountry.get(countryId);
      const gdp = budgets.get(countryId)?.gdp;
      if (!rate || !(rate > 0) || !gdp) continue;
      const points = rows.flatMap((row): MarketPoint[] => {
        const cap = row.exchangeCaps?.[key];
        return cap?.marketIndex == null
          ? []
          : [{ turn: row.turn, marketIndex: cap.marketIndex, marketCap: cap.marketCap }];
      });
      const gap = marketFallGap(points, gdp / rate);
      if (gap !== null) result.set(countryId, gap);
    }
    return result;
  },
};

/** Points unemployment has climbed above its recent low, past an ordinary slowdown. */
export const layoffGapProvider: CrisisInputProvider = {
  input: "layoffGap",
  async load(ctx) {
    const result = new Map<string, number>();
    const countryByDoc = new Map<string, string>();
    for (const countryId of ctx.countryIds) {
      const docId = getNationalDocId(countryId as CountryId);
      if (docId) countryByDoc.set(docId, countryId);
    }
    if (countryByDoc.size === 0) return result;
    const docs = await macroMetricsHistoryCollection<{
      _id: string;
      economic?: { unemploymentRate?: { turn: number; value: number }[] };
    }>(ctx.db)
      .find(
        { _id: { $in: [...countryByDoc.keys()] } },
        { projection: { "economic.unemploymentRate": { $slice: -(LAYOFF_WINDOW_TURNS + 1) } } }
      )
      .toArray();
    for (const doc of docs) {
      const countryId = countryByDoc.get(doc._id);
      const points = (doc.economic?.unemploymentRate ?? []).filter(
        (p) => p.turn >= ctx.turn - LAYOFF_WINDOW_TURNS
      );
      const gap = layoffGap(points);
      if (countryId && gap !== null) result.set(countryId, gap);
    }
    return result;
  },
};

/**
 * Percent of the worst-supplied essential good households could not buy, past an
 * ordinary turn, from the latest funded market book.
 */
export const shortageGapProvider: CrisisInputProvider = {
  input: "shortageGap",
  async load(ctx) {
    const result = new Map<string, number>();
    if (ctx.countryIds.size === 0) return result;
    const state = await gameStateCollection(ctx.db).findOne(
      { _id: "current" },
      { projection: { worldEpochId: 1 } }
    );
    const epoch = state?.worldEpochId;
    if (!epoch) return result;
    const rows = await producerMarketOutcomesCollection(ctx.db)
      .aggregate<{ countryId: string } & EssentialOrders>([
        { $match: { _id: { $in: [`${epoch}:${ctx.turn}`, `${epoch}:${ctx.turn - 1}`] } } },
        { $sort: { turn: -1 } },
        { $limit: 1 },
        { $project: { books: 1 } },
        { $unwind: "$books" },
        {
          $match: {
            "books.countryId": { $in: [...ctx.countryIds] },
            "books.commodity": { $in: [...ESSENTIAL_GOODS] },
          },
        },
        {
          $project: {
            _id: 0,
            countryId: "$books.countryId",
            requested: { $ifNull: ["$books.requestedBy.households", 0] },
            spillover: { $ifNull: ["$books.spilloverRequested", 0] },
            filled: { $ifNull: ["$books.filledBy.households", 0] },
          },
        },
      ])
      .toArray();
    const byCountry = new Map<string, EssentialOrders[]>();
    for (const row of rows) {
      const list = byCountry.get(row.countryId) ?? [];
      list.push(row);
      byCountry.set(row.countryId, list);
    }
    for (const [countryId, orders] of byCountry) {
      const gap = shortageGap(orders);
      if (gap !== null) result.set(countryId, gap);
    }
    return result;
  },
};

/** A constant 1, so a definition can carry a steady drift (recovery) as a driver term. */
export const baselineProvider: CrisisInputProvider = {
  input: "baseline",
  async load(ctx) {
    return new Map([...ctx.countryIds].map((countryId) => [countryId, 1]));
  },
};

/** Positive real-rate squeeze during deflation: max(0, prime - expectedInflation - 1.5). */
export const deflationRealRateGapProvider: CrisisInputProvider = {
  input: "deflationRealRateGap",
  async load(ctx) {
    const result = new Map<string, number>();
    if (ctx.countryIds.size === 0) return result;
    const [budgets, banks] = await Promise.all([loadBudgets(ctx), loadBankRates(ctx)]);
    for (const bank of banks) {
      const cid = String(bank.countryId);
      const b = budgets.get(cid);
      const exp = b?.expectedInflation ?? b?.inflationRate;
      if (typeof bank.primeRate === "number" && typeof exp === "number" && exp < 0) {
        result.set(cid, Math.max(0, bank.primeRate - exp - 1.5));
      } else {
        result.set(cid, 0);
      }
    }
    return result;
  },
};

/** Behind-the-curve real policy gap during high inflation: max(0, expectedInflation - prime). */
export const negativeRealRateGapProvider: CrisisInputProvider = {
  input: "negativeRealRateGap",
  async load(ctx) {
    const result = new Map<string, number>();
    if (ctx.countryIds.size === 0) return result;
    const [budgets, banks] = await Promise.all([loadBudgets(ctx), loadBankRates(ctx)]);
    for (const bank of banks) {
      const cid = String(bank.countryId);
      const b = budgets.get(cid);
      const exp = b?.expectedInflation ?? b?.inflationRate;
      if (typeof bank.primeRate === "number" && typeof exp === "number") {
        result.set(cid, Math.max(0, exp - bank.primeRate));
      }
    }
    return result;
  },
};

export const BUILTIN_CRISIS_INPUT_PROVIDERS: readonly CrisisInputProvider[] = [
  unemploymentRateProvider,
  gdpGrowthProvider,
  bankStressProvider,
  unemploymentGapProvider,
  growthGapProvider,
  inflationGapProvider,
  deflationDepthProvider,
  inflationExcessProvider,
  deflationRealRateGapProvider,
  negativeRealRateGapProvider,
  debtGapProvider,
  bondYieldPressureProvider,
  safetyNetGapProvider,
  policyRateGapProvider,
  unrestGapProvider,
  energyPriceGapProvider,
  marketFallGapProvider,
  layoffGapProvider,
  shortageGapProvider,
  baselineProvider,
];

/** Registers any missing built-in input. Safe to call every turn. */
export function ensureBuiltinCrisisInputProviders(): void {
  for (const provider of BUILTIN_CRISIS_INPUT_PROVIDERS) {
    if (!getCrisisInputProvider(provider.input)) registerCrisisInputProvider(provider);
  }
}

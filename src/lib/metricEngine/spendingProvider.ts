import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { annualFundingOwners } from "@/lib/appropriations/nationalFunding";
import {
  loadRegionalSupplyBudgets,
  supplyProjection,
} from "@/lib/appropriations/regionalSpendingInputs";
import {
  effectiveByCategory,
  fiscalSupply,
  suppliedCategories,
} from "@/lib/appropriations/rules/programFunding";
import { isPoliticalEconomyV2Enabled } from "@/lib/politicalEconomy/runtimeFlag";
import {
  fundedRegionalSpending,
  type StateSupplyBudget,
  type RegionalSupplyBudget,
} from "@/lib/appropriations/rules/regionalSpending";
import type { Db } from "mongodb";
import type { PreloadedMetricInput } from "./providers";
import type { State } from "@/lib/db/types/state";
import type { FederalBudget } from "@/lib/db/types/budget";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { statesCollection } from "@/lib/db/repositories/states";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";

/** Budget categories the engine consumes as spending channels (P2+/P3+). */
const SPENDING_CHANNEL_CATEGORIES = [
  "education",
  "healthcare",
  "infrastructure",
  "publicSafety",
  "social",
  "environment",
  // P5: consumed by bundeswehrReadiness (and P6 militaryReadiness later).
  "defense",
] as const;
export type SpendingCategory = (typeof SPENDING_CHANNEL_CATEGORIES)[number];

/**
 * byCategory keys folded into each channel. Laws book social-tier costs under
 * three sibling keys (`social`/`welfare`/`socialSecurity`) - the channel sums
 * them so a welfare act's spend reaches the poverty/childPoverty nodes (P3a).
 */
const CHANNEL_SOURCE_KEYS: Record<SpendingCategory, readonly string[]> = {
  education: ["education"],
  healthcare: ["healthcare"],
  infrastructure: ["infrastructure", "transport", "transportation"],
  publicSafety: ["publicSafety"],
  social: ["social", "welfare", "socialSecurity"],
  environment: ["environment"],
  defense: ["defense"],
};

const FUNDED_CHANNEL_SOURCE_KEYS = {
  ...CHANNEL_SOURCE_KEYS,
  healthcare: [...CHANNEL_SOURCE_KEYS.healthcare, "health"],
  infrastructure: [...CHANNEL_SOURCE_KEYS.infrastructure, "publicTransit"],
};

const channelSpend = (byCat: Record<string, number>, keys: readonly string[]): number => {
  let sum = 0;
  for (const key of keys) {
    const v = byCat[key];
    if (typeof v === "number" && Number.isFinite(v)) sum += v;
  }
  return sum;
};

export interface SpendingRollup {
  /**
   * Per-region per-capita spend by category (federal-national + state-local),
   * expressed in US-REFERENCE dollars: local per-capita ×
   * (US_REFERENCE_GDP_PER_CAPITA / country GDP-per-capita). See
   * {@link US_REFERENCE_GDP_PER_CAPITA}.
   */
  perCapitaByRegion: Map<string, Partial<Record<SpendingCategory, number>>>;
  /** Annual productive-capital budget by region, in local currency millions. */
  publicCapitalAnnualLocalMillionsByRegion: Map<string, number>;
}

/**
 * Spending channels are calibrated in US-reference dollars. Scaling local
 * per-capita spend by this anchor over local GDP per capita keeps the response
 * tied to fiscal effort across currencies and eras.
 */
export const US_REFERENCE_GDP_PER_CAPITA = 24_000;

const num = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) ? x : 0);

const PUBLIC_CAPITAL_SOURCE_KEYS = [
  "infrastructure",
  "transport",
  "transportation",
  "housing",
  "energy",
] as const;

const publicCapitalSpend = (byCat: Record<string, number>): number =>
  PUBLIC_CAPITAL_SOURCE_KEYS.reduce((sum, key) => sum + num(byCat[key]), 0);

type FederalSpendingRow = Pick<FederalBudget, "_id" | "countryId" | "gdp" | "legislativeSupply"> & {
  spending?: Pick<FederalBudget["spending"], "byCategory" | "supplyPrograms">;
  authorizedSpending?: {
    byCategory?: Record<string, number>;
    supplyPrograms?: FederalBudget["spending"]["supplyPrograms"];
  };
};

/**
 * Per-capita budget spending by category, per region (spec P2 §3, R1 provider).
 * Federal category pools are spread nationally per-capita; state category spend
 * is region-local: `perCapita(region,cat) = federalCat[country]/countryPop +
 * stateCat(region)/region.pop`. One batched read each of states + federal/state
 * budgets - nodes never read budgets themselves (keeps "add a metric = add an
 * entry" + the R4 perf budget). National-scope synthetic regions are skipped.
 */
export async function spendingProvider(
  db: Db,
  preloaded?: {
    states?: PreloadedMetricInput<readonly Pick<State, "_id" | "countryId" | "population">[]>;
    federalBudgets?: PreloadedMetricInput<readonly FederalSpendingRow[]>;
    stateBudgets?: PreloadedMetricInput<readonly StateSupplyBudget[]>;
    regionalBudgets?: PreloadedMetricInput<readonly RegionalSupplyBudget[]>;
    turn?: number;
    politicalEconomyV2Enabled?: PreloadedMetricInput<boolean>;
  }
): Promise<SpendingRollup> {
  const turn = preloaded?.turn ?? 0;
  const start = appropriationsStartTurn();
  const sourceKeys =
    start !== null && turn >= start ? FUNDED_CHANNEL_SOURCE_KEYS : CHANNEL_SOURCE_KEYS;
  const [states, federalBudgets, stateBudgets, regionalBudgets, politicalEconomyV2Enabled] =
    await Promise.all([
      preloaded?.states ??
        statesCollection(db)
          .find({})
          .project<Pick<State, "_id" | "countryId" | "population">>({ countryId: 1, population: 1 })
          .toArray(),
      preloaded?.federalBudgets ??
        federalBudgetCollection(db)
          .find({})
          .project<FederalSpendingRow>({
            countryId: 1,
            "spending.byCategory": 1,
            ...supplyProjection(turn, start, false),
            gdp: 1,
          })
          .toArray(),
      preloaded?.stateBudgets ??
        stateBudgetsCollection(db)
          .find({})
          .project<StateSupplyBudget>({
            "spending.byCategory": 1,
            ...supplyProjection(turn, start, true),
          })
          .toArray(),
      preloaded?.regionalBudgets ?? loadRegionalSupplyBudgets(db, turn, start),
      preloaded?.politicalEconomyV2Enabled !== undefined
        ? preloaded.politicalEconomyV2Enabled
        : isPoliticalEconomyV2Enabled(db),
    ]);

  const annualOwners = await annualFundingOwners(db, federalBudgets, start);
  const real = states.filter((s) => !NATIONAL_SCOPE_IDS.has(s._id));

  // Country population totals (denominator for federal-per-capita).
  const countryPop = new Map<string, number>();
  for (const s of real) {
    countryPop.set(s.countryId, (countryPop.get(s.countryId) ?? 0) + num(s.population));
  }

  // Federal per-capita by country/category + the country's GDP-normalization
  // factor (local per-capita → US-reference units; see US_REFERENCE_GDP_PER_CAPITA).
  const federalPerCapita = new Map<string, Partial<Record<SpendingCategory, number>>>();
  const federalCapitalPerCapita = new Map<string, number>();
  const normFactorByCountry = new Map<string, number>();
  for (const fb of federalBudgets) {
    const cid = fb.countryId || (String(fb._id) === "federal" ? "US" : String(fb._id));
    const pop = countryPop.get(cid) ?? 0;
    if (pop <= 0) continue;
    const gdpPerCapita = num(fb.gdp) / pop;
    // No usable GDP → factor 1 (raw local per-capita, the uncalibrated behavior).
    if (gdpPerCapita > 0) normFactorByCountry.set(cid, US_REFERENCE_GDP_PER_CAPITA / gdpPerCapita);
    // Under Political Economy V2, annual-appropriation countries also reflect live legislative supply.
    const byCat = politicalEconomyV2Enabled
      ? effectiveByCategory({ ...fb, countryId: cid }, turn, start, "national")
      : suppliedCategories(
          fb.spending?.byCategory ?? {},
          fb.spending?.supplyPrograms,
          annualOwners.has(cid)
            ? undefined
            : fiscalSupply(cid, fb.legislativeSupply, turn, start, "national")
        );
    federalCapitalPerCapita.set(cid, publicCapitalSpend(byCat) / pop);
    const rec: Partial<Record<SpendingCategory, number>> = {};
    for (const cat of SPENDING_CHANNEL_CATEGORIES)
      rec[cat] = channelSpend(byCat, sourceKeys[cat]) / pop;
    federalPerCapita.set(cid, rec);
  }

  // State per-capita by region/category (needs region population).
  const popByRegion = new Map(real.map((s) => [s._id, num(s.population)]));
  const statePerCapita = new Map<string, Partial<Record<SpendingCategory, number>>>();
  const stateCapitalPerCapita = new Map<string, number>();
  for (const [stateId, byCat] of fundedRegionalSpending(
    stateBudgets,
    regionalBudgets,
    turn,
    start
  )) {
    const pop = popByRegion.get(stateId) ?? 0;
    if (pop <= 0) continue;
    stateCapitalPerCapita.set(stateId, publicCapitalSpend(byCat) / pop);
    const rec: Partial<Record<SpendingCategory, number>> = {};
    for (const cat of SPENDING_CHANNEL_CATEGORIES)
      rec[cat] = channelSpend(byCat, sourceKeys[cat]) / pop;
    statePerCapita.set(stateId, rec);
  }

  const perCapitaByRegion = new Map<string, Partial<Record<SpendingCategory, number>>>();
  const publicCapitalAnnualLocalMillionsByRegion = new Map<string, number>();
  for (const s of real) {
    const fed = federalPerCapita.get(s.countryId) ?? {};
    const st = statePerCapita.get(s._id) ?? {};
    // State budgets share the country's currency/scale, so one factor covers both.
    const norm = normFactorByCountry.get(s.countryId) ?? 1;
    const rec: Partial<Record<SpendingCategory, number>> = {};
    for (const cat of SPENDING_CHANNEL_CATEGORIES) rec[cat] = (num(fed[cat]) + num(st[cat])) * norm;
    perCapitaByRegion.set(s._id, rec);
    const localPerCapita =
      (federalCapitalPerCapita.get(s.countryId) ?? 0) + (stateCapitalPerCapita.get(s._id) ?? 0);
    publicCapitalAnnualLocalMillionsByRegion.set(
      s._id,
      (localPerCapita * num(s.population)) / 1_000_000
    );
  }

  return { perCapitaByRegion, publicCapitalAnnualLocalMillionsByRegion };
}

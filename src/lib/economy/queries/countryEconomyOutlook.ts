import { readResetMetricBoard } from "@/lib/resetMetrics/readBoard";
import { readNationalMetricRollup } from "@/lib/resetMetrics/readNationalRollup";
/**
 * National Economic Outlook payload (`GET /api/country/[code]/economy`).
 *
 * Read-path aggregation only — every number already exists somewhere
 * (central bank ring buffers, the live federal budget, state metrics, the
 * stock-exchange snapshot, exchange rates, sector pools). Decisions locked
 * in the design: the central-bank figure is the hero GDP growth; the
 * state-weighted metrics values appear as detail rows labeled as such; the
 * outlook verdict is derived client-side, nothing stored.
 */

import type { Db } from "mongodb";
import type { TurnSnapshot } from "@/lib/db/types/centralBank";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { State } from "@/lib/db/types/state";
import type { StockExchangeSnapshot } from "@/lib/db/types/stockExchangeSnapshot";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getSeedCurrencyCode } from "@/lib/constants/currencies";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { getExchangeApiKey } from "@/lib/stockExchange/rules/exchangeRegistry";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { getMonetaryPolicyScope } from "@/lib/centralBank/helpers";
import { getGameState } from "@/lib/gameState";
import { getInflationTarget, getNeutralPrimeRate } from "@/lib/budget/inflation";
import { federalSurplus } from "@/lib/budget/federalSurplus";
import { loadBudgetDisplayAccounts } from "@/lib/publicFinance/queries/budgetDisplayAccounts";
import { resolveRatioGdp } from "@/lib/budget/rules/gdpDenominator";
import { populationWeightedAverage } from "@/lib/metrics/populationWeightedAverage";
import { aggregateExchangeTotals } from "@/lib/stockExchange/aggregate";
import { aggregateNationalGdp } from "@/lib/utils/nationalGdp";
import { aggregateCountrySectorMix, type CountrySectorMixEntry } from "@/lib/economy/sectorMix";
import {
  concentrationStatus,
  type ConcentrationStatus,
} from "@/lib/nationalization/concentrationStatus";
import { clampConcentration } from "@/lib/nationalization/concentration";
import {
  presentPlannedEconomy,
  type PlannedEconomyView,
} from "@/lib/economy/presentPlannedEconomy";
import {
  householdPriceAdjustedValue,
  HOUSEHOLD_PRICE_INDEX_BASELINE,
} from "@/lib/economy/householdPriceIndex";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { buildDebtOutlook, type DebtOutlook } from "@/lib/economy/debtOutlook";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { statesCollection } from "@/lib/db/repositories/states";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { stockExchangeSnapshotsCollection } from "@/lib/db/repositories/stockExchangeSnapshots";
import type { DebtTrajectory } from "@/lib/budget/rules/sovereignDebtSustainability";
import { explainSovereignRate } from "@/lib/budget/rules/sovereignRate";
import { sovereignInputsFromBudget } from "@/lib/budget/rules/sovereignInputs";

interface HistoryPoint {
  turn: number;
  rate: number;
}

export interface CountryEconomyOutlook {
  countryId: CountryId;
  currencyCode: string;
  currentTurn: number;
  pulse: {
    /** National GDP, local-currency millions (sum of regional GDP). */
    gdpMillions: number;
    /** GDP per capita, base local-currency units. */
    gdpPerCapita: number;
    /** Hero figure — the central bank's national GDP growth. */
    gdpGrowth: { value: number | null; history: HistoryPoint[] };
    inflation: { value: number | null; target: number; history: HistoryPoint[] };
    primeRate: {
      value: number | null;
      /** Turns since the chair last moved the rate; null when never moved. */
      heldTurns: number | null;
      /** Per-country neutral prime rate (policy neither stimulative nor restrictive). */
      neutral: number;
      history: HistoryPoint[];
    };
    credit: {
      rating: string | null;
      debtToGdpRatio: number | null;
      /** Which way the ratio is moving, from the same debt-dynamics identity the rollover prices. */
      debtTrajectory: DebtTrajectory | null;
      primaryBalancePct: number | null;
      /** GDP the ratios on this card divide by, in millions; null when unavailable. */
      ratioGdpMillions?: number | null;
      /** Primary balance, in percent of GDP, that holds the ratio flat. */
      stabilisingPrimaryBalancePct: number | null;
      /** Ladder rate the path is priced at, in percent, before premiums. */
      debtPathBasisPct: number | null;
    };
  };
  realEconomy: {
    wageGrowth: number | null;
    tradeGrowth: number | null;
    /** Country household price level, where 1 = reset-price baseline. */
    householdPriceIndex: number;
    /** State/province-weighted national metric (not the central-bank figure). */
    unemployment: { value: number | null; trend: number | null };
    unemploymentPublication?: "awaiting_turn" | "unavailable";
    medianIncome: { value: number | null; trend: number | null };
    /** Median income in reset-price purchasing power. */
    realMedianIncome: number | null;
    /** Total national population (sum of region populations). */
    population: number | null;
  };
  markets: {
    chairName: string | null;
    stockMarketCap: number | null;
    exchangeName: string | null;
    /** Local currency per ₳1 (the Forex page's own convention). */
    forexRate: number | null;
    /** Live budget surplus (negative = deficit), local currency. */
    surplus: number | null;
    /** Budget balance as percent of GDP. Positive means a surplus. */
    deficitToGdp: number | null;
  };
  sectorMix: CountrySectorMixEntry[];
  /** State Ownership Concentration Index (SOCI, 0–100) + presentation status. */
  stateOwnership: {
    concentration: number;
    status: ConcentrationStatus;
  };
  /** Compact debt read for the comparison panel; null without a positive debt ratio. */
  debt: DebtOutlook | null;
  /**
   * Command / dual-track shortage-economy readouts. Null for market economies
   * and when the feature flag is off with no persisted fields (byte-identical UI).
   */
  plannedEconomy: PlannedEconomyView | null;
  /** Calendar year used for marketization / regime banding. */
  currentYear: number | null;
  /** GameConfig.commandEconomyEnabled — surface for client-side gates. */
  commandEconomyEnabled: boolean;
}

const round2 = (v: number) => Math.round(v * 100) / 100;

function mapHistory(history: TurnSnapshot[] | undefined): HistoryPoint[] {
  return (history ?? []).map((s) => ({ turn: s.turn, rate: s.rate }));
}

/**
 * Pop-weighted average of one state metric (value + trend), null-safe.
 *
 * Thin adapter over the shared helper: maps the per-state metric rows onto
 * `{ value, trend, population }` and rounds at this DTO's boundary. The
 * weighting rule itself lives in lib/metrics/populationWeightedAverage, shared
 * with the national Metrics page so the two cannot diverge again.
 */
function popWeighted(
  metrics: Array<{ _id: string; value?: number; trend?: number }>,
  populationByStateId: Map<string, number>
): { value: number | null; trend: number | null } {
  const { value, trend } = populationWeightedAverage(
    metrics.map((m) => ({
      value: m.value,
      trend: m.trend,
      population: populationByStateId.get(m._id) ?? 0,
    }))
  );
  return {
    value: value === null ? null : round2(value),
    trend: trend === null ? null : round2(trend),
  };
}

const ECONOMY_OUTLOOK_TTL_MS = 30_000;
const outlookCache = new Map<string, { expiresAt: number; data: CountryEconomyOutlook }>();
const outlookInflight = new Map<string, Promise<CountryEconomyOutlook>>();

/** Test / admin seam: drop cached country economy outlook snapshots. */
export function invalidateCountryEconomyOutlookCache(): void {
  outlookCache.clear();
  outlookInflight.clear();
}

export async function buildCountryEconomyOutlook(
  db: Db,
  countryId: CountryId
): Promise<CountryEconomyOutlook> {
  // Skip process-local caching when db has no database name (e.g. partial test mocks).
  if (typeof db.databaseName !== "string" || db.databaseName.length === 0) {
    return computeCountryEconomyOutlook(db, countryId);
  }
  const key = `${db.databaseName}:${countryId}`;
  const now = Date.now();
  const cached = outlookCache.get(key);
  if (cached && now < cached.expiresAt) return cached.data;
  const inflight = outlookInflight.get(key);
  if (inflight) return inflight;
  const promise = computeCountryEconomyOutlook(db, countryId)
    .then((data) => {
      outlookCache.set(key, { expiresAt: Date.now() + ECONOMY_OUTLOOK_TTL_MS, data });
      return data;
    })
    .finally(() => {
      outlookInflight.delete(key);
    });
  outlookInflight.set(key, promise);
  return promise;
}

async function computeCountryEconomyOutlook(
  db: Db,
  countryId: CountryId
): Promise<CountryEconomyOutlook> {
  const exchangeApiKey = getExchangeApiKey(countryId);
  const { bankId } = await getMonetaryPolicyScope(db, countryId);

  const [bank, budget, states, gameState, exchangeRate, snapshot, sectorMix, gameConfig] =
    await Promise.all([
      centralBanksCollection(db).findOne(
        { _id: bankId },
        {
          projection: {
            primeRate: 1,
            lastRateChangeTurn: 1,
            chairCharacterName: 1,
            gdpGrowthHistory: 1,
            inflationHistory: 1,
            interestRateHistory: 1,
          },
        }
      ),
      federalBudgetCollection(db).findOne(
        { _id: getNationalBudgetId(countryId) } as { _id: "federal" },
        {
          projection: {
            gdp: 1,
            gdpSmoothed: 1,
            revenue: 1,
            spending: 1,
            debt: 1,
            creditRating: 1,
            debtToGdpRatio: 1,
            treasuryBalance: 1,
            investorConfidence: 1,
            imfSovereignBailoutActive: 1,
            sovereignRiskAnchor: 1,
            sovereignCrisisState: 1,
            crisisChoice: 1,
            lastDefaultTurn: 1,
            economicFactors: 1,
            stateOwnershipConcentration: 1,
            countryId: 1,
          },
        }
      ),
      statesCollection(db)
        .find({ countryId })
        .project<Pick<State, "_id" | "name" | "gdp" | "population">>({
          name: 1,
          gdp: 1,
          population: 1,
        })
        .toArray(),
      getGameState(db),
      exchangeRatesCollection(db).findOne({ _id: countryId }, { projection: { rate: 1 } }),
      exchangeApiKey
        ? stockExchangeSnapshotsCollection(db).findOne(
            { _id: exchangeApiKey },
            { projection: { exchangeName: 1, listings: 1 } }
          )
        : Promise.resolve(null),
      aggregateCountrySectorMix(db, countryId),
      gameConfigCollection(db).findOne(
        { _id: "default" },
        { projection: { commandEconomyEnabled: 1, interstateMoneyWiringEnabled: 1 } }
      ),
    ]);

  const currentTurn = gameState?.currentTurn ?? 0;
  const [stateMetrics, budgetAccounts] = await Promise.all([
    macroMetricsCollection(db)
      .find({ _id: { $in: states.map((s) => s._id) } })
      .project<{
        _id: string;
        economic?: {
          unemploymentRate?: { value?: number; trend?: number };
          medianIncome?: { value?: number; trend?: number };
        };
      }>({ "economic.unemploymentRate": 1, "economic.medianIncome": 1 })
      .toArray(),
    budget
      ? loadBudgetDisplayAccounts(
          db,
          budget,
          countryId,
          currentTurn,
          gameConfig?.interstateMoneyWiringEnabled === true
        )
      : null,
  ]);
  const currentYear = gameState?.currentYear ?? null;
  const commandEconomyEnabled = gameConfig?.commandEconomyEnabled === true;
  const plannedEconomy = presentPlannedEconomy(
    countryId,
    currentYear,
    commandEconomyEnabled,
    budget?.economicFactors
  );
  const gdp = aggregateNationalGdp(states);
  const populationByStateId = new Map(states.map((s) => [s._id, s.population ?? 0]));
  const medianIncome = popWeighted(
    stateMetrics.map((m) => ({
      _id: m._id,
      value: m.economic?.medianIncome?.value,
      trend: m.economic?.medianIncome?.trend,
    })),
    populationByStateId
  );
  const persistedHouseholdPriceIndex = budget?.economicFactors?.householdPriceIndex;
  const householdPriceIndex =
    typeof persistedHouseholdPriceIndex === "number" &&
    Number.isFinite(persistedHouseholdPriceIndex) &&
    persistedHouseholdPriceIndex > 0
      ? persistedHouseholdPriceIndex
      : HOUSEHOLD_PRICE_INDEX_BASELINE;

  const gdpGrowthHistory = mapHistory(bank?.gdpGrowthHistory);
  // The budget's growth figure is the live rate (it moves at the :30 half tick
  // as well as each turn); the history stays the hourly chart series.
  const budgetGdpGrowth = budget?.economicFactors?.gdpGrowth;
  const liveGdpGrowth =
    typeof budgetGdpGrowth === "number" && Number.isFinite(budgetGdpGrowth)
      ? budgetGdpGrowth
      : null;
  const inflationHistory = mapHistory(bank?.inflationHistory);
  const primeRateHistory = mapHistory(bank?.interestRateHistory);

  const listings = snapshot?.listings ?? [];
  // Anchored, so this matches the total on the stock market page this card links
  // to. The raw sum added currencies together: the Nikkei read 445x its anchored
  // total, and the NYSE literally added GBP listings to USD ones.
  // See lib/stockExchange/aggregate.
  const stockMarketCap = snapshot ? aggregateExchangeTotals(listings).marketCap : null;

  const surplus = budgetAccounts ? federalSurplus(budgetAccounts) : null;
  const ratioGdp = budget ? resolveRatioGdp(budget) : 0;
  // Display only, but on the rollover's own bases: the same helper the budget
  // page's rate card and debt chart read, priced off the ladder rate before
  // premiums.
  const debtInputs = budget && ratioGdp > 0 ? sovereignInputsFromBudget(budget) : null;
  const debtRate = debtInputs ? explainSovereignRate(debtInputs) : null;
  const debtPath = debtRate?.path ?? null;
  const debtOutlook = debtInputs && debtRate ? buildDebtOutlook(debtInputs, debtRate) : null;

  const publishedBoard = await readResetMetricBoard(db, countryId);
  const publishedObservations =
    publishedBoard.status === "ready"
      ? await readNationalMetricRollup(db, publishedBoard.board)
      : null;
  const unemployment =
    publishedBoard.status === "not_enabled"
      ? popWeighted(
          stateMetrics.map((m) => ({
            _id: m._id,
            value: m.economic?.unemploymentRate?.value,
            trend: m.economic?.unemploymentRate?.trend,
          })),
          populationByStateId
        )
      : { value: publishedObservations?.["01"]?.value ?? null, trend: null };

  return {
    countryId,
    currencyCode: getSeedCurrencyCode(countryId, gameState?.preset ?? DEFAULT_SEED_PRESET),
    currentTurn,
    pulse: {
      gdpMillions: gdp.gdpMillions,
      gdpPerCapita: round2(gdp.perCapita),
      gdpGrowth: {
        value: liveGdpGrowth ?? gdpGrowthHistory.at(-1)?.rate ?? null,
        history: gdpGrowthHistory,
      },
      inflation: {
        value: budget?.economicFactors?.inflationRate ?? inflationHistory.at(-1)?.rate ?? null,
        target: getInflationTarget(countryId, gameState?.currentYear),
        history: inflationHistory,
      },
      primeRate: {
        value: bank?.primeRate ?? null,
        heldTurns:
          bank?.lastRateChangeTurn != null
            ? Math.max(0, currentTurn - bank.lastRateChangeTurn)
            : null,
        neutral: getNeutralPrimeRate(countryId, gameState?.currentYear),
        history: primeRateHistory,
      },
      credit: {
        rating: budget?.creditRating ?? null,
        debtToGdpRatio: budget?.debtToGdpRatio ?? null,
        debtTrajectory: debtPath?.trajectory ?? null,
        ratioGdpMillions: ratioGdp > 0 ? round2(ratioGdp / 1_000_000) : null,
        primaryBalancePct:
          surplus != null && budgetAccounts && ratioGdp > 0
            ? round2(((surplus + budgetAccounts.spending.debtInterest) / ratioGdp) * 100)
            : null,
        stabilisingPrimaryBalancePct:
          debtPath === null ? null : round2(debtPath.stabilisingPrimaryBalanceToGdp * 100),
        debtPathBasisPct: debtRate === null ? null : round2(debtRate.afterImfCapRate * 100),
      },
    },
    realEconomy: {
      wageGrowth: budget?.economicFactors?.wageGrowth ?? null,
      tradeGrowth: budget?.economicFactors?.tradeGrowth ?? null,
      householdPriceIndex,
      unemployment,
      ...(unemployment.value == null
        ? {
            unemploymentPublication:
              publishedBoard.status === "stale" ? "awaiting_turn" : "unavailable",
          }
        : {}),
      medianIncome,
      realMedianIncome: householdPriceAdjustedValue(medianIncome.value, householdPriceIndex),
      // SP6: the Economy page is the statistics home — total population joins
      // the real-economy rows.
      population: states.reduce((sum, s) => sum + (s.population ?? 0), 0),
    },
    markets: {
      chairName: bank?.chairCharacterName ?? null,
      stockMarketCap,
      exchangeName: snapshot?.exchangeName ?? COUNTRY_CONFIGS[countryId].exchangeName ?? null,
      forexRate: exchangeRate?.rate ?? null,
      surplus,
      // Same denominator the stored `debtToGdpRatio` uses, so the two ratios in
      // this strip are comparable. Raw `budget.gdp` put them on different bases:
      // BR read 156.2% debt-to-GDP beside a GDP implying 142.9%.
      // See lib/budget/gdpDenominator.
      deficitToGdp: surplus != null && ratioGdp > 0 ? round2((surplus / ratioGdp) * 100) : null,
    },
    sectorMix,
    stateOwnership: {
      concentration: clampConcentration(budget?.stateOwnershipConcentration ?? 0),
      status: concentrationStatus(budget?.stateOwnershipConcentration ?? 0),
    },
    debt: debtOutlook
      ? {
          ...debtOutlook,
          effectiveRatePct: round2(debtOutlook.effectiveRatePct),
          projectedDebtToGdpPct: round2(debtOutlook.projectedDebtToGdpPct),
          stabilisingPrimaryBalancePct: round2(debtOutlook.stabilisingPrimaryBalancePct),
          basisRatePct: round2(debtOutlook.basisRatePct),
        }
      : null,
    plannedEconomy,
    currentYear,
    commandEconomyEnabled,
  };
}

import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { appendTurnHistory } from "./rules/turnHistory";
import type { Db } from "mongodb";
import type { TurnSnapshot } from "@/lib/db/types";

import { getNationalDocId } from "@/lib/constants/nationalScope";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getEraTrendGdpGrowth } from "@/lib/constants/monetaryEra";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { gdpWeightedGrowth } from "@/lib/country/nationalGdpGrowth";
import { FOREX_AND_MACRO_CHART_HISTORY_TURNS } from "@/lib/constants/turnTime";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";
import { getStatesCollection } from "@/lib/db/collections/states";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";

const HISTORY_CAP = FOREX_AND_MACRO_CHART_HISTORY_TURNS;

/**
 * Snapshot interest rate, inflation rate, and GDP growth for all countries
 * that have a central bank document. Called each turn.
 * All three histories are capped at HISTORY_CAP entries (5 in-game years).
 */
export async function snapshotInterestRateHistory(db: Db, turn: number): Promise<void> {
  return withTurnValueSettlement(db, "central-bank-history", turn, (db) =>
    snapshotInterestRateHistoryWork(db, turn)
  );
}

async function snapshotInterestRateHistoryWork(db: Db, turn: number): Promise<void> {
  const banks = await centralBanksCollection(db)
    .find({}, { projection: { _id: 1, countryId: 1, primeRate: 1, currentSavingsPressure: 1 } })
    .toArray();
  if (banks.length === 0) return;

  // World era: countries without a national metrics doc (layer-1) snapshot the
  // era-authored trend growth instead of a flat hardcoded 2.5 (which recorded
  // min=max=2.5 forever for RU/FR/IT/ES/SE/TR in historical worlds). Keyed on
  // the CURRENT in-game year so the trend graduates as the world advances;
  // absent → modern fallback (fail-safe).

  // Pre-collect budget IDs and national doc IDs for batching
  const budgetIdSet = new Set<string>();
  const nationalDocIdSet = new Set<string>();

  for (const bank of banks) {
    const countryId = bank.countryId as CountryId;
    const config = COUNTRY_CONFIGS[countryId];
    if (!config) continue;
    const budgetId = getNationalBudgetId(countryId);
    budgetIdSet.add(budgetId);
    const nationalDocId = getNationalDocId(countryId);
    if (nationalDocId) nationalDocIdSet.add(nationalDocId);
  }

  // Batch-fetch budgets and metrics
  const bankCountryIds = banks.map((b) => b.countryId as CountryId);
  const [gameState, budgets, nationalMetricsDocs, regionStates, regionMetrics] = await Promise.all([
    getGameStateCollection(db).then((collection) =>
      collection.findOne({ _id: "current" }, { projection: { currentYear: 1 } })
    ),
    budgetIdSet.size > 0
      ? getFederalBudgetCollection(db).then((collection) =>
          collection
            .find(
              { _id: { $in: Array.from(budgetIdSet) } },
              { projection: { "economicFactors.inflationRate": 1 } }
            )
            .toArray()
        )
      : Promise.resolve([]),
    nationalDocIdSet.size > 0
      ? macroMetricsCollection(db)
          .find(
            { _id: { $in: Array.from(nationalDocIdSet) } },
            { projection: { "economic.gdpGrowth.value": 1 } }
          )
          .toArray()
      : Promise.resolve([]),
    getStatesCollection(db).then((collection) =>
      collection
        .find({ countryId: { $in: bankCountryIds } }, { projection: { countryId: 1, gdp: 1 } })
        .toArray()
    ),
    macroMetricsCollection(db)
      .find(
        { countryId: { $in: bankCountryIds } },
        { projection: { countryId: 1, "economic.gdpGrowth.value": 1 } }
      )
      .toArray(),
  ]);
  const currentYear = gameState?.currentYear;
  const budgetById = new Map(budgets.map((b) => [b._id.toString(), b]));
  const metricsById = new Map(nationalMetricsDocs.map((m) => [m._id.toString(), m]));

  // Regional fallback for the countries with no national doc. Only ten
  // countries have one; the rest (FR, IT, ES, SE, TR, GR, AT, FI, the bloc)
  // were snapshotting the era trend constant every turn, so forexTurn and the
  // legitimacy collectors read a flat +4.5 for 240 turns while their regions
  // were live and varying. GDP-weighted mean of the country's regions, the
  // same quantity the national doc caches for the ten that have it.
  const regionGrowthById = new Map(
    regionMetrics.map((m) => [String(m._id), m.economic?.gdpGrowth?.value])
  );
  const regionRowsByCountry = new Map<string, Array<{ growth?: number; gdp: number }>>();
  for (const s of regionStates) {
    const rows = regionRowsByCountry.get(String(s.countryId)) ?? [];
    rows.push({ growth: regionGrowthById.get(String(s._id)), gdp: s.gdp ?? 0 });
    regionRowsByCountry.set(String(s.countryId), rows);
  }

  // `?? fallback` lets NaN through (typeof NaN === "number"). These
  // snapshots feed forexTurn on the next turn, so a single NaN here
  // re-poisons exchangeRates every turn forever — guard all reads.
  const finiteOr = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback;

  const ops = banks.map((bank) => {
    const countryId = bank.countryId as CountryId;

    const budgetId = getNationalBudgetId(countryId);
    const budget = budgetById.get(budgetId);
    const inflationRate = finiteOr(budget?.economicFactors?.inflationRate, 2.5);

    const nationalDocId = getNationalDocId(countryId);
    const nationalMetricsDoc = nationalDocId ? metricsById.get(nationalDocId) : null;
    const nationalGrowth = nationalMetricsDoc?.economic?.gdpGrowth?.value;
    const regionalGrowth = gdpWeightedGrowth(regionRowsByCountry.get(String(countryId)) ?? []);
    const gdpGrowth = finiteOr(
      nationalGrowth,
      finiteOr(regionalGrowth, getEraTrendGdpGrowth(countryId, currentYear) ?? 2.5)
    );

    const ratePoint: TurnSnapshot = { turn, rate: finiteOr(bank.primeRate, 0) };
    const inflationPoint: TurnSnapshot = { turn, rate: inflationRate };
    const gdpPoint: TurnSnapshot = { turn, rate: gdpGrowth };
    const savingsPoint: TurnSnapshot = { turn, rate: finiteOr(bank.currentSavingsPressure, 0) };

    return {
      updateOne: {
        filter: { _id: bank._id },
        update: [
          {
            $set: {
              interestRateHistory: appendTurnHistory("interestRateHistory", ratePoint, HISTORY_CAP),
              inflationHistory: appendTurnHistory("inflationHistory", inflationPoint, HISTORY_CAP),
              gdpGrowthHistory: appendTurnHistory("gdpGrowthHistory", gdpPoint, HISTORY_CAP),
              savingsFlowHistory: appendTurnHistory(
                "savingsFlowHistory",
                savingsPoint,
                HISTORY_CAP
              ),
            },
          },
        ],
      },
    };
  });

  await centralBanksCollection(db).bulkWrite(ops);
}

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
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { statesCollection } from "@/lib/db/repositories/states";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";

const HISTORY_CAP = FOREX_AND_MACRO_CHART_HISTORY_TURNS;
const COUNTRY_IDS = Object.keys(COUNTRY_CONFIGS) as CountryId[];
const BUDGET_IDS = COUNTRY_IDS.map(getNationalBudgetId);
const NATIONAL_METRIC_IDS = COUNTRY_IDS.flatMap((id) => getNationalDocId(id) ?? []);

/**
 * Snapshot interest rate, inflation rate, and GDP growth for all countries
 * that have a central bank document. Called each turn.
 * All three histories are capped at HISTORY_CAP entries (5 in-game years).
 */
export async function snapshotInterestRateHistory(rootDb: Db, turn: number): Promise<void> {
  const [banks, gameState, budgets, regionStates, metrics] = await Promise.all([
    centralBanksCollection(rootDb)
      .find({}, { projection: { countryId: 1, primeRate: 1, currentSavingsPressure: 1 } })
      .toArray(),
    gameStateCollection(rootDb).findOne({ _id: "current" }, { projection: { currentYear: 1 } }),
    federalBudgetCollection(rootDb)
      .find(
        { _id: { $in: BUDGET_IDS } },
        {
          projection: {
            "economicFactors.inflationRate": 1,
            "economicFactors.expectedInflation": 1,
          },
        }
      )
      .toArray(),
    statesCollection(rootDb)
      .find({}, { projection: { countryId: 1, gdp: 1 } })
      .toArray(),
    macroMetricsCollection(rootDb)
      .find(
        { $or: [{ _id: { $in: NATIONAL_METRIC_IDS } }, { countryId: { $exists: true } }] },
        { projection: { countryId: 1, "economic.gdpGrowth.value": 1 } }
      )
      .toArray(),
  ]);
  const currentYear = gameState?.currentYear;
  const budgetById = new Map(budgets.map((b) => [b._id.toString(), b]));
  const metricsById = new Map(metrics.map((m) => [m._id.toString(), m]));
  const bankCountries = new Set<string>(banks.map((bank) => bank.countryId));
  // Regional fallback for the countries with no national doc. Only ten
  // countries have one; the rest (FR, IT, ES, SE, TR, GR, AT, FI, the bloc)
  // were snapshotting the era trend constant every turn, so forexTurn and the
  // legitimacy collectors read a flat +4.5 for 240 turns while their regions
  // were live and varying. GDP-weighted mean of the country's regions, the
  // same quantity the national doc caches for the ten that have it.
  const regionGrowthById = new Map(
    metrics
      .filter((m) => m.countryId && bankCountries.has(m.countryId))
      .map((m) => [String(m._id), m.economic?.gdpGrowth?.value])
  );
  const regionRowsByCountry = new Map<string, Array<{ growth?: number; gdp: number }>>();
  for (const s of regionStates) {
    const rows = regionRowsByCountry.get(String(s.countryId)) ?? [];
    rows.push({ growth: regionGrowthById.get(String(s._id)), gdp: s.gdp ?? 0 });
    regionRowsByCountry.set(String(s.countryId), rows);
  }

  // `?? fallback` lets NaN through (typeof NaN === "number"). These
  // snapshots feed forexTurn on the next turn, so a single NaN here
  // re-poisons exchangeRates every turn forever - guard all reads.
  const finiteOr = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback;

  const ops = banks.map((bank) => {
    const countryId = bank.countryId as CountryId;

    const budgetId = getNationalBudgetId(countryId);
    const budget = COUNTRY_CONFIGS[countryId] ? budgetById.get(budgetId) : undefined;
    const inflationRate = finiteOr(budget?.economicFactors?.inflationRate, 2.5);
    const expectedInflation = finiteOr(budget?.economicFactors?.expectedInflation, inflationRate);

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
    const expectedInflationPoint: TurnSnapshot = { turn, rate: expectedInflation };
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
              expectedInflationHistory: appendTurnHistory(
                "expectedInflationHistory",
                expectedInflationPoint,
                HISTORY_CAP
              ),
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

  await withTurnValueSettlement(rootDb, "central-bank-history", turn, async (db) => {
    if (ops.length > 0) await centralBanksCollection(db).bulkWrite(ops);
  });
}

/**
 * Mirror trade growth from FederalBudget to CentralBank.
 *
 * The forex phase reads all macro indicators from centralBanks to avoid
 * multi-collection reads during rate computation. This mirror copies
 * FederalBudget.economicFactors.tradeGrowth -> CentralBank.tradeGrowth once per
 * turn during national aggregation.
 *
 * `tradeGrowth` is a percentage (unit-agnostic), so the mirror copies the value
 * verbatim. Both sides live in the same country's namespace (federal budget <->
 * central bank), so no FX conversion is needed even though the budget is in
 * country currency.
 *
 * It also turns the last settled market's paid trade into the balance pressure the
 * FX target reads. Background countries get theirs from the macro kernel instead.
 */

import type { Db } from "mongodb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { getPresetMonetaryScope } from "@/lib/monetaryPolicy/presetMonetaryScope";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { getBankId } from "@/lib/centralBank/helpers";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { producerMarketOutcomesCollection } from "@/lib/db/repositories/producerMarketOutcomes";
import { paidTradePressure, type PaidTrade } from "@/lib/currency/rules/paidTradePressure";

export interface TradeGrowthMirrorResult {
  countriesUpdated: number;
}

/** Oldest settled market still worth reading, in turns. */
const PAID_TRADE_MAX_AGE = 3;

async function loadPaidTradePressure(
  db: Db,
  turn: number
): Promise<(countryId: string, gdpLocal: number) => number | null> {
  const outcome = await producerMarketOutcomesCollection<{
    turn: number;
    paidTrade?: Record<string, PaidTrade>;
    backgroundTrade?: Record<string, unknown>;
  }>(db).findOne(
    { turn: { $gte: turn - PAID_TRADE_MAX_AGE, $lte: turn }, paidTrade: { $exists: true } },
    { sort: { turn: -1 }, projection: { turn: 1, paidTrade: 1, backgroundTrade: 1 } }
  );
  const trade = outcome?.paidTrade;
  if (!trade) return () => null;
  const [rates, banks] = await Promise.all([
    exchangeRatesCollection(db)
      .find({}, { projection: { countryId: 1, rate: 1 } })
      .toArray(),
    centralBanksCollection(db)
      .find({}, { projection: { countryId: 1, backgroundTradePressure: 1 } })
      .toArray(),
  ]);
  const rateOf = new Map(rates.map((r) => [String(r.countryId), r.rate]));
  const priorOf = new Map(banks.map((b) => [String(b.countryId), b.backgroundTradePressure]));
  return (countryId, gdpLocal) => {
    const own = trade[countryId];
    if (!own || outcome.backgroundTrade?.[countryId]) return null;
    const rate = rateOf.get(countryId) ?? 0;
    return paidTradePressure({
      trade: own,
      gdpAnchor: rate > 0 ? gdpLocal / rate : 0,
      prior: priorOf.get(countryId),
    });
  };
}

/**
 * For each forex-active country, read tradeGrowth from the federal budget
 * and write it to the central bank document.
 *
 * If no budget is found for a country, tradeGrowth defaults to 0 (neutral).
 */
export async function mirrorTradeGrowth(db: Db, turn: number): Promise<TradeGrowthMirrorResult> {
  const countries = getPresetMonetaryScope(
    await getGameStatePresetOrDefault(db)
  ).centralBankCountries;
  // Build budget IDs for all forex-active countries
  const budgetIdSet = new Set<string>();
  for (const countryId of countries) {
    const config = COUNTRY_CONFIGS[countryId];
    if (!config) continue;
    const budgetId = getNationalBudgetId(countryId);
    budgetIdSet.add(budgetId);
  }

  // Batch-fetch all relevant budgets
  const budgets =
    budgetIdSet.size > 0
      ? await (
          await getFederalBudgetCollection(db)
        )
          .find(
            { _id: { $in: Array.from(budgetIdSet) } },
            { projection: { "economicFactors.tradeGrowth": 1, gdp: 1 } }
          )
          .toArray()
      : [];
  const budgetById = new Map(budgets.map((b) => [b._id.toString(), b]));

  const pressureOf = await loadPaidTradePressure(db, turn);
  const bulkOps: Array<{
    updateOne: {
      filter: { _id: string };
      update: {
        $set: { tradeGrowth: number; backgroundTradePressure?: number; updatedAt: Date };
      };
    };
  }> = [];

  for (const countryId of countries) {
    const config = COUNTRY_CONFIGS[countryId];
    if (!config) continue;

    const budgetId = getNationalBudgetId(countryId);
    const budget = budgetById.get(budgetId);
    const tradeGrowth = budget?.economicFactors?.tradeGrowth ?? 0;

    const pressure = pressureOf(countryId, budget?.gdp ?? 0);
    bulkOps.push({
      updateOne: {
        filter: { _id: getBankId(countryId) },
        update: {
          $set: {
            tradeGrowth,
            ...(pressure != null ? { backgroundTradePressure: pressure } : {}),
            updatedAt: new Date(),
          },
        },
      },
    });
  }

  if (bulkOps.length > 0) {
    await centralBanksCollection(db).bulkWrite(bulkOps as never);
  }

  return { countriesUpdated: bulkOps.length };
}

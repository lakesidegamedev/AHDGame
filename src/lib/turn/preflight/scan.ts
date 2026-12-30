import type { Db } from "mongodb";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import {
  federalBudgetCollection,
  withNationalBudgetCountry,
} from "@/lib/db/repositories/federalBudget";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { withAuthoredEraRates } from "@/lib/currency/corporationCapital";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { evaluateTurnPreflight, type TurnPreflightFinding } from "./rules";

type PreflightConfig = { producerMarketLiveFromTurn?: number | null } | null | undefined;
type PreflightGameState = { preset?: string | null } | null | undefined;

/**
 * True when the funded producer market settles this turn. Same test as the
 * corporation phase (`producerTurn >= liveFromTurn` in corporation/index.ts).
 */
export function isFundedTurn(turn: number, config: PreflightConfig): boolean {
  const liveFrom = config?.producerMarketLiveFromTurn;
  return typeof liveFrom === "number" && Number.isSafeInteger(liveFrom) && turn >= liveFrom;
}

/**
 * Reads the live records the funded producer market values and returns the
 * findings of the pre-turn data check. Runs before the turn's first phase so a
 * record that would stop a phase is reported with the game state still clean.
 *
 * Uses the same currency and rate rules as buildCorporationLookups and
 * fundedProducerReadBasis, so the check cannot drift from what the funded turn
 * actually values. Cost is three small projected reads (central banks, federal
 * budgets, exchange rates).
 */
export async function scanTurnPreflight(
  db: Db,
  input: {
    turn: number;
    config: PreflightConfig;
    gameState: PreflightGameState;
    /** False when this turn skips the corporation phase (economy pause, sim profile). */
    corporationPhaseRuns?: boolean;
  }
): Promise<TurnPreflightFinding[]> {
  if (input.corporationPhaseRuns === false) return [];
  if (!isFundedTurn(input.turn, input.config)) return [];

  const [storedBudgets, rateRows, banks] = await Promise.all([
    federalBudgetCollection<{ _id: string; countryId?: string; currencyCode?: string }>(db)
      .find({}, { projection: { _id: 1, countryId: 1, currencyCode: 1 } })
      .toArray(),
    exchangeRatesCollection<{ currencyCode: string; rate: number }>(db)
      .find({}, { projection: { currencyCode: 1, rate: 1 } })
      .toArray(),
    centralBanksCollection<{
      _id: unknown;
      countryId?: string;
      externalBroadMoney?: number;
    }>(db)
      .find({}, { projection: { _id: 1, countryId: 1, externalBroadMoney: 1 } })
      .toArray(),
  ]);

  const countryCurrency = new Map<string, string>();
  for (const stored of storedBudgets) {
    const budget = withNationalBudgetCountry(stored);
    if (!budget.countryId) continue;
    const code = resolveCountryCurrencyCode(budget);
    if (code) countryCurrency.set(String(budget.countryId), code);
  }

  const liveRates = new Map<CurrencyCode, number>(
    rateRows.map((row) => [row.currencyCode as CurrencyCode, row.rate])
  );
  const rates = withAuthoredEraRates(liveRates, resolvePresetIdFromGameState(input.gameState));

  return evaluateTurnPreflight({
    fundedTurn: true,
    countryCurrency,
    rates: new Map<string, number>(rates),
    centralBanks: banks.map((bank) => ({
      id: String(bank._id),
      countryId: bank.countryId ?? null,
      externalBroadMoney: bank.externalBroadMoney ?? null,
    })),
  });
}

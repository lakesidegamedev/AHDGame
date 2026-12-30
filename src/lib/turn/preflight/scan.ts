import type { Db } from "mongodb";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import {
  federalBudgetCollection,
  withNationalBudgetCountry,
} from "@/lib/db/repositories/federalBudget";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";
import { producerEconomyTurnsCollection } from "@/lib/db/repositories/producerEconomyTurns";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { withAuthoredEraRates } from "@/lib/currency/corporationCapital";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import type { ProducerOpeningMarker } from "@/lib/market/producerMarket/liveMode";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import {
  BOND_MATURITY_WAVE_WARN_THRESHOLD,
  evaluateTurnPreflight,
  type PreflightProducerTurn,
  type TurnPreflightFinding,
} from "./rules";

type PreflightConfig = { producerMarketLiveFromTurn?: number | null } | null | undefined;
type PreflightGameState =
  | {
      preset?: string | null;
      worldEpochId?: string | null;
      producerOpening?: ProducerOpeningMarker | null;
    }
  | null
  | undefined;

/**
 * True when the funded producer market settles this turn. Same test as the
 * corporation phase (`producerTurn >= liveFromTurn` in corporation/index.ts).
 */
export function isFundedTurn(turn: number, config: PreflightConfig): boolean {
  const liveFrom = config?.producerMarketLiveFromTurn;
  return typeof liveFrom === "number" && Number.isSafeInteger(liveFrom) && turn >= liveFrom;
}

/**
 * Reads the live records the funded producer market and bond turn process and
 * returns the findings of the pre-turn data check. Runs before the turn's first
 * phase so a record that would stop a phase is reported with the game state
 * still clean.
 *
 * Uses the same currency, rate, opening-turn, and wallet/corporation cash rules
 * as the turn engine so the check cannot drift from what the turn actually
 * executes. Every read is projected (or limit-capped for the bond wave check).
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

  const worldEpoch =
    typeof input.gameState?.worldEpochId === "string" && input.gameState.worldEpochId.length > 0
      ? input.gameState.worldEpochId
      : null;

  const [storedBudgets, rateRows, banks, corporations, dueBondCount, lastTurns, wallets] =
    await Promise.all([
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
      corporationsCollection<{
        _id: unknown;
        countryId?: string;
        liquidCurrencyCode?: string;
        liquidCapital?: number;
      }>(db)
        .find({}, { projection: { _id: 1, countryId: 1, liquidCurrencyCode: 1, liquidCapital: 1 } })
        .toArray(),
      bondsCollection(db).countDocuments(
        { matured: false, defaulted: { $ne: true }, maturityTurn: { $lte: input.turn } },
        { limit: BOND_MATURITY_WAVE_WARN_THRESHOLD + 1 }
      ),
      worldEpoch
        ? producerEconomyTurnsCollection<{ _id: string; turn: number; status?: string }>(db)
            .find({ worldEpoch, turn: { $lt: input.turn } }, { projection: { turn: 1, status: 1 } })
            .sort({ turn: -1 })
            .limit(1)
            .toArray()
        : Promise.resolve([]),
      worldEpoch
        ? producerEconomyAccountsCollection<{
            _id: unknown;
            currency?: string;
            cash?: number;
          }>(db)
            .find({ worldEpoch }, { projection: { _id: 1, currency: 1, cash: 1 } })
            .toArray()
        : Promise.resolve([]),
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

  const lastTurnRow = lastTurns[0];
  const lastProducerTurn: PreflightProducerTurn | null = lastTurnRow
    ? { turn: lastTurnRow.turn, status: lastTurnRow.status ?? null }
    : null;

  const opening = input.gameState?.producerOpening;
  const storedOpeningTurn =
    worldEpoch && opening && opening.worldEpoch === worldEpoch ? opening.turn : null;

  return evaluateTurnPreflight({
    turn: input.turn,
    fundedTurn: true,
    countryCurrency,
    rates: new Map<string, number>(rates),
    centralBanks: banks.map((bank) => ({
      id: String(bank._id),
      countryId: bank.countryId ?? null,
      externalBroadMoney: bank.externalBroadMoney ?? null,
    })),
    lastProducerTurn,
    storedOpeningTurn,
    producerWallets: wallets.map((wallet) => ({
      id: String(wallet._id),
      currency: wallet.currency ?? null,
      cash: wallet.cash ?? null,
    })),
    corporations: corporations.map((corp) => ({
      id: String(corp._id),
      countryId: corp.countryId ?? null,
      liquidCurrencyCode: corp.liquidCurrencyCode ?? null,
      liquidCapital: corp.liquidCapital ?? null,
    })),
    dueBondCount,
  });
}

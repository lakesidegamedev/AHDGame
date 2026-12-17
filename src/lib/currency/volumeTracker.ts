/**
 * How player currency trading moves exchange rates. computeCurrencyVolumes sums
 * buy and sell volume per currency from the last VOLUME_LOOKBACK_TURNS turns of
 * trade history, normalized to internal units, and feeds the net buy minus sell
 * pressure into the rate formula.
 */
/**
 * Compute gross buy/sell volume per currency from trade history.
 *
 * Both `buyVolume24` and `sellVolume24` are in internal (₳) units. Using
 * `trade.amount` for both sides would leave volumes as mixed denominations and
 * bias net pressure.
 *
 * Normalization: `internal = amount / rate_of_fromCurrency` per trade, attributed
 * to both sides (sell on fromCurrency, buy on toCurrency). Keeps
 * VOLUME_PRESSURE_SENSITIVITY unit-agnostic so `netVolume = buy - sell` is a real
 * directional signal.
 */

import { euroTradeCurrency, type EuroMonetaryUnion } from "./euro/rules";
import type { Db } from "mongodb";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import type { TradeHistoryEntry } from "@/lib/db/types/tradeHistory";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { VOLUME_LOOKBACK_TURNS, FOREX_ACTIVE_CURRENCIES } from "@/lib/constants/currencies";
import type { VolumeInputs } from "./rateCalculation";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { tradeHistoryCollection } from "@/lib/db/repositories/tradeHistory";

/** Volume data keyed by currency code */
export type CurrencyVolumeMap = Record<CurrencyCode, VolumeInputs>;

/**
 * `knownRates` (currency code to rate) lets a caller that already read
 * exchangeRates skip the second read; omitted = read them here.
 */
export async function computeCurrencyVolumes(
  db: Db,
  currentTurn: number,
  union?: EuroMonetaryUnion,
  knownRates?: ReadonlyMap<string, number>
): Promise<CurrencyVolumeMap> {
  const lookbackStart = Math.max(1, currentTurn - VOLUME_LOOKBACK_TURNS);

  const [trades, rateByCode] = await Promise.all([
    tradeHistoryCollection(db)
      .find({ turn: { $gte: lookbackStart } })
      .toArray(),
    knownRates ??
      exchangeRatesCollection(db)
        .find({})
        .toArray()
        .then((rates) => new Map<string, number>(rates.map((r) => [r.currencyCode, r.rate]))),
  ]);

  // Each trader's signed net per currency, for how broad the net flow is.
  const netByTrader = new Map<string, Map<string, number>>();

  // Initialize all active currencies with zero volume
  const volumes: CurrencyVolumeMap = {} as CurrencyVolumeMap;
  for (const code of FOREX_ACTIVE_CURRENCIES) {
    volumes[code] = { buyVolume24: 0, sellVolume24: 0 };
  }

  for (const trade of trades) {
    const from = euroTradeCurrency(union, trade.fromCurrency, trade.turn);
    const to = euroTradeCurrency(union, trade.toCurrency, trade.turn);
    if (from === to) continue;

    // Normalize the trade's notional to internal units via fromCurrency rate.
    // Derivation: `amount` is in `from` units; `from_rate` is "from per internal",
    // so internal_value = amount / from_rate. Equivalently, this also equals
    // (amount * crossRate) / to_rate, i.e. the same internal value of the trade
    // regardless of which side you compute from — so both legs attribute the
    // same amount of directional pressure to their respective currencies.
    const fromRate = rateByCode.get(trade.fromCurrency) ?? 1;
    const internalValue = fromRate > 0 ? trade.amount / fromRate : trade.amount;

    if (volumes[from]) {
      volumes[from].sellVolume24 += internalValue;
    }
    if (volumes[to]) {
      volumes[to].buyVolume24 += internalValue;
    }

    const trader = trade.buyerCharacterId ? String(trade.buyerCharacterId) : "system";
    addTraderNet(netByTrader, from, trader, -internalValue);
    addTraderNet(netByTrader, to, trader, internalValue);
  }

  for (const [code, byTrader] of netByTrader) {
    const entry = volumes[code as CurrencyCode];
    if (!entry) continue;
    const breadth = effectiveTraderCount(byTrader.values());
    if (breadth != null) entry.effectiveTraders = breadth;
  }

  return volumes;
}

function addTraderNet(
  netByTrader: Map<string, Map<string, number>>,
  currency: string,
  trader: string,
  delta: number
): void {
  const byTrader = netByTrader.get(currency) ?? new Map<string, number>();
  byTrader.set(trader, (byTrader.get(trader) ?? 0) + delta);
  netByTrader.set(currency, byTrader);
}

/**
 * How many traders effectively stand behind a currency's net flow: the inverse
 * Herfindahl index of the contributions pointing the same way as the net. One
 * holder supplying nearly all of it reads as about 1, however many others
 * traded crumbs alongside. Null when the net flow is zero.
 */
export function effectiveTraderCount(traderNets: Iterable<number>): number | null {
  const nets = [...traderNets].filter((n) => Number.isFinite(n) && n !== 0);
  const total = nets.reduce((sum, n) => sum + n, 0);
  if (total === 0) return null;
  const aligned = nets.filter((n) => Math.sign(n) === Math.sign(total)).map(Math.abs);
  const sum = aligned.reduce((acc, n) => acc + n, 0);
  const sumSquares = aligned.reduce((acc, n) => acc + n * n, 0);
  return sumSquares > 0 ? (sum * sum) / sumSquares : null;
}

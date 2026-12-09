import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { getExchangeApiKey } from "@/lib/stockExchange/rules/exchangeRegistry";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { marketCapHistoryCollection } from "@/lib/db/repositories/marketCapHistory";
import { moneySupplySnapshotsCollection } from "@/lib/db/repositories/moneySupplySnapshots";
import { wealthListSnapshotsCollection } from "@/lib/db/repositories/wealthListSnapshots";
import type { MarketCapHistory } from "@/lib/db/types/marketCapHistory";
import type { WealthListSnapshot } from "@/lib/db/types/wealthListSnapshot";
import { homeCurrency } from "@/lib/moneySupply/rules/assemble";
import type { BoardLiquidity } from "./rules";

/**
 * What each country's board may price a lot against.
 *
 * One sweep for the whole turn: the latest money-supply row, the latest market-cap row,
 * the per-exchange wealth snapshots and the rate table. Money-supply components are native
 * and the other two are ₳, so both are converted with the same `local-per-₳` rates the
 * supply snapshot itself uses.
 */
export async function loadBoardLiquidity(
  db: Db,
  input: { countryIds: readonly string[]; preset?: string }
): Promise<Map<string, BoardLiquidity>> {
  const out = new Map<string, BoardLiquidity>();
  if (input.countryIds.length === 0) return out;

  const currencyByCountry = new Map<string, string>();
  const exchangeByCountry = new Map<string, string>();
  for (const countryId of input.countryIds) {
    currencyByCountry.set(countryId, homeCurrency(countryId as CountryId, input.preset));
    // Snapshots and per-exchange caps are keyed by the venue's apiKey ("nyse"), not its
    // display name.
    exchangeByCountry.set(countryId, getExchangeApiKey(countryId) ?? "nyse");
  }
  const currencies = [...new Set(currencyByCountry.values())];
  const exchanges = [...new Set(exchangeByCountry.values())];

  const latest = await moneySupplySnapshotsCollection<{ turn: number }>(db).findOne(
    {},
    { sort: { turn: -1 }, projection: { turn: 1 } }
  );

  const [supplyRows, capRow, wealthRows, rateRows] = await Promise.all([
    latest
      ? moneySupplySnapshotsCollection<{ currencyCode: string; corporateLiquid?: number }>(db)
          .find({ turn: latest.turn }, { projection: { currencyCode: 1, corporateLiquid: 1 } })
          .toArray()
      : Promise.resolve([]),
    marketCapHistoryCollection<Pick<MarketCapHistory, "globalMarketCap" | "exchangeCaps">>(
      db
    ).findOne({}, { sort: { turn: -1 }, projection: { globalMarketCap: 1, exchangeCaps: 1 } }),
    wealthListSnapshotsCollection<Pick<WealthListSnapshot, "_id" | "entries">>(db)
      .find({ _id: { $in: exchanges } }, { projection: { "entries.cashValue": 1 } })
      .toArray(),
    exchangeRatesCollection<{ currencyCode: string; rate?: number }>(db)
      .find({ currencyCode: { $in: currencies } }, { projection: { currencyCode: 1, rate: 1 } })
      .toArray(),
  ]);

  // One row per bank, so a currency shared by several banks is summed rather than replaced.
  const corporateByCurrency = new Map<string, number>();
  for (const row of supplyRows) {
    const cash = row.corporateLiquid ?? 0;
    if (!Number.isFinite(cash)) continue;
    corporateByCurrency.set(
      row.currencyCode,
      (corporateByCurrency.get(row.currencyCode) ?? 0) + cash
    );
  }

  const playerCashByExchange = new Map<string, number>();
  for (const row of wealthRows) {
    let total = 0;
    for (const entry of row.entries ?? []) {
      if (Number.isFinite(entry.cashValue)) total += entry.cashValue;
    }
    playerCashByExchange.set(row._id, total);
  }

  const rateByCurrency = new Map<string, number>();
  for (const row of rateRows) {
    if (row.rate != null && Number.isFinite(row.rate) && row.rate > 0) {
      rateByCurrency.set(row.currencyCode, row.rate);
    }
  }

  const marketCapByExchange = new Map<string, number>();
  for (const exchange of exchanges) {
    // A venue with no row of its own still shares the world's listed value.
    const cap = capRow?.exchangeCaps?.[exchange]?.marketCap ?? capRow?.globalMarketCap ?? 0;
    if (Number.isFinite(cap)) marketCapByExchange.set(exchange, cap);
  }

  for (const countryId of input.countryIds) {
    const currency = currencyByCountry.get(countryId)!;
    const exchange = exchangeByCountry.get(countryId)!;
    const rate = rateByCurrency.get(currency) ?? 1;
    out.set(countryId, {
      corporateCash: corporateByCurrency.get(currency) ?? 0,
      playerCash: (playerCashByExchange.get(exchange) ?? 0) * rate,
      marketCap: (marketCapByExchange.get(exchange) ?? 0) * rate,
    });
  }
  return out;
}

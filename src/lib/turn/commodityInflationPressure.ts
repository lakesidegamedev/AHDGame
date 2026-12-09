/**
 * DB loader shell for commodity inflation cost-push snapshots. Pure aggregation
 * and weighting formulas live in `./rules/commodityInflationPressure`.
 */
import type { Db } from "mongodb";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { commodityPriceHistoryCollection } from "@/lib/db/repositories/commodityPriceHistory";
import { loadReachableBooks } from "@/lib/trade/queries/loadReachableBooks";
import {
  buildCommodityPressureSnapshots,
  COMMODITY_INFLATION_LOOKBACK_TURNS,
  COMMODITY_INFLATION_SHORT_LOOKBACK_TURNS,
  type CommodityPressureSnapshot,
} from "./rules/commodityInflationPressure";

export {
  buildCommodityPressureSnapshots,
  commodityPressureForCountry,
  commodityShortagePressureForCountry,
  weightedMedian,
  type CommodityCountryTradeBook,
  type CommodityPressureSnapshot,
  type ReachableBooksLike,
} from "./rules/commodityInflationPressure";

/**
 * Load the current and lookback national prices for `priceTurn`. When both
 * half-year (24t) and quarter (12t) snapshots exist, both are attached so the
 * signal blends them 50/50 without extra DB round-trips; younger worlds fall
 * back cleanly to whichever window exists.
 */
export async function loadCommodityPressureSnapshots(
  db: Db,
  priceTurn: number
): Promise<CommodityPressureSnapshot[]> {
  const longLookbackTurn = priceTurn - COMMODITY_INFLATION_LOOKBACK_TURNS;
  const shortLookbackTurn = priceTurn - COMMODITY_INFLATION_SHORT_LOOKBACK_TURNS;
  const [commodityPriceDocs, history, reachableBooks] = await Promise.all([
    commodityPricesCollection(db)
      .find(
        {},
        {
          projection: {
            commodity: 1,
            basePrice: 1,
            nationalPrices: 1,
            nationalSupply: 1,
            nationalDemand: 1,
            globalSupply: 1,
            globalDemand: 1,
            latentShortageMultiple: 1,
            turn: 1,
            updatedAt: 1,
          },
        }
      )
      .toArray(),
    commodityPriceHistoryCollection(db)
      .find(
        { turn: { $in: [priceTurn, longLookbackTurn, shortLookbackTurn] } },
        { projection: { turn: 1, commodity: 1, nationalPrices: 1 } }
      )
      .toArray(),
    loadReachableBooks(db, priceTurn),
  ]);
  const historyAt = (turn: number) => history.filter((row) => row.turn === turn);
  const commodityPriceHistoryDocs = historyAt(priceTurn);
  const priorYearDocs = historyAt(longLookbackTurn);
  const priorQuarterDocs = historyAt(shortLookbackTurn);
  if (priorYearDocs.length > 0 && priorQuarterDocs.length > 0) {
    return buildCommodityPressureSnapshots(
      commodityPriceDocs,
      commodityPriceHistoryDocs,
      priorYearDocs,
      COMMODITY_INFLATION_LOOKBACK_TURNS,
      priorQuarterDocs,
      COMMODITY_INFLATION_SHORT_LOOKBACK_TURNS,
      reachableBooks
    );
  }
  const usableLookback =
    priorYearDocs.length > 0
      ? { docs: priorYearDocs, turns: COMMODITY_INFLATION_LOOKBACK_TURNS }
      : { docs: priorQuarterDocs, turns: COMMODITY_INFLATION_SHORT_LOOKBACK_TURNS };
  return buildCommodityPressureSnapshots(
    commodityPriceDocs,
    commodityPriceHistoryDocs,
    usableLookback.docs,
    usableLookback.turns,
    undefined,
    undefined,
    reachableBooks
  );
}

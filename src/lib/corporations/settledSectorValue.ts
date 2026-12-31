/**
 * What one site is worth, in anchor. The share price and every screen that shows book
 * value call this, so the two cannot disagree.
 */
import {
  FUNDED_VALUATION_PROFIT_TURNS,
  NPV_ANNUAL_DISCOUNT_RATE,
} from "@/lib/constants/corporations";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  BOOK_DEPRECIATION_FACTOR,
  sectorCapacityBookAnchor,
  type SectorBookValueInput,
} from "@/lib/corporations/sectorProfitBasis";
import { fundedSectorValueAnchor } from "@/lib/market/producerMarket/fundedValuationRules";
import {
  averageSettledProfit,
  type SettledProfitEntry,
} from "@/lib/market/producerMarket/rules/recentSettledProfit";

/**
 * The larger of the capitalized average of recent settled profit and the paid basis of
 * the plant. Null when the site has no settled profit yet.
 */
export function settledSectorValueAnchor(
  sector: SectorBookValueInput,
  profitHistory: readonly SettledProfitEntry[] | undefined,
  year: number | null | undefined,
  eraUnitScale: number
): number | null {
  if (!profitHistory?.length) return null;
  return fundedSectorValueAnchor({
    profitPerTurn: averageSettledProfit(profitHistory.slice(-FUNDED_VALUATION_PROFIT_TURNS)),
    bookFloorAnchor:
      sectorCapacityBookAnchor(sector, year, eraUnitScale) * BOOK_DEPRECIATION_FACTOR,
    turnsPerYear: TURNS_PER_YEAR,
    annualDiscountRate: NPV_ANNUAL_DISCOUNT_RATE,
  });
}

/**
 * Shell for funded valuation (gameConfig.fundedValuationStage >= 1): feeds one
 * funded sector's settled result to the rules in fundedValuationRules.ts.
 */
import type { CorporateSector } from "@/lib/db/types";
import { FUNDED_VALUATION_PROFIT_TURNS } from "@/lib/constants/corporations";
import { settledSectorValueAnchor } from "@/lib/corporations/settledSectorValue";
import { fundedRealOutputAnchor } from "@/lib/market/producerMarket/fundedValuationRules";
import type { FundedReceipt } from "@/lib/market/producerMarket/fundedSectorRules";
import {
  recordSettledProfit,
  type SettledProfitEntry,
} from "@/lib/market/producerMarket/rules/recentSettledProfit";

/**
 * Value (anchor) and real output (anchor at base prices) of one funded sector.
 * The value capitalizes the average of the last few settled turns' profit, so
 * one starved turn does not swing the share price; `profitHistory` is what the
 * sector stores for the next turn.
 */
export function fundedSectorValuation(args: {
  sector: CorporateSector;
  receipt: FundedReceipt;
  /** The funded sector result: settled revenue and every cost the sector carries, per turn. */
  result: { hourlyRevenue: number; costs: number; outputMixPriceAnchor?: number };
  currentTurn: number;
  currentYear: number | undefined;
  eraUnitScale: number;
}): { valueAnchor: number; realOutputAnchor: number; profitHistory: SettledProfitEntry[] } {
  const { sector, receipt, result } = args;
  // Own-site credit and charge are valuation only, set on the receipt when their stage is on.
  const profitPerTurn =
    result.hourlyRevenue -
    result.costs +
    (receipt.valuationCredit ?? 0) -
    (receipt.valuationCharge ?? 0);
  const profitHistory = recordSettledProfit(
    sector.valuationProfitHistory,
    receipt.turn ?? args.currentTurn,
    profitPerTurn,
    FUNDED_VALUATION_PROFIT_TURNS
  );
  return {
    valueAnchor:
      settledSectorValueAnchor(sector, profitHistory, args.currentYear, args.eraUnitScale) ?? 0,
    realOutputAnchor: fundedRealOutputAnchor(receipt.soldUnits, result.outputMixPriceAnchor ?? 0),
    profitHistory,
  };
}

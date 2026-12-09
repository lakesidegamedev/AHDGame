/** Resolves consumer-economy and extraction-rebalance demand baskets for one producer turn. */
import { CAPITAL_GOODS_BASKET } from "@/lib/market/producerMarket/capitalSpendRules";
import { HOUSEHOLD_CONSUMER_BASKET } from "@/lib/market/producerMarket/householdRules";
import { GOVERNMENT_COMMODITY_DEMAND } from "@/lib/market/governmentCommodityDemand";
import {
  CAPITAL_GOODS_EXPANSION_BASKET,
  CONSUMER_ECONOMY_BASKET,
  GOVERNMENT_CONSUMER_ECONOMY_DEMAND,
  blendGovernmentRows,
  blendWeights,
} from "@/lib/market/producerMarket/consumerEconomyRules";
import { resolveProducerDemandRebalance } from "@/lib/extraction/rules/extractionRebalance";

export function resolveProducerTurnDemandBaskets(input: {
  consumerShare: number;
  extractionRebalanceStage?: number;
  extractionRebalanceStartTurn?: number;
  turn: number;
}) {
  const { consumerShare } = input;
  return resolveProducerDemandRebalance({
    stage: input.extractionRebalanceStage,
    startTurn: input.extractionRebalanceStartTurn,
    turn: input.turn,
    householdBasket:
      consumerShare > 0
        ? blendWeights(HOUSEHOLD_CONSUMER_BASKET, CONSUMER_ECONOMY_BASKET, consumerShare)
        : HOUSEHOLD_CONSUMER_BASKET,
    governmentRows:
      consumerShare > 0
        ? blendGovernmentRows(
            GOVERNMENT_COMMODITY_DEMAND,
            GOVERNMENT_CONSUMER_ECONOMY_DEMAND,
            consumerShare
          )
        : GOVERNMENT_COMMODITY_DEMAND,
    capitalGoodsBasket:
      consumerShare > 0
        ? blendWeights(CAPITAL_GOODS_BASKET, CAPITAL_GOODS_EXPANSION_BASKET, consumerShare)
        : CAPITAL_GOODS_BASKET,
  });
}

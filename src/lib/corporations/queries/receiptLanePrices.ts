/**
 * What buyers paid per book lane on the turn a sector's receipt settled.
 *
 * Read by the turn engine's own id, `${worldEpoch}:${turn}`, never by sorting
 * on `turn`: the collection also holds a per-epoch share document with its own
 * `turn`, and has no `turn` index. Nothing is read when there is no fresh
 * receipt, no epoch, or the receipt is older than last turn.
 */
import type { Db } from "mongodb";
import { laneKeyOf } from "@/lib/market/producerMarket/laneKey";
import type { FundedBuyerDemandRow } from "@/lib/market/producerMarket/fundedBuyerDemandRules";
import { producerMarketOutcomesCollection } from "@/lib/db/repositories/producerMarketOutcomes";

export async function loadReceiptLanePrices(
  db: Db,
  args: {
    worldEpochId: string | null | undefined;
    receiptTurn: number | null | undefined;
    currentTurn: number;
  }
): Promise<{
  laneClearingPrices?: Readonly<Record<string, number | undefined>>;
  laneClearingTurn?: number;
  buyerDemand?: readonly FundedBuyerDemandRow[];
}> {
  const { worldEpochId, receiptTurn, currentTurn } = args;
  if (!worldEpochId || typeof receiptTurn !== "number" || !(receiptTurn >= currentTurn - 1))
    return {};
  const doc = await producerMarketOutcomesCollection<{
    _id: string;
    laneClearingPrices?: Record<string, number>;
    buyerDemand?: FundedBuyerDemandRow[];
  }>(db).findOne(
    { _id: `${worldEpochId}:${receiptTurn}` },
    { projection: { laneClearingPrices: 1, buyerDemand: 1 } }
  );
  return {
    ...(doc?.laneClearingPrices
      ? { laneClearingPrices: doc.laneClearingPrices, laneClearingTurn: receiptTurn }
      : {}),
    ...(doc?.buyerDemand ? { buyerDemand: doc.buyerDemand } : {}),
  };
}

export function receiptProductLanePrices(
  products: readonly { commodity: string; book: string }[],
  commodity: string,
  receiptTurn: number,
  priceTurn: number | undefined,
  prices: Readonly<Record<string, number | undefined>> | undefined
): { book: string; price: number }[] {
  if (priceTurn !== receiptTurn || !prices) return [];
  return [...new Set(products.filter((p) => p.commodity === commodity).map((p) => p.book))].flatMap(
    (book) => {
      const price = prices[laneKeyOf(commodity, book)];
      return typeof price === "number" && Number.isFinite(price) && price > 0
        ? [{ book, price }]
        : [];
    }
  );
}

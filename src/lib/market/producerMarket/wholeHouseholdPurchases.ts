import type { GridMarketSummary } from "@/lib/electricityNetwork/rules/types";
import { bookKey } from "./bookKey";
import type { ProducerTradeReceipt } from "./producerQuotes";
import type { SettleProducerMarketStageContext } from "./rules";

/** Commit whole purchases after each household's last route has cleared. */
export function reconcileWholeHouseholdPurchases(
  context: SettleProducerMarketStageContext,
  receipt: ProducerTradeReceipt,
  electricity: GridMarketSummary | undefined
): void {
  const { purchases } = context.wholePurchases;
  if (purchases.size === 0) return;
  if (
    context.input.deferWholePurchasesOnOverdraft &&
    [...context.cash.values()].some((cash) => cash < 0)
  )
    return;

  const orders = new Map(receipt.orders.map((order) => [order.id, order]));
  const offers = new Map(receipt.offers.map((offer) => [offer.id, offer]));
  const lineById = new Map(electricity?.lines.map((line) => [line.id, line]));
  const linkById = new Map(context.input.electricityNetwork?.links.map((link) => [link.id, link]));
  const changedPrices = new Set<string>();

  for (const purchase of purchases.values()) {
    // Decimal supply shares can sum to just below an integer.
    const nearest = Math.round(purchase.units);
    const tolerance = 8 * Number.EPSILON * purchase.units * purchase.fillCount;
    if (nearest > 0 && Math.abs(nearest - purchase.units) <= tolerance) continue;
    let excess = purchase.units - Math.floor(purchase.units);
    while (excess > 0 && purchase.tail.length > 0) {
      const { fill, suppliers } = purchase.tail.pop()!;
      const units = Math.min(fill.units, excess);
      if (!(units > 0)) continue;
      fill.reservedUnits = fill.units;
      fill.units -= units;
      excess -= units;

      const order = orders.get(fill.orderId)!;
      const buyer = context.orderResults.get(fill.orderId)!;
      const amount = units * fill.unitPrice;
      buyer.deliveredUnits = Math.max(0, buyer.deliveredUnits - units);
      buyer.cost = Math.max(0, buyer.cost - amount);
      context.cash.set(order.accountId, context.credited(order.accountId, amount));

      const key = bookKey(order.commodity, fill.spillBook ?? order.book);
      const observed = context.prices.get(key)!;
      observed.units -= units;
      observed.value = Math.max(0, observed.value - amount);
      changedPrices.add(key);

      let dispatched = units;
      if (fill.grid) {
        fill.grid.reservedDispatchedUnits = fill.grid.dispatchedUnits;
        fill.grid.dispatchedUnits *= fill.units / fill.reservedUnits;
        dispatched = fill.grid.reservedDispatchedUnits - fill.grid.dispatchedUnits;
      }
      for (const { offerId, share } of suppliers) {
        const offer = offers.get(offerId)!;
        const seller = context.offerResults.get(offerId)!;
        const supplierUnits = units * share;
        const supplierDispatch = dispatched * share;
        const refund = amount * share;
        seller.soldUnits = Math.max(0, seller.soldUnits - supplierDispatch);
        seller.deliveredUnits = Math.max(0, seller.deliveredUnits - supplierDispatch);
        seller.revenue = Math.max(0, seller.revenue - refund);
        context.debit(offer.accountId, refund);
        if (fill.units === 0) context.tradeCount--;

        const sellerCountry = offer.countryId;
        const buyerCountry = order.countryId;
        if (context.tracked && sellerCountry && buyerCountry && sellerCountry !== buyerCountry) {
          const key = JSON.stringify([sellerCountry, buyerCountry, order.commodity]);
          const retained = (context.deliveredAcross.get(key) ?? 0) - supplierUnits;
          if (retained > 0) context.deliveredAcross.set(key, retained);
          else context.deliveredAcross.delete(key);
          if (fill.grid)
            context.countryBookRow(sellerCountry, order.commodity).exports -=
              supplierDispatch - supplierUnits;
        }
      }

      if (electricity && fill.grid) {
        electricity.dispatched -= dispatched;
        electricity.delivered -= units;
        electricity.losses -= dispatched - units;
        let entry = dispatched;
        for (const id of fill.grid.path) {
          const line = lineById.get(id)!;
          const loss = entry * linkById.get(id)!.loss;
          line.dispatched -= entry;
          line.lossUnits -= loss;
          entry -= loss;
        }
      }
    }
  }

  for (const key of changedPrices) {
    const observed = context.prices.get(key)!;
    if (observed.units <= 0) context.prices.delete(key);
    else observed.unitPrice = observed.value / observed.units;
  }
  receipt.tradeCount = context.tradeCount;
}

import type { GridMarketSummary } from "@/lib/electricityNetwork/rules/types";
import { bookKey } from "./bookKey";
import { producerReleasedTradeFlows, type ProducerTradeReceipt } from "./producerQuotes";
import type { SettleProducerMarketStageContext } from "./rules";

type Fill = ProducerTradeReceipt["fills"][number];

/** Commit whole purchases after the household's last route has cleared. */
export function reconcileWholeHouseholdPurchases(
  context: SettleProducerMarketStageContext,
  receipt: ProducerTradeReceipt,
  electricity: GridMarketSummary | undefined
): void {
  if (!receipt.orders.some((order) => order.wholeUnits)) return;
  if (
    context.input.deferWholePurchasesOnOverdraft &&
    [...context.cash.values()].some((cash) => cash < 0)
  )
    return;
  const orderGroups = new Map(
    receipt.orders
      .filter((order) => order.wholeUnits)
      .map((order) => [order.id, JSON.stringify([order.accountId, order.commodity])])
  );
  const purchases = new Map<string, { units: number; fills: Fill[] }>();
  for (const fill of receipt.fills) {
    const group = orderGroups.get(fill.orderId);
    if (!group || fill.kind !== "sale") continue;
    const purchase = purchases.get(group) ?? { units: 0, fills: [] };
    purchase.units += fill.units;
    purchase.fills.push(fill);
    purchases.set(group, purchase);
  }

  const orders = new Map(receipt.orders.map((order) => [order.id, order]));
  const changedPrices = new Set<string>();
  for (const purchase of purchases.values()) {
    // Decimal supply shares can sum to just below an integer.
    const nearest = Math.round(purchase.units);
    const tolerance = 8 * Number.EPSILON * purchase.units * purchase.fills.length;
    if (nearest > 0 && Math.abs(nearest - purchase.units) <= tolerance) continue;
    let excess = purchase.units - Math.floor(purchase.units);
    for (let index = purchase.fills.length - 1; index >= 0 && excess > 0; index--) {
      const fill = purchase.fills[index];
      const units = Math.min(fill.units, excess);
      if (!(units > 0)) continue;
      fill.reservedUnits = fill.units;
      fill.units -= units;
      excess -= units;
      if (fill.grid) {
        fill.grid.reservedDispatchedUnits = fill.grid.dispatchedUnits;
        fill.grid.dispatchedUnits *= fill.units / fill.reservedUnits;
      }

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
    }
  }
  if (changedPrices.size === 0) return;
  for (const key of changedPrices) {
    const observed = context.prices.get(key)!;
    if (observed.units <= 0) context.prices.delete(key);
    else observed.unitPrice = observed.value / observed.units;
  }

  const lineById = new Map(electricity?.lines.map((line) => [line.id, line]));
  const linkById = new Map(context.input.electricityNetwork?.links.map((link) => [link.id, link]));
  for (const trade of producerReleasedTradeFlows(receipt)) {
    const dispatched = trade.dispatchedUnits ?? trade.units;
    const seller = context.offerResults.get(trade.offerId)!;
    seller.soldUnits = Math.max(0, seller.soldUnits - dispatched);
    seller.deliveredUnits = Math.max(0, seller.deliveredUnits - dispatched);
    seller.revenue = Math.max(0, seller.revenue - trade.amount);
    context.debit(trade.sellerAccountId, trade.amount);
    if (trade.fullyReleased) context.tradeCount--;

    const { sellerCountry, buyerCountry, commodity } = trade;
    if (context.tracked && sellerCountry && buyerCountry && sellerCountry !== buyerCountry) {
      const key = JSON.stringify([sellerCountry, buyerCountry, commodity]);
      const retained = (context.deliveredAcross.get(key) ?? 0) - trade.units;
      if (retained > 0) context.deliveredAcross.set(key, retained);
      else context.deliveredAcross.delete(key);
      if (trade.gridPath)
        context.countryBookRow(sellerCountry, commodity).exports -= dispatched - trade.units;
    }

    if (electricity && trade.gridPath) {
      electricity.dispatched -= dispatched;
      electricity.delivered -= trade.units;
      electricity.losses -= dispatched - trade.units;
      let entry = dispatched;
      for (const id of trade.gridPath) {
        const line = lineById.get(id)!;
        const loss = entry * linkById.get(id)!.loss;
        line.dispatched -= entry;
        line.lossUnits -= loss;
        entry -= loss;
      }
    }
  }
  receipt.tradeCount = context.tradeCount;
}

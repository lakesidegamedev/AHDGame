import type { ProducerOffer, ProducerTradeReceipt, PurchaseOrder } from "./producerQuotes";
import type { ProducerSupplyShare } from "./supplyPoolRules";

type Fill = ProducerTradeReceipt["fills"][number];
interface ReservedFill {
  fill: Fill;
  /** End of this fill within the household's running total for the commodity. */
  end: number;
  suppliers: readonly ProducerSupplyShare[];
}

interface HouseholdPurchase {
  units: number;
  fillCount: number;
  tail: ReservedFill[];
}

/** Keep supplier shares only for the quantity after the last whole unit. */
export class WholePurchaseReservations {
  readonly purchases = new Map<string, HouseholdPurchase>();
  private readonly byOrder = new WeakMap<PurchaseOrder, HouseholdPurchase>();

  record(order: PurchaseOrder, fill: Fill, suppliers: () => readonly ProducerSupplyShare[]): void {
    const purchase = this.byOrder.get(order) ?? this.forOrder(order);
    const previousWhole = Math.floor(purchase.units);
    const total = purchase.units + fill.units;
    const whole = Math.floor(total);
    if (whole > previousWhole) {
      // A later fill can move the whole boundary forward. Stock before it
      // is committed and will never be released.
      purchase.tail = purchase.tail.filter((row) => row.end > whole);
    }
    if (total > whole) purchase.tail.push({ fill, end: total, suppliers: suppliers() });
    purchase.units = total;
    purchase.fillCount++;
  }

  private forOrder(order: PurchaseOrder): HouseholdPurchase {
    const key = JSON.stringify([order.accountId, order.commodity]);
    const purchase = this.purchases.get(key) ?? { units: 0, fillCount: 0, tail: [] };
    this.purchases.set(key, purchase);
    this.byOrder.set(order, purchase);
    return purchase;
  }
}

/** Capture the exact seller mix before these offers are debited. */
export function directSupplyShares(
  offers: readonly ProducerOffer[],
  available: (id: string) => number,
  total: number
): ProducerSupplyShare[] {
  const suppliers: ProducerSupplyShare[] = [];
  for (const offer of offers) {
    const units = available(offer.id);
    if (units > 0) suppliers.push({ offerId: offer.id, share: units / total });
  }
  return suppliers;
}

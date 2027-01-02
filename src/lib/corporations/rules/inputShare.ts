import { ownSiteDeliveries, type OwnSiteReceipt } from "@/lib/corporations/ownSiteDeliveries";

/**
 * Share of a site's sales that went on inputs, 0 upward. Goods handed to the
 * company's own sites count as sales, or a supplier would look all cost. Null
 * when it sold nothing or bought nothing.
 */
export function inputShareOfSales(
  receipt: (OwnSiteReceipt & { revenue: number; inputsConsumed?: number }) | null | undefined
): number | null {
  if (!receipt) return null;
  const spent = receipt.inputsConsumed ?? 0;
  const value = receipt.revenue + (ownSiteDeliveries(receipt, receipt.turn)?.valueAnchor ?? 0);
  return spent > 0 && value > 0 ? spent / value : null;
}

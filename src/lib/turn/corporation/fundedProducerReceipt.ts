import type { ProducerSectorSettlement } from "@/lib/db/types/producerEconomy";
import type { FundedReceipt } from "@/lib/market/producerMarket/fundedSectorRules";

/** The funded receipt a sector's settlement publishes to its own accounts. */
export function fundedReceiptOf(
  r: Pick<
    ProducerSectorSettlement,
    | "revenue"
    | "profit"
    | "producedUnits"
    | "soldUnits"
    | "unsoldProductionCost"
    | "internalSupplyIncome"
    | "internalSupplyCharge"
    | "valuationCredit"
    | "valuationCharge"
  > &
    Partial<
      Pick<
        ProducerSectorSettlement,
        | "inputsConsumed"
        | "labourPaid"
        | "labourArrears"
        | "otherOperatingPaid"
        | "otherOperatingArrears"
        | "store"
      >
    > & { turn?: number },
  transitionSupport: number
): FundedReceipt {
  return {
    ...(r.turn != null ? { turn: r.turn } : {}),
    revenue: r.revenue,
    profit: r.profit,
    producedUnits: r.producedUnits,
    soldUnits: r.soldUnits,
    unsoldProductionCost: r.unsoldProductionCost ?? 0,
    transitionSupport,
    inputsConsumed: r.inputsConsumed ?? 0,
    labour: (r.labourPaid ?? 0) + (r.labourArrears ?? 0),
    siteOperating: (r.otherOperatingPaid ?? 0) + (r.otherOperatingArrears ?? 0),
    ...(r.store && r.store.goodsBoughtWholesale > 0
      ? { storeGoodsResold: r.store.goodsBoughtWholesale }
      : {}),
    // Priced own-site deliveries: without these the sector accounts show no charge or income.
    ...(r.internalSupplyIncome ? { internalSupplyIncome: r.internalSupplyIncome } : {}),
    ...(r.internalSupplyCharge ? { internalSupplyCharge: r.internalSupplyCharge } : {}),
    // Valuation only (fundedValuationOwnSiteCreditStage): never shown on a site's accounts.
    ...(r.valuationCredit ? { valuationCredit: r.valuationCredit } : {}),
    ...(r.valuationCharge ? { valuationCharge: r.valuationCharge } : {}),
  };
}

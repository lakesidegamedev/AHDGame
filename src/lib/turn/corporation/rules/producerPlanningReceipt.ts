import type { JointReceipt } from "@/lib/market/producerMarket/jointRunRules";

function positive(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Value own-site deliveries as sales for the next run's planning signals. */
export function producerPlanningReceipt(receipt: JointReceipt): JointReceipt {
  let units = 0;
  let value = 0;
  for (const product of receipt.products ?? []) {
    const delivered = positive(product.internalDeliveredUnits);
    units += delivered;
    value += delivered * (positive(product.captiveUnitValue) || positive(product.askingUnitPrice));
  }
  if (!(units > 0)) return receipt;
  return {
    activeUnits: receipt.activeUnits,
    producedUnits: receipt.producedUnits,
    offeredUnits: receipt.offeredUnits,
    soldUnits: positive(receipt.soldUnits) + units,
    revenue: (Number.isFinite(receipt.revenue) ? receipt.revenue : 0) + value,
    inputsConsumed: receipt.inputsConsumed,
    labourPaid: receipt.labourPaid,
    labourArrears: receipt.labourArrears,
    otherOperatingPaid: receipt.otherOperatingPaid,
    otherOperatingArrears: receipt.otherOperatingArrears,
    plannedRunShare: receipt.plannedRunShare,
    plannedUnits: receipt.plannedUnits,
    idleOperatingCost: receipt.idleOperatingCost,
    runCutBy: receipt.runCutBy,
    priorGlutTurns: receipt.priorGlutTurns,
    products: receipt.products,
  };
}

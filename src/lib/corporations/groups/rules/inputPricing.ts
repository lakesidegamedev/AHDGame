/** Group buyers pay the applicable benchmark for actual inputs, within their allocation. Public inputs retain their usual price. */
export interface GroupInputAllocation {
  units: number;
  marketFactor: number;
  /** Freight paid on these group deliveries, on the goods value's era basis. */
  freightAnchor?: number;
}
export function groupInputCost(
  units: number,
  basePrice: number,
  publicUnitPrice: number,
  allocation: GroupInputAllocation | undefined
): { cost: number; groupUnits: number } {
  const valid =
    allocation &&
    Number.isFinite(allocation.units) &&
    allocation.units > 0 &&
    Number.isFinite(allocation.marketFactor) &&
    allocation.marketFactor > 0;
  const groupUnits = valid ? Math.min(units, allocation.units) : 0;
  const groupUnitPrice = valid ? basePrice * allocation.marketFactor : publicUnitPrice;
  // Freight is billed per allocation, so a sector that consumes only part of it
  // pays only its share of the haul.
  const freight =
    valid && Number.isFinite(allocation.freightAnchor) && (allocation.freightAnchor ?? 0) > 0
      ? allocation.freightAnchor! * (allocation.units > 0 ? groupUnits / allocation.units : 0)
      : 0;
  return {
    cost: (units - groupUnits) * publicUnitPrice + groupUnits * groupUnitPrice + freight,
    groupUnits,
  };
}

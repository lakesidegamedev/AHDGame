/**
 * Pure bond-liquidation selector for NPP corporate treasuries.
 *
 * When a private NPP corporation drops below its operating cash target (or is
 * cash-cut on funded operations) while holding marketable bonds in its own
 * currency, it sells the lowest-yield holdings first back into the bond market
 * pool to restore liquidity without minting cash.
 */
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";

export interface HeldTreasuryBond {
  bondId: string;
  currencyCode: string;
  heldUnits: number;
  couponRate: number;
  marketPrice: number;
  issuerName?: string;
}

export interface BondLiquidationPick {
  bondId: string;
  units: number;
  proceedsLocal: number;
}

export function pickNppBondLiquidation(args: {
  cashLocal: number;
  targetCashLocal: number;
  currencyCode: string;
  poolCashLocal: number;
  holdings: readonly HeldTreasuryBond[];
}): BondLiquidationPick[] {
  const shortfall = args.targetCashLocal - args.cashLocal;
  if (!(shortfall > 0) || !Number.isFinite(shortfall)) return [];
  if (!(args.poolCashLocal > 0) || !Number.isFinite(args.poolCashLocal)) return [];

  const eligible = args.holdings
    .filter(
      (h) =>
        h.currencyCode === args.currencyCode &&
        Number.isFinite(h.heldUnits) &&
        h.heldUnits >= 1 &&
        Number.isFinite(h.marketPrice) &&
        h.marketPrice > 0
    )
    .sort((a, b) => a.couponRate / a.marketPrice - b.couponRate / b.marketPrice);

  let remainingNeed = shortfall;
  let remainingPool = args.poolCashLocal;
  const picks: BondLiquidationPick[] = [];

  for (const holding of eligible) {
    if (!(remainingNeed > 0) || !(remainingPool > 0)) break;
    const unitProceeds = BOND_UNIT_FACE_VALUE * holding.marketPrice;
    if (!(unitProceeds > 0)) continue;
    const unitsForNeed = Math.ceil(remainingNeed / unitProceeds);
    const unitsForPool = Math.floor(remainingPool / unitProceeds);
    const units = Math.min(Math.floor(holding.heldUnits), unitsForNeed, unitsForPool);
    if (units <= 0) continue;
    const proceedsLocal = Math.round(units * unitProceeds * 100) / 100;
    if (!(proceedsLocal > 0) || proceedsLocal > remainingPool) continue;
    picks.push({ bondId: holding.bondId, units, proceedsLocal });
    remainingNeed = Math.max(0, remainingNeed - proceedsLocal);
    remainingPool = Math.max(0, remainingPool - proceedsLocal);
  }

  return picks;
}

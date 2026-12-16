import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";

interface HolderIdentity {
  toString(): string;
}
interface Holder {
  corporationId?: HolderIdentity;
  characterId?: HolderIdentity;
  imperialCharacterId?: HolderIdentity;
  fundId?: HolderIdentity;
  nppId?: HolderIdentity;
  bankId?: HolderIdentity;
  saleIntentId?: HolderIdentity;
  bankTreasuryTradeId?: string;
  units: number;
}

/** A quote only: a caller must fence and revalidate the complete bond and all
 * settlement and underwriting claims before applying it. */
export function planBuyerBondRetirement<T extends Holder>(input: {
  buyerId: string;
  totalIssued: number;
  publicFloat: number;
  centralBankHoldings?: number;
  holders: readonly T[];
}):
  | {
      ok: true;
      buyerUnitsRetired: number;
      faceRetired: number;
      remainingTotalIssued: number;
      remainingHolders: T[];
      cashToBuyer: 0;
    }
  | { ok: false; reason: string } {
  const validUnits = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (
    !input.buyerId ||
    !validUnits(input.totalIssued) ||
    !validUnits(input.publicFloat) ||
    !validUnits(input.centralBankHoldings ?? 0)
  )
    return { ok: false, reason: "Invalid principal or units" };
  let units = input.publicFloat + (input.centralBankHoldings ?? 0);
  let buyerUnitsRetired = 0;
  const remainingHolders: T[] = [];
  for (const holder of input.holders) {
    if (!validUnits(holder.units) || holder.saleIntentId || holder.bankTreasuryTradeId)
      return { ok: false, reason: "Invalid or reserved holder units" };
    const owners = [
      holder.corporationId,
      holder.characterId,
      holder.imperialCharacterId,
      holder.fundId,
      holder.nppId,
      holder.bankId,
    ].filter((owner) => owner != null);
    if (owners.length !== 1) return { ok: false, reason: "Ambiguous holder identity" };
    units += holder.units;
    if (
      holder.corporationId?.toString() === input.buyerId ||
      holder.bankId?.toString() === input.buyerId
    )
      buyerUnitsRetired += holder.units;
    else remainingHolders.push(holder);
  }
  const totalFace = units * BOND_UNIT_FACE_VALUE;
  const faceRetired = buyerUnitsRetired * BOND_UNIT_FACE_VALUE;
  if (
    !Number.isSafeInteger(units) ||
    !Number.isSafeInteger(totalFace) ||
    !Number.isSafeInteger(faceRetired) ||
    totalFace !== input.totalIssued
  )
    return { ok: false, reason: "Outstanding principal does not match holder units" };
  return {
    ok: true,
    buyerUnitsRetired,
    faceRetired,
    remainingTotalIssued: input.totalIssued - faceRetired,
    remainingHolders,
    cashToBuyer: 0,
  };
}

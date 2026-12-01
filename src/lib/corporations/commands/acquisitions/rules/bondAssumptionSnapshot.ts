import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";

/** A candidate snapshot is evidence, not permission to move bonds.
 * Issuer-wide fences and the turn boundary are still required.
 */
export interface BondAssumptionCandidate {
  version: 1;
  worldEpochId: string;
  turn: number;
  offerId: string;
  targetId: string;
  buyerId: string;
  issuerCurrency: CurrencyIdentity;
  bonds: BondAssumptionBond[];
}

/** Presence and raw value are both recorded; missing and explicitly null differ. */
export interface CurrencyIdentity {
  countryPresent: boolean;
  country: string | null;
  currencyPresent: boolean;
  currency: string | null;
  resolvedCurrency: string;
}

export interface BondAssumptionBond {
  bondId: string;
  issuerId: string;
  denomination: CurrencyIdentity;
  principal: number;
  couponRate: number;
  issuedAtTurn: number;
  maturityTurn: number;
  maturityTurns: number;
  unsoldUnits: number;
  buyerHeldUnits: number;
}

export interface BondAssumptionObservation {
  worldEpochId: string;
  turn: number;
  offerId: string;
  targetId: string;
  buyerId: string;
  issuerCurrency: CurrencyIdentity;
  bonds: BondAssumptionBond[];
  /** Existing issuer incoming-funding lease, if any. */
  issuerFundingLeaseKey: string | null;
  /** Existing bank funding leases tied to this issuer or its bonds. */
  bankFundingLeaseKeys: readonly string[];
  /** Journal claims whose money or projections are not fully acknowledged. */
  unresolvedSettlementKeys: readonly string[];
  /** Bonds with an unsold issuer-specific underwriting mandate. */
  pendingUnderwritingBondIds: readonly string[];
  /** Known in-flight holder sale or bank treasury lots. */
  pendingHolderBondIds: readonly string[];
}

function validCurrency(c: CurrencyIdentity): boolean {
  return (
    !!c.resolvedCurrency &&
    (c.countryPresent || c.country === null) &&
    (c.currencyPresent || c.currency === null)
  );
}

/** Validates and copies the supplied observation. The shell must load all
 * relevant leases/journals and recheck under shared fences before transfer. */
export function prepareBondAssumptionCandidate(
  input: BondAssumptionObservation
): { ok: true; candidate: BondAssumptionCandidate } | { ok: false; reason: string } {
  if (
    !input.worldEpochId ||
    !input.offerId ||
    !input.targetId ||
    !input.buyerId ||
    input.targetId === input.buyerId ||
    !Number.isSafeInteger(input.turn) ||
    input.turn < 0 ||
    !validCurrency(input.issuerCurrency)
  )
    return { ok: false, reason: "Invalid world, issuer, buyer, or currency identity" };
  if (
    input.issuerFundingLeaseKey ||
    input.bankFundingLeaseKeys.length ||
    input.unresolvedSettlementKeys.length ||
    input.pendingUnderwritingBondIds.length ||
    input.pendingHolderBondIds.length
  )
    return { ok: false, reason: "Unresolved underwriting, settlement, or holder claim" };
  const ids = new Set<string>();
  for (const bond of input.bonds) {
    if (
      !bond.bondId ||
      ids.has(bond.bondId) ||
      bond.issuerId !== input.targetId ||
      !validCurrency(bond.denomination) ||
      !Number.isSafeInteger(bond.principal) ||
      bond.principal < 0 ||
      !Number.isFinite(bond.couponRate) ||
      bond.couponRate < 0 ||
      !Number.isSafeInteger(bond.issuedAtTurn) ||
      !Number.isSafeInteger(bond.maturityTurn) ||
      !Number.isSafeInteger(bond.maturityTurns) ||
      bond.issuedAtTurn < 0 ||
      bond.maturityTurns <= 0 ||
      bond.maturityTurn !== bond.issuedAtTurn + bond.maturityTurns ||
      !Number.isSafeInteger(bond.unsoldUnits) ||
      bond.unsoldUnits < 0 ||
      !Number.isSafeInteger(bond.buyerHeldUnits) ||
      bond.buyerHeldUnits < 0 ||
      !Number.isSafeInteger(bond.buyerHeldUnits * BOND_UNIT_FACE_VALUE) ||
      bond.buyerHeldUnits * BOND_UNIT_FACE_VALUE > bond.principal
    )
      return { ok: false, reason: "Invalid or changed bond issuer, denomination, or terms" };
    ids.add(bond.bondId);
  }
  return {
    ok: true,
    candidate: {
      version: 1,
      worldEpochId: input.worldEpochId,
      turn: input.turn,
      offerId: input.offerId,
      targetId: input.targetId,
      buyerId: input.buyerId,
      issuerCurrency: { ...input.issuerCurrency },
      bonds: [...input.bonds]
        .sort((a, b) => a.bondId.localeCompare(b.bondId))
        .map((bond) => ({ ...bond, denomination: { ...bond.denomination } })),
    },
  };
}

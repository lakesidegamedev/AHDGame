import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import type { Bond, BondHolder } from "@/lib/db/types/bond";

/** Minimum liquid cash reserve retained after any voluntary buyback (4 turns = 1 month). */
export const SOVEREIGN_BUYBACK_CASH_FLOOR_TURNS = 4;

/** Modest call premium (50 bps) charged when retiring a sovereign bond >4 turns before maturity. */
export const SOVEREIGN_BUYBACK_CALL_PREMIUM_RATE = 0.005;

/** Maximum share of total outstanding national debt principal retired early in a single turn. */
export const SOVEREIGN_BUYBACK_MAX_RETIRED_SHARE_PER_TURN = 0.25;

export interface BuybackEligibilityBond {
  issuerType?: Bond["issuerType"];
  matured: boolean;
  defaulted: boolean;
  maturityTurn: number;
  totalIssued: number;
  publicFloat: number;
  centralBankHoldings?: number;
  couponRate: number;
  restructureHaircutPercent?: number | null;
  sovereignMaturityClaim?: unknown;
  holders?: ReadonlyArray<Pick<BondHolder, "units" | "bankTreasuryTradeId" | "saleIntentId">>;
}

export interface SovereignBuybackQuoteInput {
  bond: Pick<
    BuybackEligibilityBond,
    | "issuerType"
    | "matured"
    | "defaulted"
    | "maturityTurn"
    | "totalIssued"
    | "publicFloat"
    | "centralBankHoldings"
    | "couponRate"
    | "restructureHaircutPercent"
    | "sovereignMaturityClaim"
    | "holders"
  >;
  unitsToRetire: number;
  currentTurn: number;
  treasuryCashLocal: number;
  annualPrimarySpendingLocal: number;
  totalNationalDebtLocal: number;
  ratioGdpLocal: number;
  alreadyRetiredFaceThisTurn?: number;
}

export interface SovereignBuybackQuote {
  unitsToRetire: number;
  totalOutstandingUnits: number;
  fullRetirement: boolean;
  retiredFaceLocal: number;
  remainingTurns: number;
  callPremiumRate: number;
  callPremiumPerUnit: number;
  accruedCouponPerUnit: number;
  pricePerUnit: number;
  totalCashCostLocal: number;
  annualInterestSavingsLocal: number;
  remainingInterestSavingsLocal: number;
  cashFloorLocal: number;
  maxSpendableCashLocal: number;
  postBuybackCashLocal: number;
  postBuybackDebtLocal: number;
  currentDebtToGdp: number;
  postBuybackDebtToGdp: number;
  turnRetirementCapFaceLocal: number;
  remainingTurnCapFaceLocal: number;
}

export type SovereignBuybackQuoteResult =
  | { ok: true; quote: SovereignBuybackQuote }
  | { ok: false; reason: string; quote?: SovereignBuybackQuote };

export interface BuybackBucketInput {
  id: string;
  units: number;
}

export interface BuybackBucketAllocation {
  id: string;
  availableUnits: number;
  retiredUnits: number;
  remainingUnits: number;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export function computeSovereignBuybackCashFloor(annualPrimarySpendingLocal: number): number {
  if (!Number.isFinite(annualPrimarySpendingLocal) || annualPrimarySpendingLocal <= 0) {
    return 0;
  }
  return Math.ceil(
    (annualPrimarySpendingLocal / TURNS_PER_YEAR) * SOVEREIGN_BUYBACK_CASH_FLOOR_TURNS
  );
}

export function totalSovereignBondUnits(
  bond: Pick<BuybackEligibilityBond, "publicFloat" | "centralBankHoldings" | "holders">
): number {
  const holderUnits = (bond.holders ?? []).reduce(
    (sum, holder) => sum + (Number.isFinite(holder.units) && holder.units > 0 ? holder.units : 0),
    0
  );
  const floatUnits =
    Number.isFinite(bond.publicFloat) && bond.publicFloat > 0 ? bond.publicFloat : 0;
  const cbUnits =
    typeof bond.centralBankHoldings === "number" &&
    Number.isFinite(bond.centralBankHoldings) &&
    bond.centralBankHoldings > 0
      ? bond.centralBankHoldings
      : 0;
  return holderUnits + floatUnits + cbUnits;
}

export function isSovereignBondBuybackEligible(
  bond: BuybackEligibilityBond,
  currentTurn: number
): { eligible: true; totalUnits: number } | { eligible: false; reason: string } {
  if (bond.issuerType !== "sovereign") {
    return {
      eligible: false,
      reason: "Only sovereign bond tranches are eligible for Treasury buybacks.",
    };
  }
  if (bond.matured) {
    return { eligible: false, reason: "Bond tranche has already matured." };
  }
  if (bond.defaulted) {
    return { eligible: false, reason: "Defaulted sovereign bonds cannot be voluntarily called." };
  }
  if (typeof bond.restructureHaircutPercent === "number" && bond.restructureHaircutPercent > 0) {
    return {
      eligible: false,
      reason: "Restructured sovereign bonds are excluded from voluntary early buybacks.",
    };
  }
  if (bond.sovereignMaturityClaim) {
    return {
      eligible: false,
      reason: "Bond tranche is already in maturity settlement.",
    };
  }
  if (!Number.isFinite(bond.maturityTurn) || bond.maturityTurn <= currentTurn) {
    return {
      eligible: false,
      reason: "Bond tranche matures this turn and settles through normal maturity redemption.",
    };
  }
  if (
    (bond.holders ?? []).some(
      (holder) => Boolean(holder.bankTreasuryTradeId) || Boolean(holder.saleIntentId)
    )
  ) {
    return {
      eligible: false,
      reason: "Bond tranche has an in-flight secondary market or bank trade reservation.",
    };
  }
  const totalUnits = totalSovereignBondUnits(bond);
  if (
    !Number.isSafeInteger(totalUnits) ||
    totalUnits <= 0 ||
    bond.totalIssued < BOND_UNIT_FACE_VALUE
  ) {
    return { eligible: false, reason: "Bond tranche has no outstanding units to retire." };
  }
  return { eligible: true, totalUnits };
}

export function computeSovereignBuybackTurnLimitFace(totalNationalDebtLocal: number): number {
  if (!Number.isFinite(totalNationalDebtLocal) || totalNationalDebtLocal <= 0) {
    return 0;
  }
  const raw = totalNationalDebtLocal * SOVEREIGN_BUYBACK_MAX_RETIRED_SHARE_PER_TURN;
  const floored = Math.floor(raw / BOND_UNIT_FACE_VALUE) * BOND_UNIT_FACE_VALUE;
  return Math.max(BOND_UNIT_FACE_VALUE, floored);
}

/**
 * Allocate integer buyback units across holder buckets proportionally using the
 * largest-remainder method so `sum(retiredUnits) === unitsToRetire` exactly and
 * every bucket stays within `[0, bucket.units]`.
 */
export function allocateProportionalBuybackUnits(
  buckets: readonly BuybackBucketInput[],
  unitsToRetire: number
): BuybackBucketAllocation[] {
  if (!Number.isSafeInteger(unitsToRetire) || unitsToRetire < 0) {
    throw new Error("unitsToRetire must be a non-negative safe integer");
  }
  const normalized = buckets.map((bucket) => ({
    id: bucket.id,
    availableUnits: Number.isSafeInteger(bucket.units) && bucket.units > 0 ? bucket.units : 0,
  }));
  const totalAvailable = normalized.reduce((sum, bucket) => sum + bucket.availableUnits, 0);
  if (unitsToRetire > totalAvailable) {
    throw new Error("unitsToRetire exceeds total available units");
  }
  if (unitsToRetire === 0) {
    return normalized.map((bucket) => ({
      ...bucket,
      retiredUnits: 0,
      remainingUnits: bucket.availableUnits,
    }));
  }
  if (unitsToRetire === totalAvailable) {
    return normalized.map((bucket) => ({
      ...bucket,
      retiredUnits: bucket.availableUnits,
      remainingUnits: 0,
    }));
  }

  const shares = normalized.map((bucket, index) => {
    const exact = (bucket.availableUnits * unitsToRetire) / totalAvailable;
    const base = Math.min(bucket.availableUnits, Math.floor(exact));
    return {
      index,
      id: bucket.id,
      availableUnits: bucket.availableUnits,
      retiredUnits: base,
      remainder: exact - base,
    };
  });

  let remainingToAssign = unitsToRetire - shares.reduce((sum, item) => sum + item.retiredUnits, 0);

  const byRemainder = [...shares].sort((left, right) => {
    if (right.remainder !== left.remainder) return right.remainder - left.remainder;
    if (right.availableUnits !== left.availableUnits) {
      return right.availableUnits - left.availableUnits;
    }
    return left.index - right.index;
  });

  for (const item of byRemainder) {
    if (remainingToAssign <= 0) break;
    if (item.retiredUnits < item.availableUnits) {
      item.retiredUnits += 1;
      remainingToAssign -= 1;
    }
  }

  return shares.map((item) => ({
    id: item.id,
    availableUnits: item.availableUnits,
    retiredUnits: item.retiredUnits,
    remainingUnits: item.availableUnits - item.retiredUnits,
  }));
}

export function calculateSovereignBuybackQuote(
  input: SovereignBuybackQuoteInput
): SovereignBuybackQuoteResult {
  const eligibility = isSovereignBondBuybackEligible(input.bond, input.currentTurn);
  if (!eligibility.eligible) {
    return { ok: false, reason: eligibility.reason };
  }
  const totalOutstandingUnits = eligibility.totalUnits;
  if (!Number.isSafeInteger(input.unitsToRetire) || input.unitsToRetire < 1) {
    return { ok: false, reason: "Select at least 1 whole bond unit to retire." };
  }
  if (input.unitsToRetire > totalOutstandingUnits) {
    return {
      ok: false,
      reason: `Cannot retire ${input.unitsToRetire} units; only ${totalOutstandingUnits} units are outstanding.`,
    };
  }

  const remainingTurns = Math.max(0, input.bond.maturityTurn - input.currentTurn);
  const callPremiumRate = remainingTurns > 4 ? SOVEREIGN_BUYBACK_CALL_PREMIUM_RATE : 0;
  const callPremiumPerUnit = BOND_UNIT_FACE_VALUE * callPremiumRate;
  const couponRate = Number.isFinite(input.bond.couponRate)
    ? Math.max(0, input.bond.couponRate)
    : 0;
  const accruedCouponPerUnit = (couponRate / 100 / TURNS_PER_YEAR) * BOND_UNIT_FACE_VALUE;
  const pricePerUnit = roundMoney(BOND_UNIT_FACE_VALUE + callPremiumPerUnit + accruedCouponPerUnit);

  const retiredFaceLocal = input.unitsToRetire * BOND_UNIT_FACE_VALUE;
  const totalCashCostLocal = roundMoney(input.unitsToRetire * pricePerUnit);
  const annualInterestSavingsLocal = roundMoney((couponRate / 100) * retiredFaceLocal);
  const remainingInterestSavingsLocal = roundMoney(
    annualInterestSavingsLocal * (remainingTurns / TURNS_PER_YEAR)
  );

  const treasuryCashLocal =
    Number.isFinite(input.treasuryCashLocal) && input.treasuryCashLocal > 0
      ? input.treasuryCashLocal
      : 0;
  const cashFloorLocal = computeSovereignBuybackCashFloor(input.annualPrimarySpendingLocal);
  const maxSpendableCashLocal = roundMoney(Math.max(0, treasuryCashLocal - cashFloorLocal));
  const postBuybackCashLocal = roundMoney(treasuryCashLocal - totalCashCostLocal);

  const totalDebt =
    Number.isFinite(input.totalNationalDebtLocal) && input.totalNationalDebtLocal > 0
      ? input.totalNationalDebtLocal
      : retiredFaceLocal;
  const postBuybackDebtLocal = Math.max(0, totalDebt - retiredFaceLocal);
  const ratioGdp =
    Number.isFinite(input.ratioGdpLocal) && input.ratioGdpLocal > 0 ? input.ratioGdpLocal : 0;
  const currentDebtToGdp = ratioGdp > 0 ? totalDebt / ratioGdp : 0;
  const postBuybackDebtToGdp = ratioGdp > 0 ? postBuybackDebtLocal / ratioGdp : 0;

  const turnRetirementCapFaceLocal = computeSovereignBuybackTurnLimitFace(totalDebt);
  const alreadyRetired =
    typeof input.alreadyRetiredFaceThisTurn === "number" &&
    Number.isFinite(input.alreadyRetiredFaceThisTurn) &&
    input.alreadyRetiredFaceThisTurn > 0
      ? input.alreadyRetiredFaceThisTurn
      : 0;
  const remainingTurnCapFaceLocal = Math.max(0, turnRetirementCapFaceLocal - alreadyRetired);

  const quote: SovereignBuybackQuote = {
    unitsToRetire: input.unitsToRetire,
    totalOutstandingUnits,
    fullRetirement: input.unitsToRetire === totalOutstandingUnits,
    retiredFaceLocal,
    remainingTurns,
    callPremiumRate,
    callPremiumPerUnit: roundMoney(callPremiumPerUnit),
    accruedCouponPerUnit: roundMoney(accruedCouponPerUnit),
    pricePerUnit,
    totalCashCostLocal,
    annualInterestSavingsLocal,
    remainingInterestSavingsLocal,
    cashFloorLocal,
    maxSpendableCashLocal,
    postBuybackCashLocal,
    postBuybackDebtLocal,
    currentDebtToGdp,
    postBuybackDebtToGdp,
    turnRetirementCapFaceLocal,
    remainingTurnCapFaceLocal,
  };

  if (retiredFaceLocal > remainingTurnCapFaceLocal) {
    return {
      ok: false,
      reason: "Buyback exceeds the 25% per-turn sovereign debt retirement limit.",
      quote,
    };
  }
  if (totalCashCostLocal > maxSpendableCashLocal) {
    return {
      ok: false,
      reason: "Insufficient Treasury cash above the mandatory 4-turn operating reserve floor.",
      quote,
    };
  }
  return { ok: true, quote };
}

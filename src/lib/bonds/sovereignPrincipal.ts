import type { CreditRating, SovereignRiskAnchor } from "@/lib/db/types/budget";
import {
  MAX_SOVEREIGN_RATE,
  calculateCreditRating,
  calculateInterestRate,
  capCreditRatingForInflation,
  getSovereignConfidencePremium,
  getSovereignLawSpread,
  capSovereignRecoveryRating,
  type SovereignRecoveryRatingContext,
} from "@/lib/budget/rules/sovereignRate";

export {
  isOutstandingSovereignBond,
  sovereignBondOutstanding,
  sumOutstandingSovereignPrincipal,
  type SovereignPrincipalBond,
} from "./sovereignBondPrincipal";

export interface SovereignDebtTerms {
  interestRate: number;
  debtToGdpRatio: number;
  creditRating: CreditRating;
}

/**
 * Unified sovereign debt principal: `max(active sovereign bonds, unfunded
 * negative treasury overdraft)`. Taking the max avoids double-counting
 * bond-financed deficits, while an unfunded overdraft still counts. On funded
 * treasury-cash worlds real cash lives in resetNationalTreasuries, so the
 * legacy signed treasuryBalance is not an overdraft and only bonds count.
 */
export function effectiveSovereignDebtPrincipal(
  bondPrincipal: number,
  treasuryBalance?: number | null,
  options?: { treasuryCashLedgerEnabled?: boolean; usesResetTreasury?: boolean }
): number {
  const bonds = Number.isFinite(bondPrincipal) ? Math.max(0, bondPrincipal) : 0;
  if (options?.usesResetTreasury === true) return bonds;
  if (options?.usesResetTreasury !== false && options?.treasuryCashLedgerEnabled === true)
    return bonds;
  const overdraft =
    typeof treasuryBalance === "number" && Number.isFinite(treasuryBalance) && treasuryBalance < 0
      ? -treasuryBalance
      : 0;
  return Math.max(bonds, overdraft);
}

/** Apply the sovereign interest and credit ladders to unified sovereign debt principal. */
export function sovereignDebtTerms(
  principal: number,
  input: SovereignRecoveryRatingContext & {
    gdp: number;
    gdpSmoothed?: number;
    treasuryBalance?: number | null;
    treasuryCashLedgerEnabled?: boolean;
    usesResetTreasury?: boolean;
    investorConfidence?: number;
    imfBailoutActive?: boolean;
    sovereignRiskAnchor?: SovereignRiskAnchor;
    inflationRate?: number | null;
    sovereignSpreadBps?: number | null;
  },
  turn?: number
): SovereignDebtTerms {
  const stock = effectiveSovereignDebtPrincipal(principal, input.treasuryBalance, {
    treasuryCashLedgerEnabled: input.treasuryCashLedgerEnabled,
    ...(input.usesResetTreasury !== undefined
      ? { usesResetTreasury: input.usesResetTreasury }
      : {}),
  });
  const ratioGdp = input.gdpSmoothed && input.gdpSmoothed > 0 ? input.gdpSmoothed : input.gdp;
  const debtToGdpRatio = ratioGdp > 0 ? stock / ratioGdp : 0;
  return {
    interestRate: Math.max(
      0,
      Math.min(
        MAX_SOVEREIGN_RATE,
        calculateInterestRate(debtToGdpRatio, input.imfBailoutActive, input.sovereignRiskAnchor) +
          getSovereignConfidencePremium(input.investorConfidence) +
          getSovereignLawSpread(input.sovereignSpreadBps)
      )
    ),
    debtToGdpRatio,
    creditRating: capCreditRatingForInflation(
      capSovereignRecoveryRating(
        calculateCreditRating(debtToGdpRatio, input.sovereignRiskAnchor),
        input,
        turn
      ),
      input.inflationRate
    ),
  };
}

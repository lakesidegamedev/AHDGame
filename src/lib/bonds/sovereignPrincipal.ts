import type { CreditRating, SovereignRiskAnchor } from "@/lib/db/types/budget";
import {
  calculateCreditRating,
  calculateInterestRate,
  getSovereignConfidencePremium,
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
 * negative treasury overdraft)`.
 * Taking the max prevents double-counting bond-financed deficits (where
 * treasuryBalance is negative for the same deficit that bonds already cover),
 * while ensuring a country whose bonds were wiped by default cannot hide a
 * negative treasury overdraft behind a 0% debt-to-GDP ratio.
 */
export function effectiveSovereignDebtPrincipal(
  bondPrincipal: number,
  treasuryBalance?: number | null
): number {
  const bonds = Number.isFinite(bondPrincipal) ? Math.max(0, bondPrincipal) : 0;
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
    investorConfidence?: number;
    imfBailoutActive?: boolean;
    sovereignRiskAnchor?: SovereignRiskAnchor;
  },
  turn?: number
): SovereignDebtTerms {
  const stock = effectiveSovereignDebtPrincipal(principal, input.treasuryBalance);
  const ratioGdp = input.gdpSmoothed && input.gdpSmoothed > 0 ? input.gdpSmoothed : input.gdp;
  const debtToGdpRatio = ratioGdp > 0 ? stock / ratioGdp : 0;
  return {
    interestRate:
      calculateInterestRate(debtToGdpRatio, input.imfBailoutActive, input.sovereignRiskAnchor) +
      getSovereignConfidencePremium(input.investorConfidence),
    debtToGdpRatio,
    creditRating: capSovereignRecoveryRating(
      calculateCreditRating(debtToGdpRatio, input.sovereignRiskAnchor),
      input,
      turn
    ),
  };
}

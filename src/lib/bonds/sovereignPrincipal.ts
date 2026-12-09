import type { CreditRating, SovereignRiskAnchor } from "@/lib/db/types/budget";
import {
  calculateCreditRating,
  calculateInterestRate,
  getSovereignConfidencePremium,
} from "@/lib/budget/debt";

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

/** Apply the sovereign interest and credit ladders to the outstanding principal. */
export function sovereignDebtTerms(
  principal: number,
  input: {
    gdp: number;
    gdpSmoothed?: number;
    investorConfidence?: number;
    imfBailoutActive?: boolean;
    sovereignRiskAnchor?: SovereignRiskAnchor;
  }
): SovereignDebtTerms {
  const stock = Math.max(0, principal);
  const ratioGdp = input.gdpSmoothed && input.gdpSmoothed > 0 ? input.gdpSmoothed : input.gdp;
  const debtToGdpRatio = ratioGdp > 0 ? stock / ratioGdp : 0;
  return {
    interestRate:
      calculateInterestRate(debtToGdpRatio, input.imfBailoutActive, input.sovereignRiskAnchor) +
      getSovereignConfidencePremium(input.investorConfidence),
    debtToGdpRatio,
    creditRating: calculateCreditRating(debtToGdpRatio, input.sovereignRiskAnchor),
  };
}

/**
 * Per-corporation scheduled bank-loan interest and total debt-service payment
 * in anchor units (₳) for one turn. Used by the corporation turn processor for
 * interest tax deductibility and pre-dividend cash reservation — pure over the
 * single preloaded `bankLoans` array, zero database calls inside turn loops.
 */

import type { BankLoan } from "@/lib/db/types/bank";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { corpCapitalToAnchor } from "@/lib/currency/corporationCapital";
import { namedLoanInstalment } from "@/lib/banking/rules/loans";

export type CorporateLoanServiceRow = Pick<
  BankLoan,
  | "sbaLine"
  | "borrowerId"
  | "outstanding"
  | "currency"
  | "status"
  | "ratePercent"
  | "originatedTurn"
  | "termTurns"
  | "arrearsTurns"
  | "unpaidInterest"
>;

export interface CorporateLoanServiceMaps {
  /** Newly accrued turn bank-loan interest due this turn, per borrowing corporation, in ₳ (excludes carried-forward arrears interest to avoid double deduction). */
  interestAnchorByCorpId: Map<string, number>;
  /** Scheduled bank-loan total payment (current interest + carried-forward arrears interest + principal) due this turn, per corp, in ₳. */
  paymentAnchorByCorpId: Map<string, number>;
}

export function corporateLoanServiceAnchorByCorpId(
  loans: readonly CorporateLoanServiceRow[],
  fxByCurrency: ReadonlyMap<CurrencyCode, number>,
  turn: number
): CorporateLoanServiceMaps {
  const interestAnchorByCorpId = new Map<string, number>();
  const paymentAnchorByCorpId = new Map<string, number>();

  for (const loan of loans) {
    if (!loan.borrowerId) continue;
    if (loan.status !== "current" && loan.status !== "arrears") continue;
    if (!(loan.outstanding > 0)) continue;

    const key = loan.borrowerId.toString();
    const rate = fxByCurrency.get(loan.currency) ?? 1;
    const instalment = namedLoanInstalment(loan, turn);
    const interestAnchor = corpCapitalToAnchor(instalment.currentInterestDue, loan.currency, rate);
    const paymentAnchor = corpCapitalToAnchor(
      instalment.paymentDue + (loan.sbaLine ? loan.outstanding : 0),
      loan.currency,
      rate
    );

    if (interestAnchor > 0) {
      interestAnchorByCorpId.set(key, (interestAnchorByCorpId.get(key) ?? 0) + interestAnchor);
    }
    if (paymentAnchor > 0) {
      paymentAnchorByCorpId.set(key, (paymentAnchorByCorpId.get(key) ?? 0) + paymentAnchor);
    }
  }

  return { interestAnchorByCorpId, paymentAnchorByCorpId };
}

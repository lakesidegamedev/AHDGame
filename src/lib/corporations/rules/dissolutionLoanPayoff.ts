import type { BankLoan } from "@/lib/db/types/bank";
import type { LoanServiceDecision } from "@/lib/banking/rules/loanServicing";

export function dissolutionLoanPayoffTotal(loans: Pick<BankLoan, "outstanding">[]): number {
  return loans.reduce((total, loan) => total + loan.outstanding, 0);
}

export function fullLoanPayoff(loan: BankLoan): LoanServiceDecision {
  return {
    outcome: "paid",
    payment: loan.outstanding,
    interestPaid: 0,
    principalPaid: loan.outstanding,
    nextOutstanding: 0,
    writtenOff: 0,
    status: "repaid",
    arrearsTurns: 0,
    bankCredit: loan.outstanding,
    totalLoansDelta: loan.status === "defaulted" ? 0 : -loan.outstanding,
  };
}

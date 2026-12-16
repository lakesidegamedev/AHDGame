import type { Db, Filter } from "mongodb";
import { badRequest } from "@/lib/api/errors";
import { findDeadBanksWithLoans, recoveryTargetFor } from "@/lib/banking/deadBankLoans";
import { ensureFund } from "@/lib/banking/insurance";
import { loanRepaymentTxEntry } from "@/lib/banking/loanServiceBatch";
import { loanServiceTransition } from "@/lib/banking/rules/loanServicing";
import { settleTransition } from "@/lib/banking/settlementJournal";
import { formatCurrencyFaceAmount } from "@/lib/currency/formatCurrencyFaceAmount";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { boundSession } from "@/lib/db/sessionDb";
import type { BankLoan } from "@/lib/db/types/bank";
import type { Corporation } from "@/lib/db/types/corporation";
import { emitTxStrict } from "@/lib/financialTxLog/emit";
import { dissolutionLoanPayoffTotal, fullLoanPayoff } from "./rules/dissolutionLoanPayoff";

export function unsettledDissolutionLoans(borrowerId: Corporation["_id"]): Filter<BankLoan> {
  return {
    borrowerType: "corporation",
    borrowerId,
    status: { $nin: ["repaid", "rejected"] },
    $or: [{ outstanding: { $gt: 0 } }, { status: "pending" }],
  };
}

export async function quoteDissolutionBankLoanPayoff(db: Db, corporation: Corporation) {
  const loans = await bankLoansCollection(db)
    .find(unsettledDissolutionLoans(corporation._id))
    .toArray();
  if (loans.some((loan) => loan.sbaLine && loan.outstanding > 0))
    throw badRequest("Pay off the SBA line before dissolving this company.");
  if (loans.some((loan) => loan.status === "pending"))
    throw badRequest("Resolve pending bank loan applications before dissolving this corporation.");

  const currency = resolveCorpLiquidCurrencyCode(corporation) ?? loans[0]?.currency;
  if (currency && loans.some((loan) => loan.currency !== currency))
    throw badRequest("Outstanding bank loans must be payable in the corporation's currency.");

  const total = dissolutionLoanPayoffTotal(loans);
  if (!Number.isFinite(total) || (total > 0 && !Number.isFinite(corporation.liquidCapital)))
    throw badRequest("The corporation’s bank loan payoff could not be calculated.");
  return { loans, total, currency };
}

export function dissolutionBankLoanShortfall(
  total: number,
  cash: number,
  proceeds: number,
  currency: BankLoan["currency"] | undefined
): string | null {
  if (total <= 0 || cash + proceeds >= total) return null;
  const format = (amount: number) =>
    currency ? formatCurrencyFaceAmount(amount, currency) : String(amount);
  return `Your bank loan payoff is ${format(total)}. You have ${format(cash)} in liquid capital, with ${format(proceeds)} in estimated proceeds. You need ${format(total - cash - proceeds)} more to dissolve.`;
}

export async function repayDissolutionBankLoans(
  db: Db,
  corporation: Corporation,
  turn: number,
  confirmedPayoff?: number
) {
  const { loans, total, currency } = await quoteDissolutionBankLoanPayoff(db, corporation);
  if (confirmedPayoff !== undefined && total !== confirmedPayoff)
    throw badRequest("The bank loan payoff changed. Reopen Dissolve to review the new payout.");
  const shortfall = dissolutionBankLoanShortfall(total, corporation.liquidCapital, 0, currency);
  if (shortfall) throw badRequest(shortfall);
  if (!loans.length) return;
  if (!boundSession(db)) throw new Error("Dissolution loan repayment requires a transaction");
  const lenders = await corporationsCollection(db)
    .find(
      { _id: { $in: loans.map((loan) => loan.bankCorporationId) } },
      { projection: { name: 1, bankCharter: 1 } }
    )
    .toArray();
  const lendersById = new Map(lenders.map((lender) => [lender._id.toHexString(), lender]));
  let deadBanks: Awaited<ReturnType<typeof findDeadBanksWithLoans>> | undefined;

  for (const loan of loans) {
    if (loan.constructionSettlementOwner)
      throw badRequest("A bank loan settlement is in progress. Try again shortly.");

    const lender = lendersById.get(loan.bankCorporationId.toHexString());
    const charter = lender?.bankCharter;
    const active =
      charter?.status === "active" &&
      charter.currency === loan.currency &&
      (loan.charteredTurn === undefined
        ? loan.originatedTurn >= charter.charteredTurn
        : loan.charteredTurn === charter.charteredTurn);
    let creditTarget;
    let measuredRecovery = false;
    let bankName = lender?.name ?? "Bank";
    if (active) {
      creditTarget = {
        collection: "corporations" as const,
        filter: { _id: loan.bankCorporationId, "bankCharter.charteredTurn": charter.charteredTurn },
        path: "bankCharter.cashReserves",
        note: "Bank receives full principal at dissolution",
      };
    } else {
      deadBanks ??= await findDeadBanksWithLoans(db);
      const estate = deadBanks.find(
        (bank) =>
          bank.corporationId.equals(loan.bankCorporationId) &&
          bank.currency === loan.currency &&
          (loan.charteredTurn !== undefined
            ? loan.charteredTurn === bank.charteredTurn
            : loan.originatedTurn >= bank.charteredTurn &&
              (bank.nextCharteredTurn === undefined ||
                loan.originatedTurn < bank.nextCharteredTurn))
      );
      if (!estate) throw badRequest("The lender for an outstanding bank loan is unavailable.");
      bankName = estate.name;
      creditTarget = recoveryTargetFor(estate);
      if (creditTarget.collection === "depositInsuranceFunds") {
        const fund = await ensureFund(db, loan.currency);
        measuredRecovery =
          estate.measuredClaimTurn !== undefined &&
          fund.pricingEvidenceStartTurn !== undefined &&
          estate.measuredClaimTurn >= fund.pricingEvidenceStartTurn;
      } else {
        creditTarget.filter = {
          ...creditTarget.filter,
          "bankCharter.charteredTurn": estate.charteredTurn,
        };
      }
    }

    const { transition } = loanServiceTransition({
      loan,
      turn,
      borrowerAvailable: corporation.liquidCapital,
      bankId: loan.bankCorporationId.toHexString(),
      creditTarget,
      trackInsuranceRecovery: measuredRecovery,
      decision: fullLoanPayoff(loan),
    });
    transition.key = `dissolution_loan_payoff:${loan._id.toHexString()}`;
    transition.projections[0].filter = {
      ...transition.projections[0].filter,
      lastProcessedTurn: loan.lastProcessedTurn ?? { $exists: false },
      status: loan.status,
      outstanding: loan.outstanding,
      constructionSettlementOwner: { $exists: false },
    };
    const result = await settleTransition(db, transition);
    if (result.status !== "applied" || result.error)
      throw badRequest("A bank loan could not be repaid. Try again after refreshing.");
    await emitTxStrict(
      db,
      loanRepaymentTxEntry({
        loan,
        turn,
        currency: loan.currency,
        bankCorporationId: loan.bankCorporationId,
        bankName,
        borrowerName: corporation.name,
        payment: loan.outstanding,
        principalPaid: loan.outstanding,
        settlementId: transition.key,
      })
    );
  }
}

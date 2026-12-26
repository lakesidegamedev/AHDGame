"use client";

import { SbaCredit } from "./SbaCredit";
import { useState } from "react";
import Link from "next/link";
import { formatBankMoney, formatRatePercent } from "@/components/banking/formatBankMoney";
import { useEconomicIntent } from "@/hooks/useEconomicIntent";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { BondInfo, CorporateBankLoan } from "../CorporationPageTypes";
import { DenseSection, InlineStatus, SmallButton, TableScroll, Td, Th } from "../dense/DenseKit";

interface CorporateBankLoansPanelProps {
  corporationId?: string;
  bondInfo: BondInfo | null;
  bondLoading: boolean;
  liquidCapital: number;
  liquidCurrencyCode?: string;
  onRefresh: () => void;
}

function LoanStatusBadge({ loan }: { loan: CorporateBankLoan }) {
  if (loan.status === "pending") {
    return (
      <span className="inline-flex items-center rounded bg-accent/15 px-1.5 py-0.5 text-body-sm font-medium text-accent">
        Pending approval
      </span>
    );
  }
  if (loan.status === "arrears") {
    return (
      <span className="inline-flex items-center rounded bg-warning/15 px-1.5 py-0.5 text-body-sm font-medium text-warning">
        Arrears ({loan.arrearsTurns}/8)
      </span>
    );
  }
  if (loan.status === "defaulted") {
    return (
      <span className="inline-flex items-center rounded bg-error/15 px-1.5 py-0.5 text-body-sm font-medium text-error">
        Defaulted
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded bg-success/15 px-1.5 py-0.5 text-body-sm font-medium text-success">
      Current
    </span>
  );
}

export function CorporateBankLoansPanel({
  corporationId,
  bondInfo,
  bondLoading,
  liquidCapital,
  liquidCurrencyCode,
  onRefresh,
}: CorporateBankLoansPanelProps) {
  const [payingLoanId, setPayingLoanId] = useState<string | null>(null);
  const [repayAmount, setRepayAmount] = useState("");
  const [busyLoanId, setBusyLoanId] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");
  const requestRepayment = useEconomicIntent();

  if (bondLoading || !bondInfo) return null;

  const loans = bondInfo.bankLoans ?? [];
  const canManage = bondInfo.canManageDebt === true || bondInfo.isCeo;
  const activeLoans = loans.filter((l) => l.status === "current" || l.status === "arrears");
  const pendingLoans = loans.filter((l) => l.status === "pending");

  const primaryCurrency = (activeLoans[0]?.currency ??
    loans[0]?.currency ??
    liquidCurrencyCode ??
    "USD") as CurrencyCode;
  const sameCurrencyTotals = activeLoans.every((l) => l.currency === primaryCurrency);
  const totalOutstanding = sameCurrencyTotals
    ? activeLoans.reduce((sum, l) => sum + l.outstanding, 0)
    : null;
  const totalPaymentPerTurn = sameCurrencyTotals
    ? activeLoans.reduce((sum, l) => sum + l.perTurnPayment, 0)
    : null;

  const metaParts: string[] = [];
  if (activeLoans.length > 0) {
    metaParts.push(`${activeLoans.length} active`);
    if (totalOutstanding !== null) {
      metaParts.push(`${formatBankMoney(totalOutstanding, primaryCurrency)} outstanding`);
    }
    if (totalPaymentPerTurn !== null && totalPaymentPerTurn > 0) {
      metaParts.push(`${formatBankMoney(totalPaymentPerTurn, primaryCurrency)}/turn`);
    }
  }
  if (pendingLoans.length > 0) {
    metaParts.push(`${pendingLoans.length} pending`);
  }

  const openRepay = (loan: CorporateBankLoan) => {
    setActionError("");
    setActionSuccess("");
    setPayingLoanId(loan.id);
    const payoff = Math.round((loan.outstanding + loan.unpaidInterest) * 100) / 100;
    const defaultFill = Math.min(payoff, Math.max(0, Math.floor(liquidCapital)));
    setRepayAmount(defaultFill > 0 ? String(defaultFill) : "");
  };

  const submitRepay = async (loan: CorporateBankLoan, payOff: boolean) => {
    setActionError("");
    setActionSuccess("");
    const parsed = parseFloat(repayAmount);
    if (!payOff && (!Number.isFinite(parsed) || parsed <= 0)) {
      setActionError("Enter a positive repayment amount.");
      return;
    }
    setBusyLoanId(loan.id);
    try {
      const res = await requestRepayment(
        `/api/banking/loans/${loan.id}/repay`,
        payOff ? { payOff: true } : { amount: parsed }
      );
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        payment?: number;
        remainingOutstanding?: number;
      };
      if (!res.ok) {
        setActionError(json.error ?? "Could not process loan repayment.");
        return;
      }
      const paidText = formatBankMoney(json.payment ?? parsed, loan.currency as CurrencyCode);
      const rem = json.remainingOutstanding ?? 0;
      setActionSuccess(
        rem <= 0
          ? `Paid off ${loan.bankName} loan (${paidText}).`
          : `Paid ${paidText} toward ${loan.bankName} loan. Remaining principal: ${formatBankMoney(rem, loan.currency as CurrencyCode)}.`
      );
      setPayingLoanId(null);
      setRepayAmount("");
      onRefresh();
    } catch {
      setActionError("Network error while sending loan repayment.");
    } finally {
      setBusyLoanId(null);
    }
  };

  const cancelPending = async (loan: CorporateBankLoan) => {
    setActionError("");
    setActionSuccess("");
    setBusyLoanId(loan.id);
    try {
      const res = await fetch(`/api/banking/loans/${loan.id}`, { method: "DELETE" });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setActionError(json.error ?? "Could not cancel pending loan request.");
        return;
      }
      setActionSuccess(`Cancelled pending loan request with ${loan.bankName}.`);
      onRefresh();
    } catch {
      setActionError("Network error while cancelling loan request.");
    } finally {
      setBusyLoanId(null);
    }
  };

  const payingLoan = payingLoanId ? (loans.find((l) => l.id === payingLoanId) ?? null) : null;

  const privateLoans = (
    <DenseSection
      title="Private bank loans"
      meta={metaParts.length > 0 ? metaParts.join(" · ") : "none outstanding"}
      actions={
        canManage ? (
          <Link href="/banking" className="text-body-sm font-medium text-accent hover:underline">
            Borrow from a bank →
          </Link>
        ) : undefined
      }
    >
      <InlineStatus message={actionError} tone="error" />
      <InlineStatus message={actionSuccess} tone="success" />

      {loans.length === 0 ? (
        <p className="py-2 text-body-sm text-muted">
          No private-bank loans outstanding. Corporate bank-loan interest is tax-deductible, and
          scheduled instalments are reserved ahead of dividends.
        </p>
      ) : (
        <div className="space-y-3">
          <TableScroll>
            <table className="w-full border-collapse text-left text-body-sm">
              <thead>
                <tr className="border-b border-card-border text-muted">
                  <Th>Lender</Th>
                  <Th align="right">Principal</Th>
                  <Th align="right">Remaining</Th>
                  <Th align="right">Rate</Th>
                  <Th align="right">Payment / turn</Th>
                  <Th align="right">Schedule</Th>
                  <Th>Status</Th>
                  {canManage && <Th align="right">Actions</Th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-card-border/60">
                {loans.map((loan) => {
                  const ccy = loan.currency as CurrencyCode;
                  const bankHref = `/corporation/${loan.bankSequentialId ?? loan.bankCorporationId}`;
                  const isActive = loan.status === "current" || loan.status === "arrears";
                  const isPending = loan.status === "pending";
                  const busy = busyLoanId === loan.id;

                  return (
                    <tr key={loan.id} className="hover:bg-muted-bg/30">
                      <Td>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={bankHref}
                            className="font-medium text-foreground hover:text-accent hover:underline"
                          >
                            {loan.bankName}
                          </Link>
                          {loan.isConstruction && (
                            <span className="rounded bg-muted-bg px-1.5 py-0.5 text-body-sm font-medium text-muted">
                              Construction
                            </span>
                          )}
                        </div>
                      </Td>
                      <Td align="right" numeric>
                        {formatBankMoney(loan.principal, ccy)}
                      </Td>
                      <Td align="right" numeric>
                        <div>{formatBankMoney(loan.outstanding, ccy)}</div>
                        {loan.unpaidInterest > 0 && (
                          <div className="text-body-sm text-warning">
                            +{formatBankMoney(loan.unpaidInterest, ccy)} unpaid int.
                          </div>
                        )}
                      </Td>
                      <Td align="right" numeric>
                        {formatRatePercent(loan.ratePercent)}
                      </Td>
                      <Td align="right" numeric>
                        {isActive ? (
                          <div>
                            <div>{formatBankMoney(loan.perTurnPayment, ccy)}</div>
                            <div className="text-body-sm text-muted">
                              {formatBankMoney(loan.perTurnPrincipal, ccy)} P +{" "}
                              {formatBankMoney(loan.perTurnInterest, ccy)} I
                            </div>
                          </div>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </Td>
                      <Td align="right" numeric>
                        {isPending ? (
                          <span className="text-muted">
                            {loan.termTurns}t · req. T{loan.requestedTurn ?? loan.originatedTurn}
                          </span>
                        ) : (
                          <div>
                            <div>{loan.turnsRemaining}t left</div>
                            <div className="text-body-sm text-muted">
                              Matures T{loan.maturityTurn}
                            </div>
                          </div>
                        )}
                      </Td>
                      <Td>
                        <LoanStatusBadge loan={loan} />
                      </Td>
                      {canManage && (
                        <Td align="right">
                          {isActive && (
                            <SmallButton
                              onClick={() =>
                                payingLoanId === loan.id ? setPayingLoanId(null) : openRepay(loan)
                              }
                              disabled={busy}
                            >
                              {payingLoanId === loan.id ? "Close" : "Pay down"}
                            </SmallButton>
                          )}
                          {isPending && (
                            <SmallButton onClick={() => void cancelPending(loan)} disabled={busy}>
                              {busy ? "Cancelling..." : "Cancel"}
                            </SmallButton>
                          )}
                        </Td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableScroll>

          {payingLoan && canManage && (
            <div className="rounded-lg border border-card-border bg-muted-bg/30 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-body-sm font-medium text-foreground">
                    Pay down {payingLoan.bankName} loan
                  </h4>
                  <p className="text-body-sm text-muted">
                    Balance{" "}
                    <span className="font-mono text-foreground">
                      {formatBankMoney(
                        payingLoan.outstanding + payingLoan.unpaidInterest,
                        payingLoan.currency as CurrencyCode
                      )}
                    </span>
                    {payingLoan.unpaidInterest > 0
                      ? ` (includes ${formatBankMoney(payingLoan.unpaidInterest, payingLoan.currency as CurrencyCode)} unpaid interest settled first)`
                      : ""}{" "}
                    · Corporate cash{" "}
                    <span className="font-mono text-foreground">
                      {formatBankMoney(liquidCapital, payingLoan.currency as CurrencyCode)}
                    </span>
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: "25%", frac: 0.25 },
                    { label: "50%", frac: 0.5 },
                    { label: "Full payoff", frac: 1 },
                  ].map(({ label, frac }) => {
                    const target =
                      Math.round(
                        (payingLoan.outstanding + payingLoan.unpaidInterest) * frac * 100
                      ) / 100;
                    return (
                      <SmallButton
                        key={label}
                        onClick={() =>
                          setRepayAmount(
                            String(Math.min(target, Math.max(0, Math.floor(liquidCapital))))
                          )
                        }
                        disabled={busyLoanId === payingLoan.id}
                      >
                        {label}
                      </SmallButton>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1 text-body-sm text-muted">
                  Amount ({payingLoan.currency})
                  <input
                    value={repayAmount}
                    onChange={(e) => setRepayAmount(e.target.value)}
                    inputMode="decimal"
                    aria-label="Loan repayment amount"
                    className="h-8 w-44 rounded-md border border-card-border bg-background px-2 font-mono text-body-sm text-foreground focus:border-foreground focus:outline-none"
                  />
                </label>
                <SmallButton
                  tone="primary"
                  onClick={() => void submitRepay(payingLoan, false)}
                  disabled={busyLoanId === payingLoan.id}
                >
                  {busyLoanId === payingLoan.id ? "Paying..." : "Apply payment"}
                </SmallButton>
                <SmallButton
                  onClick={() => void submitRepay(payingLoan, true)}
                  disabled={
                    busyLoanId === payingLoan.id ||
                    liquidCapital < payingLoan.outstanding + payingLoan.unpaidInterest
                  }
                >
                  Pay off in full
                </SmallButton>
                <SmallButton onClick={() => setPayingLoanId(null)}>Cancel</SmallButton>
              </div>
            </div>
          )}
        </div>
      )}
    </DenseSection>
  );
  const size = bondInfo.sbaSize;
  return (
    <>
      {corporationId && bondInfo.isCeo && (
        <div id="sba-credit" className="scroll-mt-32">
          {bondInfo.sbaLine && (
            <SbaCredit id={corporationId} quote={bondInfo.sbaLine} refresh={onRefresh} />
          )}
          {(size || bondInfo.sbaBlock) && (
            <div className="mb-4 text-body-sm text-muted">
              <strong className="text-foreground">SBA eligibility</strong>
              {size && (
                <p>
                  Ranked {size.rank} of {size.count} {size.group === "player" ? "player" : "NPP"}{" "}
                  companies by market cap, smallest first. The bottom 40% includes ranks 1 to{" "}
                  {size.limit} and ties.
                </p>
              )}
              {bondInfo.sbaBlock && <p>{bondInfo.sbaBlock}</p>}
            </div>
          )}
        </div>
      )}
      {privateLoans}
    </>
  );
}

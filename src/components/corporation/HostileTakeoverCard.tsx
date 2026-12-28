"use client";

import {
  OperatingReserveConfirmDialog,
  operatingReserveRefusalText,
  useOperatingReserveConfirm,
} from "@/components/corporation/shares/OperatingReserveConfirm";
import { isOperatingReserveRefusal } from "@/lib/corporations/rules/operatingReserve";
import { apiErrorText } from "@/lib/errors/catalog";
import { useState } from "react";
import { useCurrency } from "@/contexts/CurrencyContext";
import { HOSTILE_TAKEOVER_PREMIUM_RATE } from "@/lib/corporations/corporateOwnershipConstants";
import {
  LBO_MIN_BUYER_EQUITY_SHARE,
  suggestedTakeoverLoan,
} from "@/lib/corporations/rules/leveragedBuyout";
import { NAMED_LOAN_DTI_MAX_FRACTION } from "@/lib/banking/rules/lendingMath";
import { LOAN_ORIGINATION_FEE_FRACTION } from "@/lib/banking/rules/loanFees";
import type { CorporationDetail } from "./CorporationPageTypes";
import type { CurrencyCode } from "@/lib/constants/currencies";

interface HostileTakeoverCardProps {
  corporation: CorporationDetail;
  parentCorporationId: string;
  ownershipPct: number;
  outstandingBonds: number;
  outstandingBondDebt: number;
  parentLiquidCapital: number;
  parentLiquidCurrencyCode: string;
  mergeBlockedByPendingGroupTransition?: boolean;
  lenders?: { id: string; name: string }[];
  /** Squeeze-out cost and buyer cash, both in the buyer's treasury currency. */
  estimatedCostLocal?: number;
  parentCashLocal?: number;
  onMerged: () => void;
  onBondPayoff?: () => void;
}

export function HostileTakeoverCard({
  corporation,
  parentCorporationId,
  ownershipPct,
  outstandingBonds,
  outstandingBondDebt,
  parentLiquidCapital,
  parentLiquidCurrencyCode,
  mergeBlockedByPendingGroupTransition = false,
  lenders = [],
  estimatedCostLocal = 0,
  parentCashLocal = 0,
  onMerged,
  onBondPayoff,
}: HostileTakeoverCardProps) {
  const { formatPrice, toInternalFrom } = useCurrency();
  const [busy, setBusy] = useState(false);
  const [payoffBusy, setPayoffBusy] = useState(false);
  const [err, setErr] = useState("");
  const [payoffErr, setPayoffErr] = useState("");
  const [loan, setLoan] = useState({
    bankId: "",
    principal: suggestedTakeoverLoan(estimatedCostLocal, parentCashLocal),
    termTurns: 120,
  });
  const local = (amount: number) =>
    `${Math.round(amount).toLocaleString("en-US")} ${parentLiquidCurrencyCode}`;

  const premiumMult = 1 + HOSTILE_TAKEOVER_PREMIUM_RATE;
  // corporation.sharePrice is in target corp's liquidCurrencyCode post-v0.2.6
  // (Task 18A). Normalize to ₳ so formatPrice (which assumes ₳ input) renders
  // correctly across viewer wallet preferences.
  const pricePerShareLocal = corporation.sharePrice * premiumMult;
  const pricePerShare = corporation.liquidCurrencyCode
    ? toInternalFrom(pricePerShareLocal, corporation.liquidCurrencyCode as CurrencyCode)
    : pricePerShareLocal;
  const canAffordPayoff = parentLiquidCapital >= outstandingBondDebt;

  const reserveConfirm = useOperatingReserveConfirm();

  async function handlePayoffBonds() {
    if (
      !confirm(
        `Pay off ${outstandingBonds} outstanding bond(s) totaling ${formatPrice(outstandingBondDebt)} from your corporation's liquid capital? This cannot be undone.`
      )
    ) {
      return;
    }
    setPayoffBusy(true);
    setPayoffErr("");
    try {
      const res = await fetch(`/api/corporations/${corporation._id}/parent-bond-payoff`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parentCorporationId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPayoffErr(apiErrorText(data, "Payoff failed"));
        return;
      }
      if (onBondPayoff) {
        onBondPayoff();
      } else {
        onMerged();
      }
    } catch {
      setPayoffErr("Network error");
    } finally {
      setPayoffBusy(false);
    }
  }

  async function handleMerge(confirmReserve = false) {
    if (
      !confirmReserve &&
      !confirm(
        `Merge ${corporation.name} into your holding company? Minority shareholders receive ${Math.round(HOSTILE_TAKEOVER_PREMIUM_RATE * 100)}% over market per share (${formatPrice(pricePerShare)} per share in internal terms). ${loan.bankId ? `Your corporation borrows ${local(loan.principal)} toward the price and repays it over ${loan.termTurns} turns.` : "Your corporation must have enough liquid capital."} This cannot be undone.`
      )
    ) {
      return;
    }
    setBusy(true);
    setErr("");
    try {
      const res = await fetch(`/api/corporations/${corporation._id}/hostile-takeover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parentCorporationId,
          ...(loan.bankId
            ? {
                loan: {
                  bankCorporationId: loan.bankId,
                  principal: loan.principal,
                  termTurns: loan.termTurns,
                },
              }
            : {}),
          ...(confirmReserve ? { overrideOperatingReserve: true } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (!confirmReserve && isOperatingReserveRefusal(data)) {
          reserveConfirm.ask(operatingReserveRefusalText(data), () => handleMerge(true));
          return;
        }
        setErr(apiErrorText(data, "Merge failed"));
        return;
      }
      onMerged();
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-warning/35 bg-warning/5 p-4 space-y-3">
      <OperatingReserveConfirmDialog state={reserveConfirm} />
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-body-lg font-semibold text-foreground">
            Hostile takeover: merge subsidiary
          </h3>
          <p className="text-body-sm text-muted mt-1">
            Your corporation holds {ownershipPct.toFixed(1)}% of outstanding shares. You can absorb
            this company and pay minority holders a{" "}
            {Math.round(HOSTILE_TAKEOVER_PREMIUM_RATE * 100)}% premium ({formatPrice(pricePerShare)}{" "}
            per share).
          </p>
        </div>
        {!mergeBlockedByPendingGroupTransition && (
          <button
            type="button"
            onClick={() => void handleMerge()}
            disabled={busy || outstandingBonds > 0}
            className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-body-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
            title={outstandingBonds > 0 ? "Outstanding bonds must be resolved first" : undefined}
          >
            {busy ? "Working…" : "Merge corporation"}
          </button>
        )}
      </div>
      {mergeBlockedByPendingGroupTransition && (
        <p className="text-body-sm text-muted">
          A group merger or sector transfer is already in progress for this company. Wait for it to
          settle before merging.
        </p>
      )}
      {!mergeBlockedByPendingGroupTransition && estimatedCostLocal > 0 && (
        <div className="space-y-2 text-body-sm">
          <p className="text-foreground">
            Buying out the other holders costs about {local(estimatedCostLocal)}. Your corporation
            has {local(parentCashLocal)}.
          </p>
          {lenders.length > 0 && (
            <div className="flex flex-wrap items-end gap-3">
              <label className="block">
                <span className="text-muted">Pay with</span>
                <select
                  className="mt-1 block rounded border border-card-border bg-background px-3 py-2"
                  value={loan.bankId}
                  onChange={(event) => setLoan({ ...loan, bankId: event.target.value })}
                >
                  <option value="">Company cash only</option>
                  {lenders.map((bank) => (
                    <option key={bank.id} value={bank.id}>
                      Loan from {bank.name}
                    </option>
                  ))}
                </select>
              </label>
              {loan.bankId && (
                <>
                  <label className="block">
                    <span className="text-muted">Borrow ({parentLiquidCurrencyCode})</span>
                    <input
                      type="number"
                      min={1}
                      className="mt-1 block w-40 rounded border border-card-border bg-background px-3 py-2"
                      value={loan.principal}
                      onChange={(event) =>
                        setLoan({ ...loan, principal: Number(event.target.value) })
                      }
                    />
                  </label>
                  <label className="block">
                    <span className="text-muted">Repay over (turns)</span>
                    <input
                      type="number"
                      min={4}
                      max={120}
                      className="mt-1 block w-28 rounded border border-card-border bg-background px-3 py-2"
                      value={loan.termTurns}
                      onChange={(event) =>
                        setLoan({ ...loan, termTurns: Number(event.target.value) })
                      }
                    />
                  </label>
                </>
              )}
            </div>
          )}
          {loan.bankId && (
            <p className="text-muted">
              The bank judges both companies together. You must put in at least{" "}
              {Math.round(LBO_MIN_BUYER_EQUITY_SHARE * 100)}% of the price yourselves, and all loan
              repayments must fit in {Math.round(NAMED_LOAN_DTI_MAX_FRACTION * 100)}% of joint
              earnings. The bank keeps a {Math.round(LOAN_ORIGINATION_FEE_FRACTION * 100)}% fee. If
              the takeover fails, no loan is made.
            </p>
          )}
        </div>
      )}
      {err && <p className="text-body-sm text-error">{err}</p>}

      {outstandingBonds > 0 && (
        <div className="rounded-lg border border-warning/30 bg-warning/5 p-3 space-y-2">
          <p className="text-body-sm text-foreground">
            This subsidiary has <span className="font-semibold">{outstandingBonds}</span>{" "}
            outstanding bond
            {outstandingBonds !== 1 ? "s" : ""} totaling{" "}
            <span className="font-semibold">{formatPrice(outstandingBondDebt)}</span>. You must pay
            off these bonds before merging.
          </p>
          <p className="text-body-sm text-muted">
            Parent liquid capital: {formatPrice(parentLiquidCapital)} {parentLiquidCurrencyCode}
          </p>
          <button
            type="button"
            onClick={handlePayoffBonds}
            disabled={payoffBusy || !canAffordPayoff}
            className="rounded-lg bg-warning px-3 py-1.5 text-body-sm font-semibold text-white hover:bg-warning/90 disabled:opacity-50"
          >
            {payoffBusy
              ? "Paying off…"
              : canAffordPayoff
                ? `Pay off bonds (${formatPrice(outstandingBondDebt)})`
                : `Insufficient capital (need ${formatPrice(outstandingBondDebt)})`}
          </button>
          {payoffErr && <p className="text-body-sm text-error">{payoffErr}</p>}
        </div>
      )}
    </div>
  );
}

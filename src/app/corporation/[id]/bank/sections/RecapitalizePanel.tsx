"use client";

import { useState } from "react";
import Link from "next/link";
import { formatBankMoney } from "@/components/banking/formatBankMoney";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  MIN_CAPITAL_RATIO,
  RECAP_GRACE_TURNS,
  assessCapital,
  capitalShortfall,
} from "@/lib/banking/rules/capitalAdequacy";
import type { BankBorrowings } from "@/lib/banking/rules/balanceSheet";
import type { ShowToast } from "../types";
import { turnsToHours } from "../lib/helpers";
import { SmallButton } from "@/components/corporation/dense/DenseKit";
import { BankPanel } from "../components/BankSection";
import { StatCell } from "../components/StatCell";
import { apiErrorText } from "@/lib/errors/catalog";

export function RecapitalizePanel({
  corporationId,
  currency,
  treasuryAvailable,
  cashReserves,
  requiredReservesAmount,
  withdrawable,
  totalLoans,
  sovereignTreasuryMarkValue,
  propBookMarkValue,
  borrowings,
  autoUpstreamPercent = 0,
  canMutate,
  onChanged,
  showToast,
}: {
  corporationId: string;
  currency: CurrencyCode;
  /** Holding company cash, the source of a capital injection. */
  treasuryAvailable: number;
  cashReserves: number;
  requiredReservesAmount: number;
  withdrawable: number;
  totalLoans: number;
  sovereignTreasuryMarkValue: number;
  propBookMarkValue: number;
  borrowings: BankBorrowings;
  autoUpstreamPercent?: number;
  canMutate: boolean;
  onChanged: () => Promise<void>;
  showToast: ShowToast;
}) {
  const position = assessCapital({
    cashReserves,
    totalLoans,
    sovereignTreasuryMarkValue,
    borrowings,
    propBookMarkValue,
  });
  const shortfall = capitalShortfall(position);
  const [amountInput, setAmountInput] = useState<string | null>(null);
  const amount = amountInput ?? (shortfall > 0 ? String(shortfall) : "");
  const [busy, setBusy] = useState(false);
  const [pendingSweepPct, setPendingSweepPct] = useState<number | null>(null);
  const [savingSweep, setSavingSweep] = useState(false);
  const sweepPct = pendingSweepPct ?? autoUpstreamPercent;

  const saveAutoUpstream = async (pct: number) => {
    setSavingSweep(true);
    setPendingSweepPct(pct);
    try {
      const res = await fetch(`/api/corporations/${corporationId}/bank/upstream`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoUpstreamPercent: pct }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        setPendingSweepPct(null);
        showToast(apiErrorText(json, "Could not update auto-upstream setting"), "error");
        return;
      }
      showToast(json.message ?? "Auto-upstream setting saved.", "success");
      await onChanged();
      setPendingSweepPct(null);
    } finally {
      setSavingSweep(false);
    }
  };

  const minPercent = (MIN_CAPITAL_RATIO * 100).toFixed(0);

  const move = async (direction: "in" | "out") => {
    const a = parseFloat(amount);
    if (!(a > 0)) {
      showToast("Positive amount required", "error");
      return;
    }
    setBusy(true);
    try {
      const path = direction === "in" ? "recapitalize" : "upstream";
      const res = await fetch(`/api/corporations/${corporationId}/bank/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: a }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        showToast(apiErrorText(json, "Could not move capital"), "error");
        return;
      }
      showToast(
        direction === "in"
          ? `Posted ${formatBankMoney(a, currency)} from the corporation treasury: it now stands behind depositors and lifts the capital ratio toward the ${minPercent}% minimum.`
          : `Withdrew ${formatBankMoney(a, currency)} to the treasury: only cash above the reserve requirement can leave, and only while capital clears the ${minPercent}% minimum.`,
        "success"
      );
      setAmountInput("");
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  if (!canMutate) return null;

  return (
    <BankPanel kind="ceoControl" title="Capital adequacy">
      <div className="space-y-2 py-1.5">
        <p className="text-body-sm text-muted">
          The supervisor requires the corporation&apos;s own cash, after every borrowed claim on it,
          to cover at least {minPercent}% of the loan book plus the bank&apos;s own investments.
          Money moved here comes out of the corporation&apos;s treasury, crosses into the bank and
          stands behind the depositors. It can only come back out of reserves the bank holds above
          its requirement, and only while the supervisor rates it adequate.
        </p>
        <p className="text-body-sm text-muted">
          Falling below {minPercent}% starts a {turnsToHours(RECAP_GRACE_TURNS)} clock to post
          capital. Missing it revokes the charter: the bank is wound up in an orderly way and
          remaining capital is returned. That is not a bank failure: depositors are paid out, they
          do not take a haircut.{" "}
          <Link
            href="/wiki/private-banking"
            className="text-foreground underline decoration-card-border underline-offset-2 hover:decoration-foreground"
          >
            How banking works
          </Link>
        </p>
      </div>
      <div className="grid gap-x-8 gap-y-4 pt-1 md:grid-cols-2">
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
            <StatCell label="Bank cash" value={formatBankMoney(cashReserves, currency)} />
            <StatCell
              label="Held vs deposits"
              value={formatBankMoney(requiredReservesAmount, currency)}
            />
            <StatCell label="Free to withdraw" value={formatBankMoney(withdrawable, currency)} />
            <StatCell
              label="Capital ratio"
              value={`${(position.capitalRatio * 100).toFixed(1)}%`}
              tone={
                shortfall > 0
                  ? "text-error"
                  : position.standing === "stressed"
                    ? "text-warning"
                    : "text-success"
              }
            />
          </div>
          {shortfall > 0 ? (
            <p className="text-body-sm text-error">
              Below the {minPercent}% minimum. Post {formatBankMoney(shortfall, currency)} to clear
              it, within {turnsToHours(RECAP_GRACE_TURNS)} of the breach starting, or the charter is
              revoked.
            </p>
          ) : position.standing === "stressed" ? (
            <p className="text-body-sm text-muted">
              Capital {(position.capitalRatio * 100).toFixed(1)}%, above the {minPercent}% minimum
              but failing the supervisor&apos;s shock scenario: payouts stay barred until the
              stressed ratio clears. No capital shortfall at current book values.
            </p>
          ) : (
            <p className="text-body-sm text-muted">
              Capital {(position.capitalRatio * 100).toFixed(1)}%, above the {minPercent}% minimum
              and clearing the shock scenario. No capital shortfall at current book values.
            </p>
          )}
        </div>
        {canMutate && (
          <div className="space-y-2">
            {withdrawable > 0 && (
              <p
                className={`text-body-sm ${
                  Number(amount) > withdrawable * 0.75 ? "text-warning" : "text-muted"
                }`}
              >
                Free to withdraw leaves the bank enough capital to stay adequate at today&apos;s
                prices. Bonds are re-priced every turn at what buyers will pay, so taking out close
                to the limit leaves little room: if the bank&apos;s cash, loans and bonds fall below
                what it owes depositors, it fails and the charter is lost.
              </p>
            )}
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-body-sm text-muted">
                Amount
                <input
                  value={amount}
                  onChange={(e) => setAmountInput(e.target.value)}
                  inputMode="decimal"
                  aria-label="Capital transfer amount"
                  className="h-8 w-40 rounded-md border border-card-border bg-background px-2 font-mono text-body-sm text-foreground focus:border-foreground focus:outline-none"
                />
              </label>
              <SmallButton tone="primary" onClick={() => void move("in")} disabled={busy}>
                {busy ? "Working..." : "Move into bank"}
              </SmallButton>
              {withdrawable > 0 && (
                <SmallButton
                  onClick={() => void move("out")}
                  disabled={busy || withdrawable <= 0}
                  title={
                    withdrawable > 0
                      ? undefined
                      : "Nothing free to withdraw: reserves are required against deposits, or the supervisor has not cleared the bank."
                  }
                >
                  Withdraw to treasury
                </SmallButton>
              )}
            </div>
            <p className="text-caption text-muted">
              {`Source: the corporation's treasury. Available: ${formatBankMoney(treasuryAvailable, currency)}.`}
            </p>
            <div className="mt-4 border-t border-card-border/70 pt-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-body-sm font-medium text-foreground">
                  Automatic profit sweep (auto-upstream)
                </span>
                <span className="font-mono text-caption text-muted">
                  {sweepPct > 0 ? `${sweepPct}% of positive net income` : "Off"}
                </span>
              </div>
              <p className="text-caption text-muted">
                Optionally sweep a share of each turn&apos;s net banking profit straight into the
                holding company&apos;s treasury. Always capped at surplus cash above required
                reserves while the bank stays adequate.
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                {[0, 25, 50, 75, 100].map((pct) => (
                  <SmallButton
                    key={pct}
                    tone={sweepPct === pct ? "primary" : undefined}
                    onClick={() => void saveAutoUpstream(pct)}
                    disabled={savingSweep || sweepPct === pct}
                  >
                    {pct === 0 ? "Off" : `${pct}%`}
                  </SmallButton>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </BankPanel>
  );
}

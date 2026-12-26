"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/contexts/ToastContext";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatPercent } from "@/lib/ui/numbers";
import { formatBankMoney } from "@/components/banking/formatBankMoney";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  canChairRevokeBankCharter,
  hasActiveSupervisoryRestrictions,
  type SupervisoryOrder,
  type SupervisoryStressTestResult,
} from "@/lib/banking/rules/supervision";

export interface SupervisedBankSummary {
  id: string;
  name: string;
  status: "active" | "revoked" | "failed";
  deposits: number;
  capitalStanding: "adequate" | "stressed" | "undercapitalized";
  warningBand: "green" | "amber" | "red";
  panicTurns: number;
  supervisoryOrder?: SupervisoryOrder | null;
}

const LENDING_CAP_CHOICES: ReadonlyArray<{ label: string; value: number | null }> = [
  { label: "Full", value: null },
  { label: "50%", value: 0.5 },
  { label: "25%", value: 0.25 },
  { label: "Freeze", value: 0 },
];

function formatCappedPct(ratio: number): string {
  const pct = ratio * 100;
  if (pct > 999) return ">999%";
  return formatPercent(pct, 1);
}

export function BankSupervisionDrawer({
  bank,
  currency,
  isAdmin,
  stressResult,
  onStressResult,
  onMutated,
  onRevoked,
}: {
  bank: SupervisedBankSummary;
  currency: CurrencyCode;
  isAdmin: boolean;
  stressResult?: SupervisoryStressTestResult;
  onStressResult: (result: SupervisoryStressTestResult) => void;
  onMutated: () => Promise<void>;
  onRevoked: () => void;
}) {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [targetedAmount, setTargetedAmount] = useState("");
  const [pca, setPca] = useState(() => ({
    freezeDiv: bank.supervisoryOrder?.dividendFreeze === true,
    lendingCap:
      typeof bank.supervisoryOrder?.lendingCapFraction === "number"
        ? bank.supervisoryOrder.lendingCapFraction
        : null,
    maxDepOffset:
      typeof bank.supervisoryOrder?.maxDepositOffset === "number"
        ? String(bank.supervisoryOrder.maxDepositOffset)
        : "",
    reason: bank.supervisoryOrder?.reason ?? "",
  }));
  const [revokeReason, setRevokeReason] = useState("");
  const [confirmingRevoke, setConfirmingRevoke] = useState(false);

  const pcaActive = hasActiveSupervisoryRestrictions(bank.supervisoryOrder);
  const revokeGate = canChairRevokeBankCharter({
    isAdmin,
    charter: {
      status: bank.status,
      capitalStanding: bank.capitalStanding,
      warningBand: bank.warningBand,
      panicTurns: bank.panicTurns,
    },
  });

  const runStressTest = async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/banking/currency/${currency.toLowerCase()}/supervise`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stress_test", corporationId: bank.id }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        stressTest?: SupervisoryStressTestResult;
      };
      if (!res.ok || !json.stressTest) {
        showToast(apiErrorText(json, "Stress test failed"), "error");
        return;
      }
      onStressResult(json.stressTest);
      showToast(
        json.stressTest.passed
          ? `${bank.name} passed severe supervisory stress test`
          : `${bank.name} failed supervisory stress test`,
        json.stressTest.passed ? "success" : "error"
      );
    } finally {
      setBusy(false);
    }
  };

  const sendTargetedLiquidity = async () => {
    const amount = Number(targetedAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      showToast("Enter a positive liquidity support amount", "error");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/banking/currency/${currency.toLowerCase()}/supervise`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "targeted_liquidity",
          corporationId: bank.id,
          amount: Math.floor(amount),
          operationId: crypto.randomUUID(),
          reason: `Targeted supervisory liquidity for ${bank.name}`,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; amount?: number };
      if (!res.ok) {
        showToast(apiErrorText(json, "Targeted liquidity failed"), "error");
        return;
      }
      showToast(
        `Advanced ${formatBankMoney(json.amount ?? Math.floor(amount), currency)} to ${bank.name}`,
        "success"
      );
      setTargetedAmount("");
      await onMutated();
    } finally {
      setBusy(false);
    }
  };

  const applyPcaOrder = async (liftAll = false) => {
    const parsedDepOffset =
      !liftAll && pca.maxDepOffset.trim() !== "" ? parseFloat(pca.maxDepOffset) : null;
    if (parsedDepOffset !== null && !Number.isFinite(parsedDepOffset)) {
      showToast("Enter a valid max deposit offset or leave blank", "error");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/banking/currency/${currency.toLowerCase()}/supervise`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_pca_order",
          corporationId: bank.id,
          dividendFreeze: liftAll ? false : pca.freezeDiv,
          lendingCapFraction: liftAll ? null : pca.lendingCap,
          maxDepositOffset: parsedDepOffset,
          reason: liftAll ? "Supervisory restrictions lifted" : pca.reason.trim() || undefined,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        showToast(apiErrorText(json, "Failed to update PCA order"), "error");
        return;
      }
      showToast(
        liftAll ? `Lifted PCA restrictions on ${bank.name}` : `PCA order updated for ${bank.name}`,
        "success"
      );
      if (liftAll) {
        setPca({ freezeDiv: false, lendingCap: null, maxDepOffset: "", reason: "" });
      }
      await onMutated();
    } finally {
      setBusy(false);
    }
  };

  const revokeCharter = async () => {
    if (revokeReason.trim().length < 3) {
      showToast("Provide a short supervisory reason (at least 3 characters)", "error");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/banking/currency/${currency.toLowerCase()}/supervise`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "revoke_charter",
          corporationId: bank.id,
          reason: revokeReason.trim(),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        showToast(apiErrorText(json, "Charter revocation failed"), "error");
        return;
      }
      showToast(`${bank.name} placed into receivership (charter revoked)`, "success");
      setConfirmingRevoke(false);
      onRevoked();
      await onMutated();
    } finally {
      setBusy(false);
    }
  };

  return (
    <tr className="bg-card-elevated/25">
      <td colSpan={8} className="px-4 py-4">
        <div className="grid gap-6 lg:grid-cols-3">
          {/* Tool 1: Stress Test + Targeted Liquidity */}
          <div className="space-y-4 border-b border-card-border/60 pb-4 lg:border-b-0 lg:border-r lg:pb-0 lg:pr-5">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-body-sm font-semibold text-foreground">
                  Supervisory stress test
                </span>
                <Button
                  size="sm"
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void runStressTest()}
                >
                  Run stress test
                </Button>
              </div>
              <p className="text-body-sm text-muted">
                Tests 15% loan-default wave + 25% deposit run simultaneously.
              </p>
              {stressResult && (
                <div
                  className={`rounded-md border px-3 py-2 text-body-sm ${
                    stressResult.passed
                      ? "border-success/35 bg-success/10 text-foreground"
                      : "border-error/40 bg-error/10 text-foreground"
                  }`}
                >
                  <div className="flex items-baseline justify-between font-semibold">
                    <span className={stressResult.passed ? "text-success" : "text-error"}>
                      {stressResult.passed ? "STRESS PASS" : "STRESS FAIL"}
                    </span>
                    <span className="font-mono">
                      Post-shock cap {formatCappedPct(stressResult.postShockCapitalRatio)}
                    </span>
                  </div>
                  <p className="mt-1 text-muted">{stressResult.verdict}</p>
                  {stressResult.liquidityShortfall > 0 && (
                    <p className="mt-1 font-mono text-error">
                      Liquidity shortfall:{" "}
                      {formatBankMoney(stressResult.liquidityShortfall, currency)}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-2 border-t border-card-border/50 pt-3">
              <span className="text-body-sm font-semibold text-foreground">
                Targeted bank liquidity
              </span>
              <div className="flex items-center gap-2">
                <input
                  aria-label={`Targeted liquidity for ${bank.name}`}
                  type="number"
                  min="1"
                  step="1"
                  value={targetedAmount}
                  onChange={(e) => setTargetedAmount(e.target.value)}
                  placeholder={`Amount (${currency})`}
                  disabled={busy}
                  className="min-w-0 flex-1 rounded-md border border-card-border bg-background px-2.5 py-1.5 font-mono text-body-sm text-foreground"
                />
                <Button
                  size="sm"
                  type="button"
                  disabled={busy || !targetedAmount}
                  onClick={() => void sendTargetedLiquidity()}
                >
                  Advance
                </Button>
              </div>
              {bank.deposits > 0 && (
                <div className="flex items-center gap-1.5 text-body-sm">
                  <span className="text-muted">Quick:</span>
                  {([0.1, 0.25] as const).map((frac) => (
                    <button
                      key={frac}
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        setTargetedAmount(String(Math.max(1, Math.floor(bank.deposits * frac))))
                      }
                      className="h-6 rounded border border-card-border px-2 text-body-sm text-muted hover:text-foreground"
                    >
                      {formatPercent(frac * 100, 0)} dep
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Tool 2: Prompt Corrective Action (PCA) Restrictions */}
          <div className="space-y-3 border-b border-card-border/60 pb-4 lg:border-b-0 lg:border-r lg:pb-0 lg:pr-5">
            <span className="block text-body-sm font-semibold text-foreground">
              Prompt Corrective Action (PCA)
            </span>
            <label className="flex items-center gap-2 text-body-sm text-foreground">
              <input
                type="checkbox"
                checked={pca.freezeDiv}
                onChange={(e) => setPca((prev) => ({ ...prev, freezeDiv: e.target.checked }))}
                disabled={busy}
                className="accent-primary"
              />
              Freeze dividends &amp; cash upstreaming
            </label>
            <div className="space-y-1">
              <span className="block text-body-sm text-muted">Lending cap</span>
              <div
                className="flex gap-1 overflow-x-auto border-b border-card-border"
                role="group"
                aria-label="Lending cap"
              >
                {LENDING_CAP_CHOICES.map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    disabled={busy}
                    aria-pressed={pca.lendingCap === opt.value}
                    onClick={() => setPca((prev) => ({ ...prev, lendingCap: opt.value }))}
                    className={`shrink-0 whitespace-nowrap border-b-2 px-2.5 py-1.5 text-body-sm font-medium transition-colors ${
                      pca.lendingCap === opt.value
                        ? "border-primary text-foreground"
                        : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1 text-body-sm text-muted">
                <span>Max dep offset (pp)</span>
                <input
                  type="number"
                  step="0.25"
                  min="-8"
                  max="4"
                  value={pca.maxDepOffset}
                  onChange={(e) => setPca((prev) => ({ ...prev, maxDepOffset: e.target.value }))}
                  placeholder="No cap"
                  disabled={busy}
                  className="w-full rounded-md border border-card-border bg-background px-2 py-1 font-mono text-body-sm text-foreground"
                />
              </label>
              <label className="space-y-1 text-body-sm text-muted">
                <span>Order reason</span>
                <input
                  value={pca.reason}
                  onChange={(e) => setPca((prev) => ({ ...prev, reason: e.target.value }))}
                  placeholder="Capital rebuild"
                  maxLength={160}
                  disabled={busy}
                  className="w-full rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                type="button"
                disabled={busy}
                onClick={() => void applyPcaOrder(false)}
              >
                Apply PCA
              </Button>
              {pcaActive && (
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void applyPcaOrder(true)}
                >
                  Lift restrictions
                </Button>
              )}
            </div>
          </div>

          {/* Tool 3: Receivership / Charter Revocation */}
          <div className="space-y-2.5">
            <span className="block text-body-sm font-semibold text-error">
              Receivership &amp; charter revocation
            </span>
            <p className="text-body-sm text-muted">
              {revokeGate.ok
                ? "Places this bank into receivership and closes its charter."
                : revokeGate.reason}
            </p>
            <input
              aria-label={`Revocation reason for ${bank.name}`}
              value={revokeReason}
              onChange={(e) => setRevokeReason(e.target.value)}
              placeholder="Supervisory reason (min 3 chars)"
              maxLength={160}
              disabled={!revokeGate.ok || busy}
              className="w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground disabled:opacity-50"
            />
            {confirmingRevoke ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  type="button"
                  variant="secondary"
                  disabled={busy || revokeReason.trim().length < 3}
                  onClick={() => void revokeCharter()}
                  className="border-error/50 text-error hover:bg-error/10"
                >
                  Confirm revoke charter
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setConfirmingRevoke(false)}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <Button
                size="sm"
                type="button"
                variant="secondary"
                disabled={!revokeGate.ok || busy || revokeReason.trim().length < 3}
                onClick={() => setConfirmingRevoke(true)}
                className="border-error/40 text-error hover:bg-error/10"
              >
                Place into receivership
              </Button>
            )}
          </div>
        </div>
      </td>
    </tr>
  );
}

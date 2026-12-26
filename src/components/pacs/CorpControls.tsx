"use client";

import { useState } from "react";
import Link from "next/link";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatPacMoney, pacCurrencySymbol } from "@/lib/pacs/rules/view";
import { computeQuickFillContributionAmount } from "@/lib/pacs/rules/contributionLaws";
import { formatPercent } from "@/lib/ui/numbers";
import { PAC_BTN_PRIMARY, PAC_BTN_SECONDARY, PAC_INPUT_CLASS, PacSegmentedControl } from "./PacUi";
import type { PacCorporationRow, PacGroupRules } from "./types";

interface CorpControlsProps {
  groupId: string;
  countryId: string;
  corp: PacCorporationRow;
  rules: Pick<
    PacGroupRules,
    "minContribution" | "maxContribution" | "corpTargetMax" | "corpTargetPercentCap"
  >;
  onDone: () => Promise<void>;
}

function defaultFixedTarget(
  corp: PacCorporationRow,
  rules: Pick<PacGroupRules, "minContribution" | "corpTargetMax">
): string {
  if (corp.targetForGroup?.mode === "fixed" && corp.targetForGroup.amount > 0) {
    return String(corp.targetForGroup.amount);
  }
  return String(Math.min(rules.corpTargetMax, Math.max(rules.minContribution, 1000)));
}

function defaultPercentTarget(corp: PacCorporationRow, corpTargetPercentCap: number): string {
  if (corp.targetForGroup?.mode === "percent" && corp.targetForGroup.percent > 0) {
    return String(Math.round(corp.targetForGroup.percent * 10000) / 100);
  }
  const halfCap = Math.round(((corpTargetPercentCap * 100) / 2) * 100) / 100;
  return String(halfCap > 0 ? halfCap : 0.5);
}

export function CorpControls({ groupId, countryId, corp, rules, onDone }: CorpControlsProps) {
  const [expanded, setExpanded] = useState(false);
  const [amount, setAmount] = useState(String(Math.max(rules.minContribution, 100)));
  const [mode, setMode] = useState<"fixed" | "percent">(corp.targetForGroup?.mode ?? "fixed");
  const [targetValue, setTargetValue] = useState(() =>
    corp.targetForGroup?.mode === "percent"
      ? defaultPercentTarget(corp, rules.corpTargetPercentCap)
      : defaultFixedTarget(corp, rules)
  );
  const [status, setStatus] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const [busy, setBusy] = useState(false);

  function handleModeChange(nextMode: "fixed" | "percent") {
    setMode(nextMode);
    setStatus(null);
    setTargetValue(
      nextMode === "percent"
        ? defaultPercentTarget(corp, rules.corpTargetPercentCap)
        : defaultFixedTarget(corp, rules)
    );
  }

  async function contribute() {
    const parsed = Math.round(Number(amount));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setStatus({ text: "Enter a whole positive amount.", tone: "error" });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch(`/api/pacs/${groupId}/contribute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contributor: "corporation",
          corporationId: corp.corporationId,
          amount: parsed,
        }),
      });
      const json = await response.json();
      if (!response.ok) {
        setStatus({ text: apiErrorText(json, "Could not contribute."), tone: "error" });
        return;
      }
      setStatus({
        text: `Recorded ${formatPacMoney(parsed, countryId)} gift from ${corp.name}.`,
        tone: "ok",
      });
      await onDone();
    } catch {
      setStatus({ text: "Network error. The gift was not recorded.", tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function saveTarget() {
    const numeric = Number(targetValue);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      setStatus({ text: "Enter a positive recurring target.", tone: "error" });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const body =
        mode === "fixed"
          ? {
              corporationId: corp.corporationId,
              mode,
              amount: Math.round(numeric),
            }
          : {
              corporationId: corp.corporationId,
              mode,
              percent: numeric / 100,
            };
      const response = await fetch(`/api/pacs/${groupId}/corp-target`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await response.json();
      if (!response.ok) {
        setStatus({
          text: apiErrorText(json, "Could not save the recurring target."),
          tone: "error",
        });
        return;
      }
      setStatus({
        text: "Recurring target saved. This company will give every turn.",
        tone: "ok",
      });
      await onDone();
    } catch {
      setStatus({ text: "Network error. The recurring target was not saved.", tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function clearTarget() {
    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch(`/api/pacs/${groupId}/corp-target`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ corporationId: corp.corporationId }),
      });
      const json = await response.json();
      if (!response.ok) {
        setStatus({
          text: apiErrorText(json, "Could not clear the recurring target."),
          tone: "error",
        });
        return;
      }
      setStatus({ text: "Recurring target cleared.", tone: "ok" });
      await onDone();
    } catch {
      setStatus({ text: "Network error. The recurring target was not cleared.", tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  const symbol = pacCurrencySymbol(countryId).trim();
  const maxPctLabel = `${Math.round(rules.corpTargetPercentCap * 10000) / 100}%`;

  return (
    <div className="space-y-2.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <Link
              href={`/corporation/${corp.corporationId}`}
              className="font-medium text-primary hover:underline"
            >
              {corp.name}
            </Link>
            <span className="font-mono tabular-nums text-muted">
              Cash {formatPacMoney(corp.liquidCapital, countryId, { compact: true })} · Given{" "}
              {formatPacMoney(corp.contributed, countryId)} ({formatPercent(corp.share * 100, 1)})
            </span>
          </div>
          {corp.targetForGroup && (
            <div className="mt-0.5 text-body-sm text-muted">
              Recurring:{" "}
              <span className="font-mono tabular-nums text-foreground">
                {corp.targetForGroup.mode === "percent"
                  ? `${Math.round(corp.targetForGroup.percent * 10000) / 100}% cash/turn`
                  : `${formatPacMoney(corp.targetForGroup.amount, countryId)}/turn`}
              </span>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          aria-expanded={expanded}
          className={PAC_BTN_SECONDARY}
        >
          {expanded ? "Close" : "Manage giving"}
        </button>
      </div>

      {expanded && (
        <div className="space-y-3 rounded-lg border border-card-border bg-background p-3 text-body-sm">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <div className="font-semibold uppercase tracking-[0.08em] text-muted">
                One-time gift
              </div>
              <div className="space-y-2">
                <div className="flex items-end gap-2">
                  <label className="min-w-0 flex-1 text-muted">
                    Amount ({formatPacMoney(rules.minContribution, countryId)} to{" "}
                    {formatPacMoney(rules.maxContribution, countryId)})
                    <input
                      id={`corp-gift-${corp.corporationId}`}
                      type="number"
                      inputMode="numeric"
                      min={rules.minContribution}
                      max={rules.maxContribution}
                      value={amount}
                      disabled={busy}
                      onChange={(event) => setAmount(event.target.value)}
                      className={`${PAC_INPUT_CLASS} mt-1 bg-card font-mono tabular-nums`}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void contribute()}
                    className={PAC_BTN_PRIMARY}
                  >
                    Give
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    { label: "25%", fraction: 0.25 },
                    { label: "50%", fraction: 0.5 },
                    { label: "Max Legal", fraction: 1 },
                  ].map((quick) => (
                    <button
                      key={quick.label}
                      type="button"
                      disabled={busy || corp.liquidCapital <= 0}
                      onClick={() => {
                        const next = computeQuickFillContributionAmount({
                          fraction: quick.fraction,
                          minLegal: rules.minContribution,
                          maxLegal: rules.maxContribution,
                          availableBalance: corp.liquidCapital,
                        });
                        if (next > 0) setAmount(String(next));
                      }}
                      className="h-7 rounded-md border border-card-border bg-card px-2 font-mono text-caption tabular-nums text-muted transition-colors hover:bg-card-elevated hover:text-foreground disabled:opacity-45"
                    >
                      {quick.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="space-y-2 border-t border-card-border/60 pt-3 sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold uppercase tracking-[0.08em] text-muted">
                  Recurring target (/turn)
                </span>
                <PacSegmentedControl
                  ariaLabel={`Recurring mode for ${corp.name}`}
                  value={mode}
                  disabled={busy}
                  onChange={handleModeChange}
                  options={[
                    { value: "fixed", label: `Fixed ${symbol}/turn` },
                    { value: "percent", label: "% cash/turn" },
                  ]}
                />
              </div>
              <div className="flex items-end gap-2">
                <label className="min-w-0 flex-1 text-muted">
                  {mode === "percent"
                    ? `Share of cash (max ${maxPctLabel}/turn)`
                    : `Amount (max ${formatPacMoney(rules.corpTargetMax, countryId)}/turn)`}
                  <input
                    id={`corp-target-value-${corp.corporationId}`}
                    type="number"
                    inputMode="decimal"
                    step={mode === "percent" ? "0.1" : "1"}
                    min={mode === "percent" ? "0.01" : "1"}
                    max={
                      mode === "percent"
                        ? Math.round(rules.corpTargetPercentCap * 10000) / 100
                        : rules.corpTargetMax
                    }
                    value={targetValue}
                    disabled={busy}
                    onChange={(event) => setTargetValue(event.target.value)}
                    className={`${PAC_INPUT_CLASS} mt-1 bg-card font-mono tabular-nums`}
                  />
                </label>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void saveTarget()}
                  className={PAC_BTN_SECONDARY}
                >
                  Save
                </button>
                {corp.targetForGroup && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void clearTarget()}
                    className="inline-flex h-8 shrink-0 items-center px-1.5 text-body-sm font-medium text-error hover:underline disabled:opacity-45"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          </div>

          {status && (
            <p
              role={status.tone === "error" ? "alert" : "status"}
              className={`text-body-sm ${status.tone === "error" ? "text-error" : "text-muted"}`}
            >
              {status.text}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

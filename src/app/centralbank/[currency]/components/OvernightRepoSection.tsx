"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { InlineError } from "@/components/ui/InlineError";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatPercent } from "@/lib/ui/numbers";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { formatNativeCurrency } from "./centralBankUtils";
import { CentralBankRow, CentralBankSection } from "./CentralBankSection";

export function OvernightRepoSection({
  countryId,
  currencyCode,
  m2,
  primeRate,
  currentRate,
  currentTarget,
  currentBalance,
  interestPaidLifetime,
  canOperate,
  onChanged,
}: {
  countryId: CountryId;
  currencyCode: CurrencyCode;
  m2: number;
  primeRate: number;
  currentRate: number | null;
  currentTarget: number;
  currentBalance: number;
  interestPaidLifetime: number;
  canOperate: boolean;
  onChanged: () => void;
}) {
  const [rateStr, setRateStr] = useState(
    currentRate != null ? String(currentRate) : String(Math.max(0, primeRate - 0.25))
  );
  const [targetStr, setTargetStr] = useState(
    currentTarget > 0 ? String(Math.round(currentTarget)) : ""
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fmt = (amount: number) => formatNativeCurrency(amount, currencyCode);
  const parsedTargetPreview = Number(targetStr);
  const targetPreview =
    targetStr.trim() !== "" && Number.isFinite(parsedTargetPreview) && parsedTargetPreview > 0
      ? fmt(parsedTargetPreview)
      : null;

  async function save(overrideTarget?: number | null, overrideRate?: number | null) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const targetVal =
        overrideTarget !== undefined
          ? (overrideTarget ?? 0)
          : targetStr.trim() === ""
            ? 0
            : Number(targetStr);
      const rateVal =
        overrideRate !== undefined
          ? overrideRate
          : targetVal <= 0
            ? null
            : rateStr.trim() === ""
              ? Math.max(0, primeRate - 0.25)
              : Number(rateStr);

      if (!Number.isFinite(targetVal) || targetVal < 0) {
        setError("Enter a non-negative target drain.");
        return;
      }
      if (rateVal !== null && (!Number.isFinite(rateVal) || rateVal < 0 || rateVal > primeRate)) {
        setError(
          `Offer rate must be between 0.00% and the prime rate (${formatPercent(primeRate, 2)}).`
        );
        return;
      }

      const res = await fetch(`/api/country/${countryId}/central-bank/policy-tools`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_overnight_repo",
          overnightRepoRate: targetVal <= 0 ? null : rateVal,
          overnightRepoTargetDrain: Math.round(targetVal),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(apiErrorText(json, "Failed to update ON RRP facility."));
        return;
      }
      if (targetVal <= 0) {
        setTargetStr("");
        setMessage("ON RRP facility paused. Sterilized balances will unwind back into M2.");
      } else {
        setTargetStr(String(Math.round(targetVal)));
        if (rateVal !== null) setRateStr(String(rateVal));
        setMessage(
          `ON RRP set to ${formatPercent(rateVal ?? 0, 2)} targeting ${fmt(Math.round(targetVal))} drain.`
        );
      }
      onChanged();
    } catch {
      setError("Network error while updating ON RRP facility.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid items-start gap-x-10 gap-y-8 lg:grid-cols-12">
      <div className="min-w-0 lg:col-span-7">
        <CentralBankSection
          title="Overnight reverse repo (ON RRP)"
          meta="Drain excess broad money each turn without selling sovereign bonds. Parked funds sit outside M2 and earn the ON RRP offer rate."
        >
          {canOperate ? (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-body-sm text-muted">
                  <span className="block">
                    Offer rate (0% to Prime {formatPercent(primeRate, 2)})
                  </span>
                  <input
                    aria-label="ON RRP offer rate"
                    type="number"
                    min="0"
                    max={primeRate}
                    step="0.25"
                    value={rateStr}
                    onChange={(e) => setRateStr(e.target.value)}
                    disabled={busy}
                    className="w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 font-mono text-body-sm text-foreground"
                  />
                </label>
                <label className="space-y-1 text-body-sm text-muted">
                  <span className="flex items-baseline justify-between gap-2">
                    <span>Target drain ({currencyCode})</span>
                    {targetPreview && (
                      <span className="font-mono font-semibold text-foreground">
                        = {targetPreview}
                      </span>
                    )}
                  </span>
                  <input
                    aria-label="ON RRP target drain"
                    type="number"
                    min="0"
                    step="1"
                    value={targetStr}
                    onChange={(e) => setTargetStr(e.target.value)}
                    placeholder="0 (facility paused)"
                    disabled={busy}
                    className="w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 font-mono text-body-sm text-foreground"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-body-sm text-muted">Target presets:</span>
                {(
                  [
                    ["Off", 0],
                    ["5% M2", Math.round(m2 * 0.05)],
                    ["10% M2", Math.round(m2 * 0.1)],
                    ["20% M2", Math.round(m2 * 0.2)],
                  ] as const
                ).map(([label, amt]) => (
                  <button
                    key={label}
                    type="button"
                    disabled={busy}
                    onClick={() => setTargetStr(amt > 0 ? String(amt) : "")}
                    className="h-6 rounded-md border border-card-border px-2 text-body-sm font-medium text-muted transition-colors hover:bg-card-elevated hover:text-foreground disabled:opacity-40"
                  >
                    {label}
                  </button>
                ))}
                <span className="ml-auto flex items-center gap-1.5">
                  <Button size="sm" type="button" disabled={busy} onClick={() => void save()}>
                    {busy ? "Saving..." : "Update ON RRP"}
                  </Button>
                  {currentTarget > 0 && (
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void save(0, null)}
                    >
                      Pause
                    </Button>
                  )}
                </span>
              </div>

              {message && <p className="text-body-sm text-success">{message}</p>}
              <InlineError error={error} className="text-body-sm text-error" />
            </div>
          ) : (
            <p className="text-body-sm text-muted">
              The sitting Chair can set an ON RRP rate up to Prime and a target M2 drain cap (up to
              35% of broad deposits).
            </p>
          )}
        </CentralBankSection>
      </div>

      <div className="min-w-0 lg:col-span-5">
        <CentralBankSection
          title="Facility status"
          meta="Current sterilization balances and interest costs."
        >
          <div>
            <CentralBankRow
              label="Sterilized balance"
              note="Broad deposits parked outside M2"
              value={<span className="font-mono">{fmt(currentBalance)}</span>}
            />
            <CentralBankRow
              label="Offer rate"
              note="Annualized yield paid on parked funds"
              value={
                <span className="font-mono">
                  {currentRate != null ? formatPercent(currentRate, 2) : "Off"}
                </span>
              }
            />
            <CentralBankRow
              label="Target drain cap"
              note="Maximum broad money drained per turn"
              value={<span className="font-mono">{fmt(currentTarget)}</span>}
            />
            <CentralBankRow
              label="Interest paid"
              note="Lifetime ON RRP interest expense"
              value={<span className="font-mono">{fmt(interestPaidLifetime)}</span>}
            />
          </div>
        </CentralBankSection>
      </div>
    </div>
  );
}

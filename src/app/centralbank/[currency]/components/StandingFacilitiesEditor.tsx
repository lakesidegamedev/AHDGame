"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/contexts/ToastContext";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatPercent, formatPercentDelta } from "@/lib/ui/numbers";
import { formatBankMoney } from "@/components/banking/formatBankMoney";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countriesCore";
import { CentralBankRow, CentralBankSection } from "./CentralBankSection";

export interface PolicyCorridorsView {
  primeRate: number;
  iorbRate?: number;
  discountWindowRate: number;
  discountWindowSpreadPp: number;
  depositCorridor: { minOffset: number; maxOffset: number };
  lendingCorridor: { minOffset: number; maxOffset: number };
}

function formatOffsetRange(minOffset: number, maxOffset: number, minDigits: number): string {
  const lo = formatPercentDelta(minOffset, minDigits).replace("%", "");
  const hi = formatPercentDelta(maxOffset, 1).replace("%", "");
  return `${lo} to ${hi} pp`;
}

export function StandingFacilitiesEditor({
  countryId,
  currency,
  corridors,
  iorbRateDisplay,
  iorbLifetimePaid,
  canEdit,
  onSaved,
}: {
  countryId?: CountryId;
  currency: CurrencyCode;
  corridors: PolicyCorridorsView;
  iorbRateDisplay: number | null;
  iorbLifetimePaid: number;
  canEdit: boolean;
  onSaved: () => Promise<void>;
}) {
  const { showToast } = useToast();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(() => ({
    iorb: (corridors.iorbRate ?? Math.max(0, corridors.primeRate - 0.25)).toFixed(2),
    dwSpread: String(corridors.discountWindowSpreadPp),
    depMin: String(corridors.depositCorridor.minOffset),
    depMax: String(corridors.depositCorridor.maxOffset),
    lendMin: String(corridors.lendingCorridor.minOffset),
    lendMax: String(corridors.lendingCorridor.maxOffset),
  }));

  const openEditor = () => {
    setForm({
      iorb: (corridors.iorbRate ?? Math.max(0, corridors.primeRate - 0.25)).toFixed(2),
      dwSpread: String(corridors.discountWindowSpreadPp),
      depMin: String(corridors.depositCorridor.minOffset),
      depMax: String(corridors.depositCorridor.maxOffset),
      lendMin: String(corridors.lendingCorridor.minOffset),
      lendMax: String(corridors.lendingCorridor.maxOffset),
    });
    setEditing(true);
  };

  const save = async () => {
    if (!countryId) return;
    const iorbRate = parseFloat(form.iorb);
    const discountWindowSpreadPp = parseFloat(form.dwSpread);
    const depMin = parseFloat(form.depMin);
    const depMax = parseFloat(form.depMax);
    const lendMin = parseFloat(form.lendMin);
    const lendMax = parseFloat(form.lendMax);

    if (
      !Number.isFinite(iorbRate) ||
      !Number.isFinite(discountWindowSpreadPp) ||
      !Number.isFinite(depMin) ||
      !Number.isFinite(depMax) ||
      !Number.isFinite(lendMin) ||
      !Number.isFinite(lendMax)
    ) {
      showToast("Enter valid numeric facility rates and corridors", "error");
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(`/api/country/${countryId}/central-bank/policy-tools`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_standing_facilities",
          iorbRate,
          discountWindowSpreadPp,
          regQDepositCorridor: { minOffset: depMin, maxOffset: depMax },
          regQLendingCorridor: { minOffset: lendMin, maxOffset: lendMax },
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        showToast(apiErrorText(json, "Failed to save standing facilities"), "error");
        return;
      }
      showToast("Standing facilities & corridors updated", "success");
      setEditing(false);
      await onSaved();
    } finally {
      setBusy(false);
    }
  };

  return (
    <CentralBankSection
      title="Standing facilities & rate corridors"
      meta="Interest rates the central bank pays on excess reserves, charges for emergency loans, and allows banks to set."
      action={
        canEdit ? (
          <button
            type="button"
            onClick={() => (editing ? setEditing(false) : openEditor())}
            className="text-body-sm font-medium text-primary hover:underline"
          >
            {editing ? "Cancel" : "Configure"}
          </button>
        ) : undefined
      }
    >
      {!editing ? (
        <div>
          <CentralBankRow
            label="IORB rate"
            note={
              iorbLifetimePaid > 0
                ? `Paid on excess reserves (lifetime paid ${formatBankMoney(iorbLifetimePaid, currency)})`
                : "Interest paid to banks on excess reserves"
            }
            value={
              <span className="font-mono">
                {iorbRateDisplay != null ? formatPercent(iorbRateDisplay, 2) : "-"}
              </span>
            }
          />
          <CentralBankRow
            label="Discount window"
            note="Emergency overnight borrowing rate above Prime"
            value={
              <span className="whitespace-nowrap font-mono">
                {formatPercent(corridors.discountWindowRate, 2)} (Prime +
                {corridors.discountWindowSpreadPp}%)
              </span>
            }
          />
          <CentralBankRow
            label="Reg Q deposit corridor"
            note="Allowed spread vs. Prime on bank deposit rates"
            value={
              <span className="whitespace-nowrap font-mono">
                {formatOffsetRange(
                  corridors.depositCorridor.minOffset,
                  corridors.depositCorridor.maxOffset,
                  1
                )}
              </span>
            }
          />
          <CentralBankRow
            label="Reg Q lending corridor"
            note="Allowed spread vs. Prime on bank loan rates"
            value={
              <span className="whitespace-nowrap font-mono">
                {formatOffsetRange(
                  corridors.lendingCorridor.minOffset,
                  corridors.lendingCorridor.maxOffset,
                  2
                )}
              </span>
            }
          />
        </div>
      ) : (
        <div className="space-y-3 text-body-sm">
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 text-muted">
              <span>IORB rate (0% to Prime)</span>
              <input
                aria-label="IORB rate"
                type="number"
                step="0.25"
                min="0"
                max={corridors.primeRate}
                value={form.iorb}
                onChange={(e) => setForm((prev) => ({ ...prev, iorb: e.target.value }))}
                disabled={busy}
                className="w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 font-mono text-body-sm text-foreground"
              />
            </label>
            <label className="space-y-1 text-muted">
              <span>Discount spread (+pp, 0.5 to 8)</span>
              <input
                aria-label="Discount window spread"
                type="number"
                step="0.25"
                min="0.5"
                max="8"
                value={form.dwSpread}
                onChange={(e) => setForm((prev) => ({ ...prev, dwSpread: e.target.value }))}
                disabled={busy}
                className="w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 font-mono text-body-sm text-foreground"
              />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="space-y-1 text-muted">
              <span>Dep min (pp)</span>
              <input
                type="number"
                step="0.25"
                value={form.depMin}
                onChange={(e) => setForm((prev) => ({ ...prev, depMin: e.target.value }))}
                disabled={busy}
                className="w-full rounded-md border border-card-border bg-background px-2 py-1 font-mono text-body-sm text-foreground"
              />
            </label>
            <label className="space-y-1 text-muted">
              <span>Dep max (pp)</span>
              <input
                type="number"
                step="0.25"
                value={form.depMax}
                onChange={(e) => setForm((prev) => ({ ...prev, depMax: e.target.value }))}
                disabled={busy}
                className="w-full rounded-md border border-card-border bg-background px-2 py-1 font-mono text-body-sm text-foreground"
              />
            </label>
            <label className="space-y-1 text-muted">
              <span>Lend min (pp)</span>
              <input
                type="number"
                step="0.25"
                value={form.lendMin}
                onChange={(e) => setForm((prev) => ({ ...prev, lendMin: e.target.value }))}
                disabled={busy}
                className="w-full rounded-md border border-card-border bg-background px-2 py-1 font-mono text-body-sm text-foreground"
              />
            </label>
            <label className="space-y-1 text-muted">
              <span>Lend max (pp)</span>
              <input
                type="number"
                step="0.25"
                value={form.lendMax}
                onChange={(e) => setForm((prev) => ({ ...prev, lendMax: e.target.value }))}
                disabled={busy}
                className="w-full rounded-md border border-card-border bg-background px-2 py-1 font-mono text-body-sm text-foreground"
              />
            </label>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" type="button" disabled={busy} onClick={() => void save()}>
              {busy ? "Saving..." : "Save facilities"}
            </Button>
            <span className="text-muted">
              IORB pays commercial banks on excess reserves each turn.
            </span>
          </div>
        </div>
      )}
    </CentralBankSection>
  );
}

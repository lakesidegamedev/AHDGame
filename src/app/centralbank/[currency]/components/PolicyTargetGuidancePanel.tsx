"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/contexts/ToastContext";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatPercent } from "@/lib/ui/numbers";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { PolicyToolsSnapshot } from "./centralBankTypes";
import { CentralBankRow } from "./CentralBankSection";

const GUIDANCE_OPTIONS: ReadonlyArray<{
  value: "hawkish" | "neutral" | "dovish";
  label: string;
}> = [
  { value: "hawkish", label: "Hawkish" },
  { value: "neutral", label: "Neutral" },
  { value: "dovish", label: "Dovish" },
];

const GUIDANCE_BADGE: Record<"hawkish" | "neutral" | "dovish", string> = {
  hawkish: "text-success",
  neutral: "text-muted",
  dovish: "text-warning",
};

interface Props {
  countryId: CountryId;
  targetInflation: number;
  eraTargetInflation?: number;
  neutralPrimeRate?: number;
  policyTools?: PolicyToolsSnapshot;
  canEdit: boolean;
  onChanged: () => void;
}

export function PolicyTargetGuidancePanel({
  countryId,
  targetInflation,
  eraTargetInflation,
  neutralPrimeRate,
  policyTools,
  canEdit,
  onChanged,
}: Props) {
  const { showToast } = useToast();
  const [editingTarget, setEditingTarget] = useState(false);
  const [targetInput, setTargetInput] = useState(targetInflation.toFixed(2));
  const [guidanceNote, setGuidanceNote] = useState(policyTools?.forwardGuidanceNote ?? "");
  const [saving, setSaving] = useState(false);

  const currentGuidance = policyTools?.forwardGuidance ?? "neutral";

  const saveTarget = async (nextTarget: number | null) => {
    setSaving(true);
    try {
      const res = await fetch(`/api/country/${countryId}/central-bank/policy-tools`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set_inflation_target", targetInflation: nextTarget }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        scrutinyCost?: number;
      };
      if (!res.ok) {
        showToast(apiErrorText(json, "Could not update inflation target"), "error");
        return;
      }
      showToast(
        json.scrutinyCost && json.scrutinyCost > 0
          ? `Inflation target updated (+${json.scrutinyCost} scrutiny for raising above baseline)`
          : "Inflation target updated",
        "success"
      );
      setEditingTarget(false);
      onChanged();
    } finally {
      setSaving(false);
    }
  };

  const saveGuidance = async (stance: "hawkish" | "neutral" | "dovish") => {
    setSaving(true);
    try {
      const res = await fetch(`/api/country/${countryId}/central-bank/policy-tools`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_forward_guidance",
          stance,
          note: guidanceNote.trim() || undefined,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        showToast(apiErrorText(json, "Could not update forward guidance"), "error");
        return;
      }
      showToast(`Forward guidance set to ${stance}`, "success");
      onChanged();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      <div>
        <CentralBankRow
          label="Inflation target"
          note={
            eraTargetInflation != null && Math.abs(targetInflation - eraTargetInflation) >= 0.01
              ? `Era baseline ${formatPercent(eraTargetInflation, 2)}`
              : undefined
          }
          value={
            <span className="inline-flex items-center gap-2 font-mono">
              <span>{formatPercent(targetInflation, 2)}</span>
              {canEdit && !editingTarget && (
                <button
                  type="button"
                  onClick={() => {
                    setTargetInput(targetInflation.toFixed(2));
                    setEditingTarget(true);
                  }}
                  className="font-sans text-body-sm font-medium text-primary hover:underline"
                >
                  Edit
                </button>
              )}
            </span>
          }
        />

        {canEdit && editingTarget && (
          <div className="mt-2 flex flex-wrap items-center gap-2 border-b border-card-border/60 pb-2.5">
            <input
              type="number"
              min="0.5"
              max="8"
              step="0.25"
              value={targetInput}
              onChange={(e) => setTargetInput(e.target.value)}
              aria-label="Target inflation percent"
              className="w-24 rounded-md border border-card-border bg-background px-2 py-1 font-mono text-body-sm text-foreground"
            />
            <Button
              size="sm"
              type="button"
              disabled={saving}
              onClick={() => {
                const parsed = Number(targetInput);
                if (Number.isFinite(parsed)) void saveTarget(parsed);
              }}
            >
              Save
            </Button>
            {policyTools?.targetInflationOverride != null && (
              <Button
                size="sm"
                variant="ghost"
                type="button"
                disabled={saving}
                onClick={() => void saveTarget(null)}
              >
                Reset
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              type="button"
              disabled={saving}
              onClick={() => setEditingTarget(false)}
            >
              Cancel
            </Button>
          </div>
        )}

        {neutralPrimeRate != null && (
          <CentralBankRow
            label="Neutral rate"
            value={<span className="font-mono">{formatPercent(neutralPrimeRate, 2)}</span>}
          />
        )}

        <CentralBankRow
          label="Forward guidance"
          note={policyTools?.forwardGuidanceNote ?? undefined}
          value={
            <span className={`capitalize ${GUIDANCE_BADGE[currentGuidance]}`}>
              {currentGuidance}
            </span>
          }
        />
      </div>

      {canEdit && (
        <div className="space-y-2 pt-1">
          <div className="flex flex-wrap items-end justify-between gap-2 border-b border-card-border">
            <span className="pb-2 text-body-sm text-muted">Publish guidance</span>
            <div
              className="flex shrink-0 items-center gap-0.5"
              role="group"
              aria-label="Forward guidance stance"
            >
              {GUIDANCE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  disabled={saving}
                  aria-pressed={currentGuidance === opt.value}
                  onClick={() => void saveGuidance(opt.value)}
                  className={`border-b-2 px-2.5 py-2 text-body-sm font-medium transition-colors ${
                    currentGuidance === opt.value
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <input
            value={guidanceNote}
            onChange={(e) => setGuidanceNote(e.target.value)}
            placeholder="Optional statement (saved on stance click)"
            maxLength={240}
            className="w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
            disabled={saving}
          />
        </div>
      )}
    </div>
  );
}

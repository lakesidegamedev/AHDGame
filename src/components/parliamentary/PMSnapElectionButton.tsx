"use client";

import { useState } from "react";
import { useToast } from "@/contexts/ToastContext";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { ElectionSnapLegitimacy } from "@/lib/elections/rules/snapLegitimacy";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatPercentDelta } from "@/lib/ui/numbers";

interface SnapPreviewState {
  allowed: boolean;
  blockedReason: string | null;
  snapLegitimacy: ElectionSnapLegitimacy;
}

interface Props {
  countryId: CountryId;
  snapElectionsUsed: number;
  snapElectionsRemaining: number;
  cooldownTurnsRemaining: number;
  onTriggered: () => void;
}

function verdictToneClass(verdict: ElectionSnapLegitimacy["verdict"]): string {
  switch (verdict) {
    case "brazen_opportunism":
    case "opportunistic":
      return "border-warning/40 bg-warning/10 text-warning";
    case "deadlock_relief":
      return "border-success/40 bg-success/10 text-success";
    default:
      return "border-card-border bg-card-elevated text-muted";
  }
}

export function PMSnapElectionButton({
  countryId,
  snapElectionsUsed,
  snapElectionsRemaining,
  cooldownTurnsRemaining,
  onTriggered,
}: Props) {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [preview, setPreview] = useState<SnapPreviewState | null>(null);

  const disabled = snapElectionsRemaining === 0 || cooldownTurnsRemaining > 0;
  const total = snapElectionsUsed + snapElectionsRemaining;

  async function openConfirm() {
    setConfirming(true);
    setLoadingPreview(true);
    try {
      const res = await fetch(`/api/country/${countryId.toLowerCase()}/pm/snap-election`, {
        cache: "no-store",
      });
      if (res.ok) {
        const data = (await res.json()) as SnapPreviewState;
        setPreview(data);
      }
    } catch {
      // Keep confirmation usable even if preview fetch fails transiently.
    } finally {
      setLoadingPreview(false);
    }
  }

  async function trigger() {
    setBusy(true);
    setConfirming(false);
    try {
      const res = await fetch(`/api/country/${countryId.toLowerCase()}/pm/snap-election`, {
        method: "POST",
      });
      const data = await res.json();
      if (res.ok) {
        showToast(data.message ?? "Snap election triggered.", "success");
        onTriggered();
      } else {
        showToast(apiErrorText(data, "Failed to trigger snap election."), "error");
      }
    } catch {
      showToast("Network error.", "error");
    } finally {
      setBusy(false);
    }
  }

  if (confirming) {
    const blockedByGuardrail = preview ? !preview.allowed : false;
    return (
      <div className="space-y-3 rounded-lg border border-card-border bg-card p-3">
        <p className="text-body-sm text-warning">
          Dissolve the lower chamber and call a snap election? All active legislation will fail.
        </p>

        {loadingPreview ? (
          <p className="text-caption text-muted">
            Checking constitutional guardrails and public reaction…
          </p>
        ) : preview ? (
          <div className="space-y-2">
            {preview.blockedReason && (
              <div
                role="alert"
                className="rounded-md border border-error/40 bg-error/10 px-3 py-2 text-body-sm text-error"
              >
                {preview.blockedReason}
              </div>
            )}

            <div
              className={`rounded-md border px-3 py-2 text-body-sm ${verdictToneClass(preview.snapLegitimacy.verdict)}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                <span>Snap Legitimacy Score: {preview.snapLegitimacy.score} / 100</span>
                <span className="font-mono tabular-nums">
                  {preview.snapLegitimacy.modifierPct === 0
                    ? "Neutral (0.0%)"
                    : `${formatPercentDelta(preview.snapLegitimacy.modifierPct, 1)} campaign modifier`}
                </span>
              </div>
              <p className="mt-1 text-caption">{preview.snapLegitimacy.summary}</p>
              {preview.snapLegitimacy.factors.length > 0 && (
                <ul className="mt-1.5 space-y-0.5 text-caption">
                  {preview.snapLegitimacy.factors.map((factor) => (
                    <li key={factor.code} className="flex items-center justify-between gap-2">
                      <span>{factor.label}</span>
                      <span className="font-mono tabular-nums">
                        {factor.delta > 0 ? `+${factor.delta}` : factor.delta}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={trigger}
            disabled={busy || loadingPreview || blockedByGuardrail}
            className="rounded-lg bg-warning px-3 py-1.5 text-body-sm font-semibold text-black hover:bg-warning/90 disabled:opacity-50 transition-colors"
          >
            {busy ? "Triggering…" : "Confirm dissolution"}
          </button>
          <button
            onClick={() => setConfirming(false)}
            className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm text-muted hover:text-foreground transition-colors"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3">
      <button
        onClick={() => void openConfirm()}
        disabled={disabled}
        className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-1.5 text-body-sm font-semibold text-warning hover:bg-warning/20 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
      >
        Call snap election
      </button>
      <span className="text-body-sm text-muted">
        {snapElectionsUsed} / {total} used
        {cooldownTurnsRemaining > 0 && ` • cooldown: ${cooldownTurnsRemaining} turns`}
      </span>
    </div>
  );
}

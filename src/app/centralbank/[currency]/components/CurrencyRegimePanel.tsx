"use client";

import { InlineError } from "@/components/ui/InlineError";
import { apiErrorText } from "@/lib/errors/catalog";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { InfoTooltip } from "@/components/InfoTooltip";
import { InterventionPreview } from "./InterventionPreview";
import { CentralBankSection } from "./CentralBankSection";
import type { DefencePreviewContext } from "@/lib/currency/intervention/rules/preview";

type FxRegime = "float" | "band" | "peg";

interface TrinityView {
  monetaryIndependence: boolean;
  exchangeRateStability: boolean;
  capitalMobility: boolean;
  wasteful: boolean;
}

interface FxRegimeView {
  regime: FxRegime;
  capitalControls: boolean;
  pegTarget: number | null;
  trinity: TrinityView;
  summary: string;
  changeableFromTurn: number;
}

const REGIME_LABELS: Record<FxRegime, string> = {
  float: "Float",
  band: "Band",
  peg: "Peg",
};

const REGIME_SHORT: Record<FxRegime, string> = {
  float: "Market-set, zero defense spend",
  band: "Defend floor/ceiling corridor",
  peg: "Hard target; costs rate if open",
};

export function CurrencyRegimePanel({
  previewContext,
  currencyCode,
  maxSpendPerTurn,
  bankApiBasePath,
  isChair,
  currentTurn,
  onChanged,
}: {
  previewContext?: DefencePreviewContext | null;
  currencyCode?: string | null;
  maxSpendPerTurn?: number;
  bankApiBasePath: string;
  isChair: boolean;
  currentTurn: number;
  onChanged: () => void;
}) {
  const [data, setData] = useState<FxRegimeView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [regime, setRegime] = useState<FxRegime>("float");
  const [capitalControls, setCapitalControls] = useState(false);
  const [pegTarget, setPegTarget] = useState("");
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const countryScoped = bankApiBasePath.startsWith("/api/country/");

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${bankApiBasePath}/fx-regime`);
      if (!res.ok) {
        setLoadError("Could not load the currency regime.");
        return;
      }
      const json: FxRegimeView = await res.json();
      setData(json);
      setRegime(json.regime);
      setCapitalControls(json.capitalControls);
      setPegTarget(json.pegTarget != null ? String(json.pegTarget) : "");
    } catch {
      setLoadError("Could not load the currency regime.");
    }
  }, [bankApiBasePath]);

  useEffect(() => {
    if (countryScoped) void load();
  }, [countryScoped, load]);

  if (!countryScoped) return null;

  const cooldownRemaining = data ? Math.max(0, data.changeableFromTurn - currentTurn) : 0;
  const desiredPegTarget = parseFloat(pegTarget);
  const pegValid = regime !== "peg" || (Number.isFinite(desiredPegTarget) && desiredPegTarget > 0);
  const dirty =
    data !== null &&
    (regime !== data.regime ||
      capitalControls !== data.capitalControls ||
      (regime === "peg" && desiredPegTarget !== data.pegTarget));

  async function submit() {
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`${bankApiBasePath}/fx-regime`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          regime,
          capitalControls,
          ...(regime === "peg" ? { pegTarget: desiredPegTarget } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(apiErrorText(json, "Request failed."));
      } else {
        setSuccess(`Regime declared. ${json.summary ?? ""}`.trim());
        setConfirming(false);
        setEditing(false);
        await load();
        onChanged();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <CentralBankSection
      title="Currency regime"
      action={
        <div className="flex flex-wrap items-center gap-1.5">
          {data && (
            <>
              <span className="rounded-md border border-card-border bg-card-elevated px-2 py-0.5 text-body-sm font-semibold text-foreground">
                {REGIME_LABELS[data.regime]}
                {data.regime === "peg" && data.pegTarget != null
                  ? ` @ ${data.pegTarget.toFixed(4)}`
                  : ""}{" "}
                · {data.capitalControls ? "Closed capital" : "Open capital"}
              </span>
              {cooldownRemaining > 0 && (
                <span className="rounded-md border border-warning/40 bg-warning/10 px-2 py-0.5 font-mono text-body-sm text-warning">
                  {cooldownRemaining}t lock
                </span>
              )}
              {isChair && cooldownRemaining === 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setEditing((prev) => !prev);
                    setConfirming(false);
                  }}
                  className="text-body-sm font-medium text-primary hover:underline"
                >
                  {editing ? "Close" : "Change"}
                </button>
              )}
            </>
          )}
          <InfoTooltip
            trigger={
              <span className="inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-card-border text-body-sm text-muted">
                ?
              </span>
            }
            width={280}
          >
            <p className="text-body-sm text-muted">
              A regime declaration locks for 48 turns. Under the impossible trinity, defending a peg
              or band with an open capital account hands the policy rate to the FX commitment.
            </p>
          </InfoTooltip>
        </div>
      }
    >
      <InlineError error={loadError} className="mb-2 text-body-sm text-error" />

      {data && (
        <div className="flex flex-wrap gap-1.5">
          <TrinityPill label="Stable FX" held={data.trinity.exchangeRateStability} />
          <TrinityPill label="Free capital" held={data.trinity.capitalMobility} />
          <TrinityPill label="Independent rate" held={data.trinity.monetaryIndependence} />
        </div>
      )}

      {data?.trinity.wasteful && (
        <p className="mt-2 text-body-sm text-warning">
          This configuration gives up more than the trinity requires.
        </p>
      )}

      {isChair && data && editing && (
        <div className="mt-3 space-y-3 border-t border-card-border/60 pt-3">
          <div className="grid grid-cols-3 gap-2">
            {(Object.keys(REGIME_LABELS) as FxRegime[]).map((r) => (
              <label
                key={r}
                className={`flex cursor-pointer flex-col rounded-lg border px-2.5 py-2 text-body-sm transition-colors ${
                  regime === r
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-card-border hover:border-foreground/30"
                }`}
              >
                <span className="flex items-center gap-1.5 font-semibold">
                  <input
                    type="radio"
                    name="fx-regime"
                    checked={regime === r}
                    onChange={() => setRegime(r)}
                    disabled={submitting}
                    className="accent-primary"
                  />
                  {REGIME_LABELS[r]}
                </span>
                <span className="mt-0.5 text-body-sm text-muted">{REGIME_SHORT[r]}</span>
              </label>
            ))}
          </div>

          {regime === "peg" && (
            <label className="flex max-w-xs flex-col gap-1 text-body-sm text-muted">
              Peg target (rate per internal unit)
              <input
                type="number"
                step="0.0001"
                min={0}
                value={pegTarget}
                onChange={(e) => setPegTarget(e.target.value)}
                className="rounded-md border border-card-border bg-background px-2 py-1 font-mono text-body-sm text-foreground"
                disabled={submitting}
              />
            </label>
          )}

          {regime === "peg" && previewContext && (
            <InterventionPreview
              context={previewContext}
              policy={{ floor: desiredPegTarget, ceiling: desiredPegTarget, maxSpendPerTurn }}
              currency={currencyCode ?? ""}
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-body-sm text-foreground">
              <input
                type="checkbox"
                checked={capitalControls}
                onChange={(e) => setCapitalControls(e.target.checked)}
                disabled={submitting}
                className="accent-primary"
              />
              Capital controls
            </label>

            {confirming ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button size="sm" type="button" onClick={submit} disabled={submitting || !pegValid}>
                  {submitting ? "Declaring..." : `Confirm ${REGIME_LABELS[regime].toLowerCase()}`}
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => setConfirming(false)}
                  disabled={submitting}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <Button
                size="sm"
                type="button"
                onClick={() => {
                  setError(null);
                  setSuccess(null);
                  setConfirming(true);
                }}
                disabled={!dirty || !pegValid || cooldownRemaining > 0}
              >
                Declare regime
              </Button>
            )}
          </div>
        </div>
      )}

      <InlineError error={error} className="mt-2 text-body-sm text-error" />
      {success && <p className="mt-2 text-body-sm text-success">{success}</p>}
    </CentralBankSection>
  );
}

function TrinityPill({ label, held }: { label: string; held: boolean }) {
  return (
    <span
      className={`rounded-md border px-2 py-0.5 text-body-sm ${
        held
          ? "border-success/30 bg-success/10 text-success"
          : "border-card-border bg-background text-muted line-through"
      }`}
    >
      {label}
    </span>
  );
}

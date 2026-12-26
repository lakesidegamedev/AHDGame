"use client";

import { InlineError } from "@/components/ui/InlineError";
import { apiErrorText } from "@/lib/errors/catalog";
import { useState } from "react";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { Button } from "@/components/ui/Button";
import { InfoTooltip } from "@/components/InfoTooltip";
import type { ForexSpreadView } from "@/app/centralbank/[currency]/components/CentralBankInterventionTab";

interface Props {
  countryId: CountryId;
  currencyCode: CurrencyCode | null;
  forexSpread: ForexSpreadView;
  onChanged: () => void;
}

/**
 * Chair lever: scale the spread fee charged when this currency is sold (0.5x to 1.5x).
 * Tradeoff details sit in a tooltip so the control stays compact and actionable.
 */
export function ForexSpreadStrengthControl({
  countryId,
  currencyCode,
  forexSpread,
  onChanged,
}: Props) {
  const [value, setValue] = useState<number>(forexSpread.strength);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const onCooldown = forexSpread.turnsRemaining > 0;
  const locked = !forexSpread.canEdit || onCooldown;
  const dirty = Math.abs(value - forexSpread.strength) > 1e-9;
  const pct = Math.round(value * 100);
  const feeMultiplier = value.toFixed(2);

  async function save() {
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/country/${countryId}/central-bank/forex-spread`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ strength: value }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(apiErrorText(json, "Failed to set spread strength."));
        return;
      }
      setSuccess(`Spread strength set to ${Math.round(json.strength * 100)}%.`);
      onChanged();
    } catch {
      setError("Network error.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="min-w-0">
      <div className="mb-2.5 flex min-h-8 flex-wrap items-center justify-between gap-2 border-b border-card-border pb-1.5">
        <div className="flex items-center gap-2">
          <span className="h-3 w-[3px] shrink-0 rounded-full bg-primary/80" aria-hidden />
          <h2 className="text-body font-semibold text-foreground">
            Spread fee strength {currencyCode ? `· ${currencyCode}` : ""}
          </h2>
          <InfoTooltip
            trigger={
              <span className="inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-card-border text-body-sm text-muted">
                ?
              </span>
            }
            width={300}
          >
            <div className="space-y-2 text-body-sm text-muted">
              <p>
                Scales the spread fee charged when {currencyCode ?? "this currency"} is sold (
                {forexSpread.min * 100}% to {forexSpread.max * 100}% of normal, cooldown{" "}
                {forexSpread.cooldownTurns} turns).
              </p>
              <p>
                <strong className="text-foreground">Lower ({forexSpread.min * 100}%):</strong>{" "}
                cheaper to trade, boosts volume and reserve-currency appeal, earns less fee revenue.
              </p>
              <p>
                <strong className="text-foreground">Higher ({forexSpread.max * 100}%):</strong>{" "}
                earns more FX fees and reserves, slows speculative flows, reduces liquidity.
              </p>
            </div>
          </InfoTooltip>
        </div>
        <span className="font-mono text-body font-semibold tabular-nums text-foreground">
          {pct}%
        </span>
      </div>

      <div>
        <input
          type="range"
          min={forexSpread.min}
          max={forexSpread.max}
          step={0.05}
          value={value}
          disabled={locked || submitting}
          onChange={(e) => setValue(Number(e.target.value))}
          className="w-full accent-primary disabled:opacity-50"
        />
        <div className="mt-1 flex justify-between font-mono text-body-sm text-muted">
          <span>{forexSpread.min * 100}% · higher volume</span>
          <span>100%</span>
          <span>{forexSpread.max * 100}% · higher reserves</span>
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <span className="text-body-sm text-muted">
          {onCooldown
            ? `Cooldown: ${forexSpread.turnsRemaining}t remaining`
            : !forexSpread.canEdit
              ? "Chair-only control"
              : `Effective fee: ${feeMultiplier}x base spread`}
        </span>
        <Button size="sm" onClick={save} disabled={locked || submitting || !dirty}>
          {submitting ? "Saving..." : "Set strength"}
        </Button>
      </div>
      {success && <p className="mt-2 text-body-sm text-success">{success}</p>}
      <InlineError error={error} className="mt-2 text-body-sm text-error" />
    </section>
  );
}

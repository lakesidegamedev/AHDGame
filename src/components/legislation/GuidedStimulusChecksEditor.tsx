"use client";

import { useState } from "react";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import { formatLocalAmount } from "@/lib/utils/formattersCore";
import {
  STIMULUS_CHECKS_APPROVAL_MAX_POINTS,
  STIMULUS_CHECKS_APPROVAL_PER_GDP_PCT,
  STIMULUS_CHECKS_APPROVAL_TAPER_TURNS,
  STIMULUS_CHECKS_COOLDOWN_TURNS,
  STIMULUS_CHECKS_DEFAULT_DURATION_TURNS,
  STIMULUS_CHECKS_GDP_PCT_PRESETS,
  STIMULUS_CHECKS_GDP_PCT_STEP,
  STIMULUS_CHECKS_MAX_DURATION_TURNS,
  STIMULUS_CHECKS_MAX_GDP_PCT,
  STIMULUS_CHECKS_MIN_DURATION_TURNS,
  STIMULUS_CHECKS_MIN_GDP_PCT,
} from "@/lib/stimulusChecks/rules";
import type { StimulusChecksProvision } from "@/lib/db/types/legislation";
import { pillClass } from "@/components/ui/selectedState";

function formatPercent(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded}`;
}

export function stimulusChecksLabel({
  gdpPercent,
  durationTurns,
}: StimulusChecksProvision): string {
  const turnLabel = durationTurns === 1 ? "turn" : "turns";
  return `Stimulus checks: ${formatPercent(gdpPercent)}% of GDP over ${durationTurns} ${turnLabel}`;
}

export function GuidedStimulusChecksEditor({
  initial,
  gdpLocal,
  currencyCode,
  onAdd,
}: {
  initial?: StimulusChecksProvision;
  gdpLocal?: number;
  currencyCode?: CurrencyCode;
  onAdd: (provision: StimulusChecksProvision) => void;
}) {
  const [gdpPercent, setGdpPercent] = useState<number>(initial?.gdpPercent ?? 1.0);
  const [durationTurns, setDurationTurns] = useState<number>(
    initial?.durationTurns ?? STIMULUS_CHECKS_DEFAULT_DURATION_TURNS
  );
  const perTurnPct = gdpPercent / Math.max(1, durationTurns);
  const approvalBoost = Math.min(
    STIMULUS_CHECKS_APPROVAL_MAX_POINTS,
    Math.round(gdpPercent * STIMULUS_CHECKS_APPROVAL_PER_GDP_PCT * 10) / 10
  );
  const estimatedTotalLocal =
    typeof gdpLocal === "number" && Number.isFinite(gdpLocal) && gdpLocal > 0
      ? Math.round(gdpLocal * (gdpPercent / 100))
      : null;
  const estimatedPerTurnLocal =
    estimatedTotalLocal !== null
      ? Math.round(estimatedTotalLocal / Math.max(1, durationTurns))
      : null;

  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-xl border border-card-border bg-background/40 p-4">
        <div className="flex items-center justify-between text-body-sm text-muted">
          <label htmlFor="guided-stimulus-gdp">Package size (% of annual GDP)</label>
          <span className="font-mono text-foreground">{formatPercent(gdpPercent)}% of GDP</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {STIMULUS_CHECKS_GDP_PCT_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setGdpPercent(preset)}
              aria-pressed={Math.abs(gdpPercent - preset) < 1e-6}
              className={`px-3 py-1 text-body-sm ${pillClass(Math.abs(gdpPercent - preset) < 1e-6)}`}
            >
              {formatPercent(preset)}% of GDP
            </button>
          ))}
        </div>
        <input
          id="guided-stimulus-gdp"
          type="range"
          min={STIMULUS_CHECKS_MIN_GDP_PCT}
          max={STIMULUS_CHECKS_MAX_GDP_PCT}
          step={STIMULUS_CHECKS_GDP_PCT_STEP}
          value={gdpPercent}
          onChange={(event) => setGdpPercent(Number(event.target.value))}
          className="w-full"
        />
      </div>

      <div className="space-y-2 rounded-xl border border-card-border bg-background/40 p-4">
        <div className="flex items-center justify-between text-body-sm text-muted">
          <label htmlFor="guided-stimulus-duration">Payout duration (turns)</label>
          <span className="font-mono text-foreground">
            {durationTurns} {durationTurns === 1 ? "turn" : "turns"} ({formatPercent(perTurnPct)}%
            of GDP per turn)
          </span>
        </div>
        <input
          id="guided-stimulus-duration"
          type="range"
          min={STIMULUS_CHECKS_MIN_DURATION_TURNS}
          max={STIMULUS_CHECKS_MAX_DURATION_TURNS}
          step={1}
          value={durationTurns}
          onChange={(event) => setDurationTurns(Number(event.target.value))}
          className="w-full"
        />
      </div>

      {estimatedTotalLocal !== null && estimatedPerTurnLocal !== null && currencyCode ? (
        <div
          data-testid="stimulus-cost-preview"
          className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-xl border border-card-border bg-background/40 px-4 py-3 text-body-sm"
        >
          <span className="font-medium text-muted">Estimated one-time cost</span>
          <span className="font-semibold tabular-nums text-error">
            {formatLocalAmount(estimatedTotalLocal, currencyCode)}
          </span>
          <span className="tabular-nums text-muted">
            ({formatLocalAmount(estimatedPerTurnLocal, currencyCode)}/turn over {durationTurns}{" "}
            {durationTurns === 1 ? "turn" : "turns"})
          </span>
        </div>
      ) : null}

      <p className="text-body-sm text-muted">
        Pays temporary direct cash transfers to households to lift consumer demand and gives up to +
        {formatPercent(approvalBoost)} short-term government approval while payments run (tapering
        over {STIMULUS_CHECKS_APPROVAL_TAPER_TURNS} turns after completion). Each turn draws from
        Treasury cash first and issues sovereign bonds automatically for any remaining shortfall.
        Only one stimulus checks program may run per country at a time, followed by a{" "}
        {STIMULUS_CHECKS_COOLDOWN_TURNS}-turn cooldown.
      </p>

      <button
        type="button"
        className="rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground"
        onClick={() =>
          onAdd({
            type: "stimulus_checks",
            gdpPercent,
            durationTurns,
          })
        }
      >
        Include stimulus checks
      </button>
    </div>
  );
}

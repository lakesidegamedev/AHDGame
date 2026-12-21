"use client";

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

export interface StimulusChecksDraft {
  include: boolean;
  gdpPercent: number;
  durationTurns: number;
}

export const DEFAULT_STIMULUS_CHECKS_DRAFT: StimulusChecksDraft = {
  include: false,
  gdpPercent: 1.0,
  durationTurns: STIMULUS_CHECKS_DEFAULT_DURATION_TURNS,
};

function formatPercent(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded}`;
}

/**
 * Opt-in editor for the `stimulus_checks` bill provision on economy bills.
 * Lets legislators pick a total package size (0.25% to 2% of annual GDP) and a
 * payout window (1 to 12 turns).
 */
export function StimulusChecksEditor({
  value,
  onChange,
  gdpLocal,
  currencyCode,
}: {
  value: StimulusChecksDraft;
  onChange: (next: StimulusChecksDraft) => void;
  gdpLocal?: number;
  currencyCode?: CurrencyCode;
}) {
  const perTurnPct = value.gdpPercent / Math.max(1, value.durationTurns);
  const approvalBoost = Math.min(
    STIMULUS_CHECKS_APPROVAL_MAX_POINTS,
    Math.round(value.gdpPercent * STIMULUS_CHECKS_APPROVAL_PER_GDP_PCT * 10) / 10
  );
  const estimatedTotalLocal =
    typeof gdpLocal === "number" && Number.isFinite(gdpLocal) && gdpLocal > 0
      ? Math.round(gdpLocal * (value.gdpPercent / 100))
      : null;
  const estimatedPerTurnLocal =
    estimatedTotalLocal !== null
      ? Math.round(estimatedTotalLocal / Math.max(1, value.durationTurns))
      : null;

  return (
    <div className="mt-3 space-y-3 rounded-lg border border-dashed border-primary/35 bg-primary/5 p-3">
      <p className="text-body-sm font-medium text-muted">
        Stimulus checks (optional, up to {STIMULUS_CHECKS_MAX_GDP_PCT}% of GDP)
      </p>
      <label className="flex cursor-pointer items-center gap-2 text-body-sm text-muted">
        <input
          type="checkbox"
          checked={value.include}
          onChange={(e) => onChange({ ...value, include: e.target.checked })}
          className="rounded"
        />
        Authorize temporary household stimulus checks
      </label>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-body-sm text-muted">
          <span>Package size (% of annual GDP)</span>
          <span className="font-mono">{formatPercent(value.gdpPercent)}% of GDP</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {STIMULUS_CHECKS_GDP_PCT_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={!value.include}
              onClick={() => onChange({ ...value, gdpPercent: preset })}
              className={`rounded-md border px-2 py-1 text-body-sm disabled:opacity-40 ${
                Math.abs(value.gdpPercent - preset) < 1e-6
                  ? "border-primary bg-primary/15 text-foreground"
                  : "border-card-border bg-card text-muted hover:text-foreground"
              }`}
            >
              {formatPercent(preset)}%
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <input
            aria-label="Stimulus package size (% of GDP)"
            type="range"
            min={STIMULUS_CHECKS_MIN_GDP_PCT}
            max={STIMULUS_CHECKS_MAX_GDP_PCT}
            step={STIMULUS_CHECKS_GDP_PCT_STEP}
            value={value.gdpPercent}
            disabled={!value.include}
            onInput={(e) =>
              onChange({
                ...value,
                gdpPercent: Number((e.target as HTMLInputElement).value),
              })
            }
            className="flex-1 accent-primary disabled:opacity-40"
          />
          <span className="min-w-[56px] rounded-md border border-card-border bg-card-elevated px-2 py-1 text-right font-mono text-body-sm">
            {formatPercent(value.gdpPercent)}%
          </span>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-body-sm text-muted">
          <span>Payout schedule (turns)</span>
          <span className="font-mono">
            {value.durationTurns} {value.durationTurns === 1 ? "turn" : "turns"}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <input
            aria-label="Stimulus payout duration (turns)"
            type="range"
            min={STIMULUS_CHECKS_MIN_DURATION_TURNS}
            max={STIMULUS_CHECKS_MAX_DURATION_TURNS}
            step={1}
            value={value.durationTurns}
            disabled={!value.include}
            onInput={(e) =>
              onChange({
                ...value,
                durationTurns: Number((e.target as HTMLInputElement).value),
              })
            }
            className="flex-1 accent-primary disabled:opacity-40"
          />
          <span className="min-w-[56px] rounded-md border border-card-border bg-card-elevated px-2 py-1 text-right font-mono text-body-sm">
            {value.durationTurns}
          </span>
        </div>
      </div>

      {value.include &&
        estimatedTotalLocal !== null &&
        estimatedPerTurnLocal !== null &&
        currencyCode && (
          <p className="text-body-sm font-medium tabular-nums text-foreground">
            Estimated one-time total: {formatLocalAmount(estimatedTotalLocal, currencyCode)} (
            {formatLocalAmount(estimatedPerTurnLocal, currencyCode)}/turn over {value.durationTurns}{" "}
            {value.durationTurns === 1 ? "turn" : "turns"})
          </p>
        )}

      <p className="text-body-sm italic text-muted/60">
        {value.include
          ? `Distributes ${formatPercent(value.gdpPercent)}% of annual GDP to households over ${value.durationTurns} ${value.durationTurns === 1 ? "turn" : "turns"} (${formatPercent(perTurnPct)}% of GDP per turn) and gives up to +${formatPercent(approvalBoost)} short-term government approval while payments run (tapering over ${STIMULUS_CHECKS_APPROVAL_TAPER_TURNS} turns after completion). Paid from Treasury cash first each turn, issuing sovereign bonds automatically for any shortfall. One active program per country with a ${STIMULUS_CHECKS_COOLDOWN_TURNS}-turn cooldown after completion.`
          : "No stimulus checks provision will be included in this bill."}
      </p>
    </div>
  );
}

"use client";
import {
  previewDefence,
  type DefencePreviewContext,
} from "@/lib/currency/intervention/rules/preview";
import type { DefencePolicy } from "@/lib/currency/intervention/rules/defence";

export function InterventionPreview({
  context,
  policy,
  currency,
}: {
  context: DefencePreviewContext;
  policy: DefencePolicy;
  currency: string;
}) {
  const quote = previewDefence(context, policy);
  if (!quote)
    return (
      <p className="text-body-sm text-warning">
        Enter valid bounds and a non-negative spending limit to see an estimate.
      </p>
    );
  const money = (n: number) =>
    `${currency} ${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  return (
    <section
      aria-label="Intervention estimate"
      aria-live="polite"
      className="border-t border-card-border/60 pt-3 text-body-sm"
    >
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-medium text-foreground">Next-turn estimate</h3>
        <span className="text-muted">Conditional on current flow and reserves</span>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
        <div>
          <dt className="text-muted">Reserve draw</dt>
          <dd className="font-mono font-semibold tabular-nums text-foreground">
            {money(quote.spendHome)}
          </dd>
        </div>
        <div>
          <dt className="text-muted">Rate with defence</dt>
          <dd className="font-mono font-semibold tabular-nums text-foreground">
            {quote.projectedRate.toFixed(4)}
          </dd>
        </div>
        <div>
          <dt className="text-muted">Without defence</dt>
          <dd className="font-mono tabular-nums text-muted">{quote.unassistedRate.toFixed(4)}</dd>
        </div>
        <div>
          <dt className="text-muted">Action</dt>
          <dd className="text-foreground">
            {quote.direction === "buy"
              ? "Buy home currency"
              : quote.direction === "sell"
                ? "Sell home currency"
                : "No intervention"}
          </dd>
        </div>
      </dl>
      {(quote.budgetLimited || !quote.inBand) && (
        <p className="mt-2 text-warning">
          The spending limit, rate cap or available reserves restrict this defence. It may not reach
          your band this turn.
        </p>
      )}
      {quote.exhausted && (
        <p className="mt-2 text-error">
          No usable reserves for this direction. Domestic cash cannot fund purchases of the home
          currency.
        </p>
      )}
      {quote.fundamentalWarning && (
        <p className="mt-2 text-warning">
          This target looks difficult to sustain against current fundamentals, even with repeated
          intervention. Consider a band nearer the current rate or fundamentals.
        </p>
      )}
      {quote.reserveRunway !== null && (
        <p className="mt-2 text-muted">
          Usable reserves cover about {quote.reserveRunway.toFixed(1)} turns at this spending pace.
        </p>
      )}
    </section>
  );
}

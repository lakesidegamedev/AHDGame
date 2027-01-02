import type { CurrencyCode } from "@/lib/constants/currencies";
import type { LiveFiscalImpactPreview } from "@/lib/legislature/rules/fiscalImpactPreview";
import { formatPercent, formatPercentDelta, formatPercentagePoints } from "@/lib/ui/numbers";
import { formatLocalAmount } from "@/lib/utils/formattersCore";

interface LiveFiscalImpactPreviewPanelProps {
  preview: LiveFiscalImpactPreview;
  currencyCode: CurrencyCode;
  title?: string;
}

function signedMoney(amount: number, currencyCode: CurrencyCode): string {
  const prefix = amount >= 0 ? "+" : "-";
  return `${prefix}${formatLocalAmount(Math.abs(amount), currencyCode)}`;
}

function balanceMoney(amount: number, currencyCode: CurrencyCode): string {
  const prefix = amount < 0 ? "-" : "+";
  return `${prefix}${formatLocalAmount(Math.abs(amount), currencyCode)}`;
}

function taxBurdenHint(delta: number): string {
  if (delta < -1e-6) return "Lower tax burden";
  if (delta > 1e-6) return "Higher tax burden";
  return "No change";
}

export function LiveFiscalImpactPreviewPanel({
  preview,
  currencyCode,
  title = "Live fiscal impact preview",
}: LiveFiscalImpactPreviewPanelProps) {
  if (!preview.hasChanges) return null;

  const hasRevenue = Math.abs(preview.annualRevenueDelta) >= 1e-6;
  const hasSpending = Math.abs(preview.annualSpendingDelta) >= 1e-6;
  const hasEarmarks = preview.earmarkTotalLocal > 0;
  const hasBurdenSplit =
    Math.abs(preview.householdTaxBurdenDelta) >= 1e-6 ||
    Math.abs(preview.corporateTaxBurdenDelta) >= 1e-6;

  return (
    <section
      aria-label={title}
      className="space-y-3 rounded-xl border border-card-border bg-card-muted/40 p-3.5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-card-border pb-2">
        <h3 className="text-body-lg font-semibold uppercase tracking-wide text-foreground">
          {title}
        </h3>
        <span
          className={`font-mono text-body-sm font-semibold tabular-nums ${
            preview.netSurplusDelta >= 0 ? "text-success" : "text-error"
          }`}
        >
          Net balance {signedMoney(preview.netSurplusDelta, currencyCode)}/yr
          {preview.netDeltaPctOfGdp !== null && Math.abs(preview.netDeltaPctOfGdp) >= 0.05
            ? ` (${formatPercentDelta(preview.netDeltaPctOfGdp, 2)} GDP)`
            : ""}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        {hasRevenue && (
          <div className="rounded-lg border border-card-border bg-card p-2.5">
            <div className="text-body-sm text-muted">Est. annual revenue</div>
            <div
              className={`mt-0.5 font-mono text-body font-bold tabular-nums ${
                preview.annualRevenueDelta >= 0 ? "text-success" : "text-error"
              }`}
            >
              {signedMoney(preview.annualRevenueDelta, currencyCode)}/yr
            </div>
            {preview.revenueDeltaPctOfGdp !== null && (
              <div className="text-body-sm tabular-nums text-muted">
                {formatPercentDelta(preview.revenueDeltaPctOfGdp, 2)} of GDP
              </div>
            )}
          </div>
        )}

        {hasSpending && (
          <div className="rounded-lg border border-card-border bg-card p-2.5">
            <div className="text-body-sm text-muted">Est. annual spending</div>
            <div
              className={`mt-0.5 font-mono text-body font-bold tabular-nums ${
                preview.annualSpendingDelta <= 0 ? "text-success" : "text-error"
              }`}
            >
              {signedMoney(preview.annualSpendingDelta, currencyCode)}/yr
            </div>
            {preview.spendingDeltaPctOfGdp !== null && (
              <div className="text-body-sm tabular-nums text-muted">
                {formatPercentDelta(preview.spendingDeltaPctOfGdp, 2)} of GDP
              </div>
            )}
            {hasEarmarks && (
              <div className="mt-1 text-body-sm tabular-nums text-warning">
                Includes regional earmarks: +
                {formatLocalAmount(preview.earmarkTotalLocal, currencyCode)}
              </div>
            )}
          </div>
        )}

        {preview.currentSurplus !== null && preview.projectedSurplus !== null && (
          <div className="rounded-lg border border-card-border bg-card p-2.5">
            <div className="text-body-sm text-muted">Projected surplus / deficit</div>
            <div className="mt-0.5 font-mono text-body-sm font-bold tabular-nums text-foreground">
              {balanceMoney(preview.currentSurplus, currencyCode)} →{" "}
              <span className={preview.projectedSurplus >= 0 ? "text-success" : "text-error"}>
                {balanceMoney(preview.projectedSurplus, currencyCode)}
              </span>
            </div>
            {preview.currentDeficitToGdpPct !== null &&
              preview.projectedDeficitToGdpPct !== null && (
                <div className="text-body-sm tabular-nums text-muted">
                  {formatPercent(preview.currentDeficitToGdpPct, 1)} →{" "}
                  {formatPercent(preview.projectedDeficitToGdpPct, 1)} GDP
                </div>
              )}
          </div>
        )}
      </div>

      {preview.effectiveRateChanges.length > 0 && (
        <div className="space-y-1">
          <div className="text-body-sm font-medium text-muted">Effective rate changes</div>
          <div className="space-y-1">
            {preview.effectiveRateChanges.map((change) => (
              <div
                key={change.id}
                className="flex flex-wrap items-baseline justify-between gap-2 text-body-sm"
              >
                <span className="text-foreground">{change.label}</span>
                <span className="font-mono tabular-nums text-muted">
                  {formatPercent(change.currentRate, 1)} → {formatPercent(change.proposedRate, 1)} (
                  {formatPercentagePoints(change.deltaPoints, 1)}) ·{" "}
                  <span className={change.annualRevenueDelta >= 0 ? "text-success" : "text-error"}>
                    {signedMoney(change.annualRevenueDelta, currencyCode)}/yr
                  </span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {hasBurdenSplit && (
        <div className="grid grid-cols-1 gap-2 border-t border-card-border pt-2 text-body-sm sm:grid-cols-2">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <span className="text-muted">Estimated annual change in household taxes</span>
              <span className="block text-body-sm text-muted/80">
                {taxBurdenHint(preview.householdTaxBurdenDelta)}
              </span>
            </div>
            <span
              className={`shrink-0 font-mono font-semibold tabular-nums ${
                preview.householdTaxBurdenDelta <= 0 ? "text-success" : "text-warning"
              }`}
            >
              {signedMoney(preview.householdTaxBurdenDelta, currencyCode)}/yr
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <span className="text-muted">Estimated annual change in corporate taxes</span>
              <span className="block text-body-sm text-muted/80">
                {taxBurdenHint(preview.corporateTaxBurdenDelta)}
              </span>
            </div>
            <span
              className={`shrink-0 font-mono font-semibold tabular-nums ${
                preview.corporateTaxBurdenDelta <= 0 ? "text-success" : "text-warning"
              }`}
            >
              {signedMoney(preview.corporateTaxBurdenDelta, currencyCode)}/yr
            </span>
          </div>
        </div>
      )}

      {preview.debtCeilingStatus === "breach" && (
        <p role="alert" className="text-body-sm font-medium text-error">
          Warning: this projected deficit would push national debt above the debt ceiling.
        </p>
      )}
      {preview.debtCeilingStatus === "approaching" && (
        <p className="text-body-sm text-warning">
          Note: projected year-end debt would reach 90% or more of the debt ceiling.
        </p>
      )}
    </section>
  );
}

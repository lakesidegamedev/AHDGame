import { TAX_RATE_PHASE_IN_MAX_STEP_PP } from "@/lib/budget/taxRatePhaseIn";
import { deriveFiscalLegibility } from "@/lib/budget/fiscalLegibility";
import { formatFundsCompact1dp } from "@/lib/utils/formatters";

interface FiscalMechanicsNoteProps {
  sym: string;
  debtPrincipal: number;
  rawGdp: number;
  smoothedGdp?: number | null;
  revenue: number;
  spending: number;
  debtInterest: number;
}

function balanceLabel(value: number): string {
  return value >= 0 ? "surplus" : "deficit";
}

/**
 * Short explanation of the fiscal mechanics behind the headline budget cards.
 * It is deliberately informational: tax and spending policy flow through the
 * ordinary legislation system, including measures bundled in an annual Budget.
 */
export function FiscalMechanicsNote({
  sym,
  debtPrincipal,
  rawGdp,
  smoothedGdp,
  revenue,
  spending,
  debtInterest,
}: FiscalMechanicsNoteProps) {
  const figures = deriveFiscalLegibility({
    debtPrincipal,
    rawGdp,
    smoothedGdp,
    revenue,
    spending,
    debtInterest,
  });
  const money = (value: number) => formatFundsCompact1dp(Math.abs(value), sym);
  const signedMoney = (value: number) => `${value < 0 ? "-" : "+"}${money(value)}`;

  return (
    <section
      aria-label="How fiscal figures work"
      className="rounded-xl border border-card-border bg-card p-4"
    >
      <div className="text-body font-semibold text-foreground">How these fiscal figures work</div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div>
          <div className="text-body-sm font-medium text-muted">Raw debt-to-GDP</div>
          <div className="mt-0.5 font-mono text-body-sm font-semibold tabular-nums text-foreground">
            {(figures.rawDebtToGdp * 100).toFixed(1)}%
          </div>
          <p className="mt-1 text-body-sm leading-snug text-muted">Debt divided by fiscal GDP.</p>
        </div>
        <div>
          <div className="text-body-sm font-medium text-muted">Smoothed debt-to-GDP</div>
          <div className="mt-0.5 font-mono text-body-sm font-semibold tabular-nums text-foreground">
            {(figures.solvencyDebtToGdp * 100).toFixed(1)}%
          </div>
          <p className="mt-1 text-body-sm leading-snug text-muted">
            The credit rating uses smoothed GDP to avoid short-term GDP swings moving solvency.
          </p>
        </div>
        <div>
          <div className="text-body-sm font-medium text-muted">Primary balance</div>
          <div className="mt-0.5 font-mono text-body-sm font-semibold tabular-nums text-foreground">
            {money(figures.primaryBalance)} {balanceLabel(figures.primaryBalance)}
          </div>
          <p className="mt-1 text-body-sm leading-snug text-muted">
            Revenue less programme spending, before debt interest.
          </p>
        </div>
        <div>
          <div className="text-body-sm font-medium text-muted">Debt interest</div>
          <div className="mt-0.5 font-mono text-body-sm font-semibold tabular-nums text-foreground">
            {money(debtInterest)}
          </div>
          <p className="mt-1 text-body-sm leading-snug text-muted">
            This must be paid before the primary balance becomes the overall balance.
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-card-border bg-card-muted px-3 py-2 text-body-sm">
        <span className="font-medium text-foreground">
          Primary balance - Debt interest = Overall balance
        </span>
        <span className="font-mono tabular-nums text-foreground">
          {signedMoney(figures.primaryBalance)} - {money(debtInterest)} ={" "}
          <span
            className={
              figures.overallBalance >= 0
                ? "font-semibold text-success"
                : "font-semibold text-error"
            }
          >
            {signedMoney(figures.overallBalance)} ({balanceLabel(figures.overallBalance)})
          </span>
        </span>
      </div>
      <p className="mt-3 border-t border-card-border pt-3 text-body-sm leading-relaxed text-muted">
        Tax and spending settings change through enacted laws. Tax-rate changes move by at most{" "}
        {TAX_RATE_PHASE_IN_MAX_STEP_PP} percentage point
        {TAX_RATE_PHASE_IN_MAX_STEP_PP === 1 ? "" : "s"} per turn, so larger changes phase in rather
        than arriving at once.
      </p>
    </section>
  );
}

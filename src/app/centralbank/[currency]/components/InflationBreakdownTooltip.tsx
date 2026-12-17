import { formatPercent, formatPercentagePoints } from "@/lib/ui/numbers";
import type { InflationBreakdown } from "./centralBankTypes";

export interface InflationDriverRow {
  label: string;
  value: number;
  note?: string;
}

/**
 * Shared driver list for both the header tooltip and Overview panel.
 * Keeps all 12 core macro channels visible (including 0.00 pp rows) so players
 * can always see every tracked inflation lever.
 */
export function buildInflationBreakdownRows(
  breakdown: InflationBreakdown,
  effectiveRate: number,
  regimeV2Enabled = false
): InflationDriverRow[] {
  const showV2Channels =
    regimeV2Enabled ||
    Math.abs(breakdown.shortage ?? 0) >= 0.005 ||
    Math.abs(breakdown.expectations ?? 0) >= 0.005;
  const rows: InflationDriverRow[] = [
    { label: "Base target", value: breakdown.base },
    {
      label: "Monetary policy",
      value: breakdown.monetary,
      note: `eff. ${formatPercent(effectiveRate, 2)}`,
    },
    { label: "Fiscal stance", value: breakdown.fiscal, note: "deficit/GDP" },
    { label: "Unemployment", value: breakdown.unemployment, note: "vs 5% NAIRU" },
    { label: "GDP growth", value: breakdown.gdp, note: "vs trend" },
    { label: "Wages", value: breakdown.wage, note: "vs 2.5%" },
    { label: "Commodities", value: breakdown.commodity, note: "price trend" },
    ...(showV2Channels
      ? [{ label: "Shortages", value: breakdown.shortage ?? 0, note: "physical D/S" }]
      : []),
    { label: "Tariffs", value: breakdown.tariff, note: "vs 3% base" },
    { label: "Forex (FX)", value: breakdown.forex, note: "currency move" },
    { label: "Savings flow", value: breakdown.savings, note: "net outflow" },
    ...(Math.abs(breakdown.housing ?? 0) >= 0.005
      ? [{ label: "Housing (COL)", value: breakdown.housing ?? 0, note: "vs baseline" }]
      : []),
    { label: "Money supply", value: breakdown.moneySupply ?? 0, note: "policy growth vs GDP" },
    ...(showV2Channels
      ? [{ label: "Expectations", value: breakdown.expectations ?? 0, note: "anchor / spiral" }]
      : []),
    { label: "Inertia", value: breakdown.inertia, note: "smoothing and limits" },
  ];
  if (Math.abs(breakdown.policy) >= 0.005) {
    rows.splice(rows.length - 1, 0, {
      label: "Policy toolkit",
      value: breakdown.policy,
      note: "reserves / guidance",
    });
  }
  if (breakdown.reconciliation) {
    rows.push({
      label: "Current CPI adjustment",
      value: breakdown.reconciliation,
      note: "display vs estimate",
    });
  }
  return rows;
}

function formatDriverPp(value: number): string {
  if (Math.abs(value) < 0.005) return "0.00 pp";
  return formatPercentagePoints(value, 2);
}

export function InflationBreakdownTooltip({
  breakdown,
  total,
  effectiveRate,
  regimeV2Enabled = false,
}: {
  breakdown: InflationBreakdown;
  total: number;
  effectiveRate: number;
  regimeV2Enabled?: boolean;
}) {
  const rows = buildInflationBreakdownRows(breakdown, effectiveRate, regimeV2Enabled);

  return (
    <div className="space-y-1">
      <p className="mb-2 text-body-sm font-semibold text-foreground">
        Inflation drivers ({rows.length})
      </p>
      {rows.map((row) => {
        return (
          <div key={row.label} className="flex items-baseline justify-between gap-2">
            <span className="text-body-sm text-foreground">
              {row.label}
              {row.note && <span className="text-muted"> ({row.note})</span>}
            </span>
            <span
              className={`shrink-0 font-mono text-body-sm tabular-nums ${
                row.value > 0.005
                  ? "font-semibold text-error"
                  : row.value < -0.005
                    ? "font-semibold text-success"
                    : "text-muted"
              }`}
            >
              {formatDriverPp(row.value)}
            </span>
          </div>
        );
      })}
      <div className="mt-1.5 flex items-baseline justify-between border-t border-card-border pt-1.5">
        <span className="text-body-sm font-semibold text-foreground">Total CPI</span>
        <span className="font-mono text-body-sm font-bold tabular-nums text-foreground">
          {formatPercent(total, 2)}
        </span>
      </div>
    </div>
  );
}

/** Dense 2-column driver breakdown panel showing all 12 tracked channels. */
export function InflationBreakdownPanel({
  breakdown,
  total,
  effectiveRate,
  regimeV2Enabled = false,
}: {
  breakdown: InflationBreakdown;
  total: number;
  effectiveRate: number;
  regimeV2Enabled?: boolean;
}) {
  const rows = buildInflationBreakdownRows(breakdown, effectiveRate, regimeV2Enabled);
  const maxAbs = Math.max(1, ...rows.map((r) => Math.abs(r.value)));

  return (
    <div>
      <p className="mb-3 text-body-sm text-muted">
        Each driver shows pressure on the annual rate in percentage points (pp). Smoothing and
        limits reduce how much changes each turn. The final adjustment shows any difference between
        this estimate and the displayed rate.
      </p>
      <div className="grid grid-cols-1 gap-x-8 md:grid-cols-2">
        {rows.map((row) => {
          const active = Math.abs(row.value) >= 0.005;
          const pct = active ? Math.min(100, (Math.abs(row.value) / maxAbs) * 100) : 0;
          const positive = row.value >= 0;
          return (
            <div
              key={row.label}
              className="grid grid-cols-[minmax(0,1fr)_4.5rem_4.5rem] items-center gap-2.5 border-b border-card-border/50 py-1.5 text-body-sm"
            >
              <div className="min-w-0 break-words">
                <span className="font-medium text-foreground">{row.label}</span>
                {row.note && <span className="ml-1 text-body-sm text-muted">({row.note})</span>}
              </div>
              <div className="relative flex h-1.5 items-stretch overflow-hidden rounded-full bg-card-elevated">
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-card-border"
                />
                <div className="flex w-1/2 justify-end">
                  {active && !positive && (
                    <div className="rounded-l-full bg-success/80" style={{ width: `${pct}%` }} />
                  )}
                </div>
                <div className="flex w-1/2 justify-start">
                  {active && positive && (
                    <div className="rounded-r-full bg-error/80" style={{ width: `${pct}%` }} />
                  )}
                </div>
              </div>
              <span
                className={`text-right font-mono tabular-nums ${
                  row.value > 0.005
                    ? "font-semibold text-error"
                    : row.value < -0.005
                      ? "font-semibold text-success"
                      : "text-foreground/70"
                }`}
              >
                {formatDriverPp(row.value)}
              </span>
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex items-baseline justify-between border-t border-card-border pt-2 text-body-sm">
        <span className="font-semibold text-foreground">Reconciled CPI</span>
        <span className="font-mono font-bold tabular-nums text-foreground">
          {formatPercent(total, 2)}
        </span>
      </div>
    </div>
  );
}

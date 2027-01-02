"use client";

import { useState } from "react";
import Link from "next/link";
import type { CountryId } from "@/lib/constants/countriesCore";
import { getNationalIdentity } from "@/lib/constants/nationalIdentity";
import { formatFundsCompact } from "@/lib/utils/formattersCore";
import { Meter, StackBar, type StackSegment } from "./primitives";
import { REV_COLORS, SPEND_COLORS } from "./fiscalColors";

/**
 * Expandable revenue or spending breakdown: a stacked bar above an accordion
 * of rows with a reconciled total footer.
 */

export interface BreakdownLaw {
  title: string;
  cost: string;
  /** Year the measure was enacted (shown muted on the chip). */
  year?: number;
}

export interface BreakdownGrant {
  id: string;
  name: string;
  amount: number;
}

export interface BreakdownLine {
  id: string;
  label: string;
  description: string;
  amount: number;
  /** Revenue: policy rate % (null ⇒ baseline receipts, no explicit lever). */
  rate?: number | null;
  /** Revenue: tax base (null ⇒ not modelled via one base). */
  base?: number | null;
  /** Spending: legislation driving this line. */
  laws?: BreakdownLaw[];
  /** Spending: intergovernmental-grant recipients (the grants line only). */
  grants?: BreakdownGrant[];
  /**
   * What a catch-all line is made of, adding up to `amount` (the "Other" lines,
   * see otherLineBreakdown.ts). Shown as an itemised list when the row is open.
   */
  parts?: { label: string; amount: number; note?: string }[];
  /** Spending: this is the debt-service line (rate-driven). */
  isDebt?: boolean;
  /** This line is the State-Enterprise remittance → deep-link to the NatCorp. */
  soeLink?: boolean;
  /**
   * Per-turn line (e.g. State Enterprises): shown with a "/turn" suffix and no
   * share, and excluded from the (annual) stacked bar so the bar stays balanced.
   */
  perTurn?: boolean;
  adjustment?: boolean;
}

function priority(pct: number): string {
  if (pct >= 18) return "Very high";
  if (pct >= 10) return "High";
  if (pct >= 5) return "Core";
  return "Targeted";
}

function Mini({ label, value, tone }: { label: string; value: string; tone?: "primary" }) {
  return (
    <div className="rounded-md bg-card px-2.5 py-1.5">
      <div className="text-body-sm font-medium text-muted">{label}</div>
      <div
        className={`mt-0.5 font-mono text-body-sm font-bold tabular-nums ${tone === "primary" ? "text-primary" : "text-foreground"}`}
      >
        {value}
      </div>
    </div>
  );
}

interface BudgetBreakdownPanelProps {
  kind: "revenue" | "spending";
  title: string;
  lines: BreakdownLine[];
  total: number;
  sym: string;
  countryCode: CountryId;
  grantRecipientLabel: string;
  /** World era preset so era-overridden national glyphs render correctly. */
  preset?: string;
}

export function BudgetBreakdownPanel({
  kind,
  title,
  lines,
  total,
  sym,
  countryCode,
  grantRecipientLabel,
  preset,
}: BudgetBreakdownPanelProps) {
  const isRev = kind === "revenue";
  const [open, setOpen] = useState<string | null>(null);
  const [hover, setHover] = useState<StackSegment | null>(null);
  const money = (n: number) => formatFundsCompact(n, sym);
  const palette = isRev ? REV_COLORS : SPEND_COLORS;
  const corpGlyph = getNationalIdentity(countryCode, preset).glyph;
  // The country's nationalization hub (state enterprises + marketplace).
  const natCorpHref = `/country/${countryCode.toLowerCase()}/nationalization`;
  // The public State Ownership Register (country-wide takings + privatizations).
  const registerHref = `/country/${countryCode.toLowerCase()}/state-ownership`;

  const colored = lines
    .map((l, i) => ({ ...l, color: palette[i % palette.length] }))
    .sort((a, b) => b.amount - a.amount);

  const annualSum = colored.filter((l) => !l.perTurn).reduce((sum, l) => sum + l.amount, 0);
  const residual = total - annualSum;
  const hasResidual = Math.abs(residual) > Math.max(0.01, Math.abs(total) * 1e-4);

  // Per-turn lines (State Enterprises) are excluded from the annual stacked bar.
  const segments: StackSegment[] = [
    ...colored
      .filter((l) => !l.perTurn)
      .map((l) => ({
        key: l.id,
        label: l.label.split(" (")[0].split(/\s+-\s+/)[0],
        value: l.amount,
        color: l.color,
      })),
    ...(hasResidual && residual > 0
      ? [
          {
            key: "__residual",
            label: "Other / rounding",
            value: residual,
            color: "var(--muted)",
          },
        ]
      : []),
  ];

  return (
    <div className="rounded-xl border border-card-border bg-card p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-body font-semibold text-foreground">{title}</div>
          <div className="truncate text-body-sm text-muted">
            {isRev ? "Where receipts come from" : "Where outlays go"} · total {money(total)}
          </div>
        </div>
        {hover && (
          <span className="shrink-0 text-body-sm font-semibold text-primary">
            {hover.label}: {money(hover.value)}
          </span>
        )}
      </div>

      {lines.some((line) => line.adjustment) ? null : (
        <StackBar segments={segments} total={total} formatValue={money} onHover={setHover} />
      )}

      <div className="mt-3 divide-y divide-card-border">
        {colored.map((l) => {
          const pct = total > 0 ? (l.amount / total) * 100 : 0;
          const isOpen = open === l.id;
          const maxGrantAmount =
            l.grants && l.grants.length > 0 ? Math.max(...l.grants.map((g) => g.amount), 1) : 1;
          return (
            <div key={l.id}>
              <button
                type="button"
                onClick={() => setOpen(isOpen ? null : l.id)}
                className="flex w-full items-center gap-3 py-2 text-left hover:bg-card-elevated/40"
              >
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: l.color }} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-body-sm font-medium text-foreground">
                      {l.label}
                    </span>
                    {l.soeLink && (
                      <span className="shrink-0 rounded-full border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-body-sm font-semibold text-primary">
                        National corp →
                      </span>
                    )}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <span className="font-mono text-body-sm font-semibold tabular-nums text-foreground">
                    {money(l.amount)}
                    {l.perTurn && (
                      <span className="text-body-sm font-normal text-muted">/turn</span>
                    )}
                  </span>
                  <div className="text-body-sm tabular-nums text-muted">
                    {l.perTurn || l.adjustment ? "n/a" : `${pct.toFixed(1)}%`}
                  </div>
                </div>
                <svg
                  className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform ${isOpen ? "rotate-180" : ""}`}
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  aria-hidden
                >
                  <path
                    fillRule="evenodd"
                    d="M5.23 7.21a.75.75 0 011.06.02L10 11.17l3.71-3.94a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
                    clipRule="evenodd"
                  />
                </svg>
              </button>
              {isOpen && (
                <div className="mb-2 ml-5 rounded-lg border border-card-border bg-card-muted p-3">
                  <p className="text-body-sm leading-snug text-foreground/85">{l.description}</p>
                  {!l.perTurn && !l.adjustment && (
                    <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {isRev ? (
                        <>
                          <Mini
                            label="Policy rate"
                            value={l.rate != null ? `${l.rate.toFixed(1)}%` : "Baseline"}
                          />
                          <Mini label="Tax base" value={l.base != null ? money(l.base) : "N/A"} />
                          <Mini
                            label="Share of revenue"
                            value={`${pct.toFixed(1)}%`}
                            tone="primary"
                          />
                        </>
                      ) : (
                        <>
                          <Mini
                            label="Share of spending"
                            value={`${pct.toFixed(1)}%`}
                            tone="primary"
                          />
                          <Mini label="Priority" value={priority(pct)} />
                          <Mini
                            label="Active measures"
                            value={
                              l.laws && l.laws.length > 0
                                ? String(l.laws.length)
                                : l.isDebt
                                  ? "rate-driven"
                                  : "baseline"
                            }
                          />
                        </>
                      )}
                    </div>
                  )}

                  {l.soeLink && (
                    <Link
                      href={natCorpHref}
                      className="mt-2.5 flex items-center gap-2.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 transition-colors hover:bg-primary/20"
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-primary/50 bg-primary/15 text-body-sm font-bold text-primary">
                        {corpGlyph}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-body-sm font-semibold text-primary">
                          Open the national corporation
                        </span>
                        <span className="block text-body-sm text-muted">
                          See the state enterprise behind this line
                        </span>
                      </span>
                      <svg
                        className="h-4 w-4 shrink-0 text-primary"
                        viewBox="0 0 20 20"
                        fill="currentColor"
                        aria-hidden
                      >
                        <path
                          fillRule="evenodd"
                          d="M5 10a.75.75 0 01.75-.75h6.638L10.23 7.29a.75.75 0 111.04-1.08l3.5 3.25a.75.75 0 010 1.08l-3.5 3.25a.75.75 0 11-1.04-1.08l2.158-1.96H5.75A.75.75 0 015 10z"
                          clipRule="evenodd"
                        />
                      </svg>
                    </Link>
                  )}

                  {l.soeLink && (
                    <Link
                      href={registerHref}
                      className="mt-2 flex items-center gap-2.5 rounded-lg border border-card-border bg-card-muted px-3 py-2 transition-colors hover:bg-card-elevated"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-body-sm font-semibold text-foreground">
                          State ownership register
                        </span>
                        <span className="block text-body-sm text-muted">
                          Every nationalization and privatization this country has made
                        </span>
                      </span>
                      <svg
                        className="h-4 w-4 shrink-0 text-muted"
                        viewBox="0 0 20 20"
                        fill="currentColor"
                        aria-hidden
                      >
                        <path
                          fillRule="evenodd"
                          d="M5 10a.75.75 0 01.75-.75h6.638L10.23 7.29a.75.75 0 111.04-1.08l3.5 3.25a.75.75 0 010 1.08l-3.5 3.25a.75.75 0 11-1.04-1.08l2.158-1.96H5.75A.75.75 0 015 10z"
                          clipRule="evenodd"
                        />
                      </svg>
                    </Link>
                  )}

                  {/* One part is the whole line: a 100% row would repeat the
                      line, so say what it is instead of itemising it. */}
                  {l.parts && l.parts.length === 1 && (
                    <div data-line-parts="single" className="mt-2.5">
                      <div className="mb-1 text-body-sm font-medium text-muted">
                        What this line is made of
                      </div>
                      <p className="text-body-sm text-foreground">{l.parts[0]!.label}</p>
                      {l.parts[0]!.note && (
                        <p className="mt-0.5 text-body-sm leading-snug text-muted">
                          {l.parts[0]!.note}
                        </p>
                      )}
                    </div>
                  )}

                  {l.parts && l.parts.length > 1 && (
                    <div className="mt-2.5">
                      <div className="mb-1 text-body-sm font-medium text-muted">
                        What this line is made of
                      </div>
                      <ul className="divide-y divide-card-border rounded-md border border-card-border bg-card">
                        {l.parts.map((part, partIdx) => (
                          <li key={`${part.label}-${partIdx}`} className="px-2.5 py-1.5">
                            <div className="flex items-baseline justify-between gap-3">
                              <span className="text-body-sm text-foreground">{part.label}</span>
                              <span className="shrink-0 font-mono text-body-sm tabular-nums text-foreground">
                                {money(part.amount)}
                                <span className="ml-1.5 text-body-sm text-muted">
                                  {l.amount > 0
                                    ? `${((part.amount / l.amount) * 100).toFixed(1)}%`
                                    : ""}
                                </span>
                              </span>
                            </div>
                            {part.note && (
                              <p className="mt-0.5 text-body-sm leading-snug text-muted">
                                {part.note}
                              </p>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* A spending line with parts already itemises its laws with
                      amounts. The parts leave grant laws out (they book into
                      state grants, not this line) while these chips include
                      them, so a snapshot, which has no parts, still lists
                      grants here. Keep both filters in step if either changes. */}
                  {l.laws && l.laws.length > 0 && !(!isRev && l.parts && l.parts.length > 0) && (
                    <div className="mt-2.5">
                      <div className="mb-1 text-body-sm font-medium text-muted">
                        {isRev ? "Governing statutes" : "Driving legislation"}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {l.laws.map((law, lawIdx) => (
                          <span
                            key={`${law.title}-${lawIdx}`}
                            className="inline-flex items-center gap-1.5 rounded-md border border-card-border bg-card px-2 py-1 text-body-sm"
                          >
                            <span className="text-foreground">{law.title}</span>
                            {law.cost && (
                              <span className="font-mono tabular-nums text-primary">
                                {law.cost}
                              </span>
                            )}
                            {law.year != null && <span className="text-muted">· {law.year}</span>}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {l.grants && l.grants.length > 0 && (
                    <div className="mt-2.5">
                      <div className="mb-1 text-body-sm font-medium text-muted">
                        Top recipients · {grantRecipientLabel}
                      </div>
                      <div className="space-y-1">
                        {l.grants.slice(0, 4).map((g) => (
                          <div key={g.id} className="flex items-center gap-2">
                            <span className="w-28 shrink-0 truncate text-body-sm text-muted">
                              {g.name}
                            </span>
                            <div className="flex-1">
                              <Meter
                                value={(g.amount / maxGrantAmount) * 100}
                                tone="primary"
                                height={5}
                              />
                            </div>
                            <span className="w-14 shrink-0 text-right font-mono text-body-sm tabular-nums text-foreground">
                              {money(g.amount)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {hasResidual && (
          <div className="flex items-center gap-3 py-2 text-body-sm">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-sm"
              style={{ background: "var(--muted)" }}
            />
            <span className="min-w-0 flex-1 text-muted">Other / rounding</span>
            <div className="shrink-0 pr-6 text-right">
              <span className="font-mono font-semibold tabular-nums text-foreground">
                {money(residual)}
              </span>
              <div className="tabular-nums text-muted">
                {total > 0 ? `${((residual / total) * 100).toFixed(1)}%` : "n/a"}
              </div>
            </div>
          </div>
        )}
      </div>

      <div
        data-testid={`breakdown-total-${kind}`}
        className="mt-1 flex items-center justify-between gap-3 border-t-2 border-card-border pt-2.5"
      >
        <span className="text-body-sm font-semibold text-foreground">
          {isRev ? "Total revenue" : "Total spending"}
        </span>
        <div className="shrink-0 pr-6 text-right">
          <span className="font-mono text-body-sm font-bold tabular-nums text-foreground">
            {money(total)}
          </span>
          <div className="font-mono text-body-sm tabular-nums text-muted">
            {total > 0 ? "100.0%" : "n/a"}
          </div>
        </div>
      </div>
    </div>
  );
}

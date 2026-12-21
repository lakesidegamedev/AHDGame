"use client";

import type { FyHistoryPoint } from "@/lib/publicFinance/queries/federalBudgetDetail";
import type { CreditRating } from "@/lib/db/types/budget";
import { formatFundsCompact1dp } from "@/lib/utils/formattersCore";
import { Delta, StatTile, type TreasuryTone } from "./primitives";

function pctSign(n: number): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;
}

function debtTone(ratio: number): TreasuryTone {
  if (ratio > 1.2) return "down";
  if (ratio > 0.8) return "warning";
  return "up";
}

export interface FiscalStatStripProps {
  /** Local currency symbol (e.g. "¥", "$"). */
  sym: string;
  revenue: number;
  spending: number;
  /**
   * LIVE national GDP in base currency units, the sum of every region's
   * `state.gdp` this turn (the A1 SSOT). Callers pass `data.liveGdpUnits`, not
   * `budget.gdp` — the latter is only refreshed at fiscal close and runs up to
   * 6.5% behind. The prior-FY compare point is the same Σ-states basis measured
   * at that close, so the delta reads as growth since then, matching how every
   * other tile here compares a live value against a prior-FY snapshot.
   */
  gdp: number;
  /**
   * Denominator for the "% of GDP" sub-line, kept separate from `gdp` because
   * they are different numbers on purpose: `gdp` is the live LEVEL to display,
   * this is the RATIO basis (`gdpSmoothed`) the stored `debtToGdp` already uses.
   * Without the split, the deficit share and the debt ratio in this same strip
   * would sit on different denominators. Defaults to `gdp` for callers that
   * have no smoothed figure. See lib/budget/gdpDenominator.
   */
  ratioGdp?: number;
  /**
   * `economicFactors.gdpGrowth`: the growth rate the budget projects revenue
   * off. It is NOT the live rate. `fiscalYear.ts` copies the pipeline figure
   * into it once per in-game year at rollover and it then holds for the whole
   * fiscal year, so it can sit points away from the live rate on the Economy
   * page. Labelled as an assumption for exactly that reason.
   */
  gdpGrowth: number;
  /** Debt-to-GDP ratio (0–n, not %). */
  debtToGdp: number;
  /** Outstanding sovereign bond principal, in local currency units. */
  debtPrincipal: number;
  rating: CreditRating;
  /** Signed national treasury balance (local currency); negative = national debt. */
  treasuryReserve: number;
  /** Show actual funded cash separately from legacy fiscal position. */
  treasuryCashLedgerEnabled?: boolean;
  treasuryCashLocal?: number;
  bankClaimsDueLocal?: number;
  /** Compare mode: show vs-prior-FY delta chips. */
  compare?: boolean;
  /** Prior fiscal year point (for compare deltas); null when unavailable. */
  prev?: FyHistoryPoint | null;
  /**
   * Optional era-dollar equivalent of a local-currency amount. When it
   * returns a number, money tiles show `≈ $X` so budgets in different
   * currencies are not compared as if both were dollars.
   */
  toUsd?: (localAmount: number) => number | null;
}

/**
 * The fiscal stat strip under the treasury masthead — the prototype's six tiles
 * (Revenue, Spending, Surplus/Deficit, Debt-to-GDP, Credit rating, GDP) plus the
 * live Treasury Balance. Local currency throughout; compare drops vs-prior-FY
 * delta chips. Inherits `ahd-design-system` tokens.
 */
export function FiscalStatStrip({
  sym,
  revenue,
  spending,
  gdp,
  ratioGdp,
  gdpGrowth,
  debtToGdp,
  debtPrincipal,
  rating,
  treasuryReserve,
  treasuryCashLedgerEnabled = false,
  treasuryCashLocal = 0,
  bankClaimsDueLocal = 0,
  compare = false,
  prev,
  toUsd,
}: FiscalStatStripProps) {
  const surplus = revenue - spending;
  const prevSurplus = prev ? prev.revenue - prev.spending : null;
  const deficitBasis = ratioGdp && ratioGdp > 0 ? ratioGdp : gdp;
  const deficitToGdp = deficitBasis > 0 ? (surplus / deficitBasis) * 100 : 0;
  const money = (n: number) => formatFundsCompact1dp(n, sym);
  const budgetGdp =
    ratioGdp && ratioGdp > 0 ? `of smoothed budget GDP ${money(ratioGdp)}` : undefined;
  const usdNote = (local: number, existing?: string): string | undefined => {
    if (!toUsd) return existing;
    const usd = toUsd(local);
    if (usd == null) return existing;
    const note = `≈ ${formatFundsCompact1dp(usd, "$")}`;
    return existing ? `${existing} · ${note}` : note;
  };

  return (
    <div className="grid grid-cols-2 gap-px overflow-hidden bg-card-border sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-7">
      <StatTile
        label={treasuryCashLedgerEnabled ? "Annual revenue" : "Revenue"}
        value={money(revenue)}
        sub={usdNote(revenue)}
        delta={
          compare ? <Delta now={revenue} prev={prev?.revenue} kind="money" sym={sym} /> : undefined
        }
      />
      <StatTile
        label={treasuryCashLedgerEnabled ? "Annual spending" : "Spending"}
        value={money(spending)}
        sub={usdNote(spending)}
        delta={
          compare ? (
            <Delta now={spending} prev={prev?.spending} kind="money" sym={sym} invert />
          ) : undefined
        }
      />
      <StatTile
        label={
          treasuryCashLedgerEnabled
            ? surplus >= 0
              ? "Annual surplus"
              : "Annual deficit"
            : surplus >= 0
              ? "Surplus"
              : "Deficit"
        }
        value={money(Math.abs(surplus))}
        tone={surplus >= 0 ? "up" : "down"}
        sub={usdNote(
          surplus,
          deficitBasis > 0
            ? `${Math.abs(deficitToGdp).toFixed(1)}% of ${budgetGdp ? "budget " : ""}GDP`
            : undefined
        )}
        delta={
          compare ? <Delta now={surplus} prev={prevSurplus} kind="money" sym={sym} /> : undefined
        }
      />
      <StatTile
        label="Debt-to-GDP"
        labelTitle="Outstanding sovereign bond principal divided by smoothed national GDP. Treasury cash and the signed fiscal position are not part of the numerator."
        value={`${(debtToGdp * 100).toFixed(1)}%`}
        tone={debtTone(debtToGdp)}
        sub={budgetGdp}
        delta={
          compare ? (
            <Delta
              now={debtToGdp * 100}
              prev={prev ? prev.debtToGdp * 100 : null}
              kind="pct"
              invert
            />
          ) : undefined
        }
      />
      <StatTile
        label="Outstanding bond principal"
        value={money(debtPrincipal)}
        sub={usdNote(debtPrincipal, "sovereign bonds outstanding")}
      />
      <StatTile
        label="Credit rating"
        labelTitle="Sovereign credit rating, set from debt-to-GDP and the country's sovereign risk anchor. The bond pages show this same rating."
        value={rating}
        sub="Sovereign, from debt-to-GDP"
        tone="gold"
      />
      <StatTile
        label="GDP"
        value={money(gdp)}
        sub={
          <span
            title={
              "Live national GDP, summed from every region each turn. The growth " +
              "figure beside it is the assumption this fiscal year's revenue was " +
              "projected off, fixed at the last rollover, so the two move apart " +
              "between rollovers. For the current growth rate, see the Economy page."
            }
          >
            {usdNote(
              gdp,
              prev && prev.gdp > 0 && compare
                ? `${pctSign((gdp / prev.gdp - 1) * 100)} since FY${prev.fy} close · ${pctSign(gdpGrowth)} FY assumption`
                : `${pctSign(gdpGrowth)} FY assumption`
            )}
          </span>
        }
        delta={compare ? <Delta now={gdp} prev={prev?.gdp} kind="money" sym={sym} /> : undefined}
      />
      {!treasuryCashLedgerEnabled && (
        <StatTile
          label="Treasury balance"
          value={money(Math.abs(treasuryReserve))}
          tone={treasuryReserve < 0 ? "down" : "foreground"}
          sub={usdNote(treasuryReserve, treasuryReserve < 0 ? "national debt" : "in surplus")}
        />
      )}
      {treasuryCashLedgerEnabled && (
        <>
          <StatTile
            label="Spendable treasury cash"
            value={money(treasuryCashLocal)}
            tone="up"
            sub={usdNote(treasuryCashLocal, "Available now. Annual figures are projections.")}
          />
          <StatTile
            label="Bank claims due"
            value={money(bankClaimsDueLocal)}
            tone={bankClaimsDueLocal > 0 ? "warning" : "foreground"}
            sub="unpaid sovereign coupon and maturity claims"
          />
        </>
      )}
    </div>
  );
}

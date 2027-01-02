"use client";

import {
  ANNUAL_APPROPRIATION_REDUCTION_LABEL,
  ANNUAL_APPROPRIATION_REDUCTION_LINE,
} from "@/lib/budget/rules/annualAppropriations";

import type { FederalBudget, CreditRating } from "@/lib/db/types/budget";
import { useBudgetCurrencyFormat } from "./useBudgetCurrencyFormat";
import { IncomeTaxRates } from "./IncomeTaxRates";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { formatFundsCompact1dp } from "@/lib/utils/formattersCore";
import { Skeleton } from "@/components/ui/Skeleton";
import { federalSurplus } from "@/lib/budget/federalSurplus";
import { resolveRatioGdp } from "@/lib/budget/rules/gdpDenominator";
import { FISCAL_BAR_CLASSES } from "./treasury/fiscalColors";
import { resolveFederalSpendingLabel } from "./budgetLineLabels";

export interface BudgetDisplayProps {
  budget: FederalBudget | null;
  primeRate: number;
  turnsUntilFY: number;
  loading?: boolean;
  error?: string | null;
  /** "national" shows Foreign Debt Ownership section; "regional" omits it */
  scope: "national" | "regional";
  /** Title label shown in the header */
  title?: string;
  /** When true, shows "Historical Snapshot" badge instead of "Next FY in Xt" */
  isSnapshot?: boolean;
  /** The fiscal year this snapshot represents */
  snapshotFiscalYear?: number;
  /** Currency symbol to use for formatting (e.g. "$", "£", "¥"). Defaults to "$". */
  currencySymbol?: string;
  /**
   * Budget's currency code (v0.2.6). When provided, money fields are normalized
   * to ₳ and routed through `useCurrency.formatAmount` so the viewer's wallet
   * preference (internal / home / local / pinned) governs display. When
   * omitted, falls back to the legacy `currencySymbol`-prefixed formatter so
   * pre-forex callers keep working.
   */
  currencyCode?: CurrencyCode | null;
  /** Signed national treasury balance (local currency): positive = surplus,
   *  negative = national debt. When set, shown as a headline stat (red when in
   *  the hole). National scope only. */
  treasuryReserve?: number;
}

function legacyFmt(n: number, currency = "$") {
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1_000_000_000_000) return `${sign}${currency}${(abs / 1_000_000_000_000).toFixed(2)}T`;
  if (abs >= 1_000_000_000) return `${sign}${currency}${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}${currency}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}${currency}${(abs / 1_000).toFixed(1)}K`;
  return `${sign}${currency}${abs.toFixed(0)}`;
}

function pct(n: number) {
  return `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;
}

function barClassAt(index: number): string {
  return FISCAL_BAR_CLASSES[index % FISCAL_BAR_CLASSES.length];
}

const ALWAYS_VISIBLE_SPENDING_KEYS = new Set(["sectorSubsidies"]);

// Debt-to-GDP threshold markers (mirrors src/lib/budget/debt.ts DEBT_THRESHOLDS)
const DEBT_RATING_THRESHOLDS = [
  { maxRatio: 0.6, label: "60%" },
  { maxRatio: 0.8, label: "80%" },
  { maxRatio: 1.0, label: "100%" },
  { maxRatio: 1.2, label: "120%" },
  { maxRatio: 1.5, label: "150%" },
];

function creditRatingColor(rating: CreditRating) {
  switch (rating) {
    case "AAA":
    case "AA":
      return "bg-success/20 text-success";
    case "A":
      return "bg-primary/20 text-primary";
    case "BBB":
      return "bg-warning/20 text-warning";
    default:
      return "bg-error/20 text-error";
  }
}

function BarSegment({
  value,
  total,
  color,
  label,
  formatValue,
}: {
  value: number;
  total: number;
  color: string;
  label: string;
  formatValue: (n: number) => string;
}) {
  const pctWidth = total > 0 ? Math.max(0, Math.min(100, (value / total) * 100)) : 0;
  if (pctWidth < 0.5) return null;
  return (
    <div
      className={`${color} h-full flex items-center justify-center overflow-hidden text-body-sm font-medium`}
      style={{ width: `${pctWidth}%` }}
      title={`${label}: ${formatValue(value)}`}
    >
      {pctWidth > 6 ? label : ""}
    </div>
  );
}

export function BudgetDisplay({
  budget,
  primeRate,
  turnsUntilFY,
  loading,
  error,
  scope,
  title,
  isSnapshot,
  snapshotFiscalYear,
  currencySymbol = "$",
  currencyCode,
  treasuryReserve,
}: BudgetDisplayProps) {
  const budgetFmt = useBudgetCurrencyFormat(currencyCode, currencySymbol);
  // When a `currencyCode` is provided, convert country-local values into the
  // viewer's selected display currency preference (internal / home / local / pinned).
  // Legacy callers without a code fall back to the raw-symbol formatter.
  const f = (n: number) =>
    currencyCode ? budgetFmt.formatCompact(n) : legacyFmt(n, currencySymbol);

  // Headline-stat formatter: identical conversion path to `f`, rendered with
  // one fixed decimal place so the headline row reads consistently.
  const fHeadline = (n: number) =>
    currencyCode
      ? budgetFmt.formatCompact(n, { oneDecimal: true })
      : formatFundsCompact1dp(n, currencySymbol);

  if (loading) {
    return (
      <div className="min-h-80 space-y-6">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="rounded-xl border border-card-border bg-card p-4 space-y-2">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-6 w-20" />
            </div>
          ))}
        </div>
        {Array.from({ length: 2 }).map((_, i) => (
          <div key={i} className="rounded-xl border border-card-border bg-card p-4 space-y-3">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-7 w-full" />
            <div className="flex flex-wrap gap-3">
              {Array.from({ length: 4 }).map((_, j) => (
                <Skeleton key={j} className="h-3 w-20" />
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (error) {
    return (
      <div className="text-body text-error bg-error/10 rounded-lg px-4 py-3">Error: {error}</div>
    );
  }
  if (!budget) return null;

  const { revenue, spending, debt, economicFactors } = budget;

  const surplus = federalSurplus(budget);
  const debtToGdp = budget.debtToGdpRatio;
  // Divide by the SAME basis the stored `debtToGdpRatio` beside it uses
  // (`gdpSmoothed`), not raw `budget.gdp`, so the two ratios in this panel are
  // comparable. See lib/budget/gdpDenominator.
  const ratioGdp = resolveRatioGdp(budget);
  const deficitToGdp = ratioGdp > 0 ? (surplus / ratioGdp) * 100 : 0;

  // Revenue breakdown segments using calm theme semantic tokens.
  const rawRevenueSegments = [
    { key: "incomeTax", label: "Income tax", value: revenue.incomeTax, optional: false },
    { key: "payrollTax", label: "Payroll", value: revenue.payrollTax, optional: false },
    {
      key: "domesticCorporateTax",
      label: "Corporate (Domestic)",
      value: revenue.domesticCorporateTax,
      optional: false,
    },
    {
      key: "foreignCorporateTax",
      label: "Corporate (Foreign)",
      value: revenue.foreignCorporateTax,
      optional: false,
    },
    { key: "tariffs", label: "Tariffs", value: revenue.tariffs, optional: false },
    {
      key: "healthcareIncome",
      label: "Healthcare",
      value: revenue.healthcareIncome,
      optional: false,
    },
    { key: "salesTax", label: "Sales tax", value: revenue.salesTax, optional: false },
    {
      key: "solidaritySurcharge",
      label: "Solidaritätszuschlag",
      value: revenue.solidaritySurcharge ?? 0,
      optional: true,
    },
    {
      key: "landValueAddedTax",
      label: "Land VAT (土地增值税)",
      value: revenue.landValueAddedTax ?? 0,
      optional: true,
    },
    {
      key: "urbanMaintenanceTax",
      label: "Urban maintenance (城建税)",
      value: revenue.urbanMaintenanceTax ?? 0,
      optional: true,
    },
    {
      key: "stampDuty",
      label: "Stamp duty",
      value: revenue.stampDuty ?? 0,
      optional: true,
    },
    {
      key: "universalSocialCharge",
      label: "Universal social charge (USC)",
      value: revenue.universalSocialCharge ?? 0,
      optional: true,
    },
    {
      key: "capitalGainsTax",
      label: "Capital gains tax",
      value: revenue.capitalGainsTax ?? 0,
      optional: true,
    },
    {
      key: "exciseDuty",
      label: "Excise duty",
      value: revenue.exciseDuty ?? 0,
      optional: true,
    },
    {
      key: "carbonTax",
      label: "Carbon tax",
      value: revenue.carbonTax ?? 0,
      optional: true,
    },
    {
      key: "resourceWindfallTax",
      label: "Resource & windfall tax",
      value: revenue.resourceWindfallTax ?? 0,
      optional: true,
    },
    {
      key: "digitalServicesTax",
      label: "Digital services tax",
      value: revenue.digitalServicesTax ?? 0,
      optional: true,
    },
    {
      key: "bankLevy",
      label: "Bank levy",
      value: revenue.bankLevy ?? 0,
      optional: true,
    },
    {
      key: "estateTax",
      label: "Estate tax",
      value: revenue.estateTax ?? 0,
      optional: true,
    },
    {
      key: "wealthTax",
      label: "Wealth tax",
      value: revenue.wealthTax ?? 0,
      optional: true,
    },
    {
      key: "propertyTax",
      label: "Local property tax",
      value: revenue.propertyTax ?? 0,
      optional: true,
    },
    {
      key: "automationLevy",
      label: "Automation levy",
      value: revenue.automationLevy ?? 0,
      optional: true,
    },
    {
      key: "lawRevenue",
      label: "Enacted law revenue",
      value: revenue.lawRevenue ?? 0,
      optional: true,
    },
    { key: "other", label: "Other", value: revenue.other, optional: false },
  ];

  const revenueSegments = rawRevenueSegments
    .filter((segment) => !segment.optional || segment.value > 0)
    .map((segment, index) => ({
      ...segment,
      color: segment.key === "other" ? "bg-muted/60" : barClassAt(index),
    }));

  const spendingCategories = Object.entries(spending.byCategory).sort(([, a], [, b]) => b - a);
  const hasAppropriationReduction =
    (spending.byCategory[ANNUAL_APPROPRIATION_REDUCTION_LINE] ?? 0) < 0;
  const totalSpendingForBar = spending.total;

  const dgBarMax = 2.0;
  const dgBarFill = Math.min(debtToGdp, dgBarMax) / dgBarMax;

  return (
    <div className="space-y-6">
      {/* Header */}
      {(title || turnsUntilFY > 0 || isSnapshot) && (
        <div className="flex items-center justify-between gap-4 flex-wrap">
          {title && <h2 className="text-heading font-semibold">{title}</h2>}
          {isSnapshot ? (
            <span className="text-body-sm text-muted bg-card border border-card-border rounded px-2 py-1">
              FY{snapshotFiscalYear} · Historical snapshot
            </span>
          ) : turnsUntilFY > 0 ? (
            <span className="text-body-sm text-muted bg-card border border-card-border rounded px-2 py-1">
              FY{budget.fiscalYear} · Next FY in {turnsUntilFY}t
            </span>
          ) : null}
        </div>
      )}

      {/* Headline stats */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        {[
          { label: "Annual revenue", value: fHeadline(revenue.total), sub: null, highlight: false },
          {
            label: "Annual spending",
            value: fHeadline(spending.total),
            sub: null,
            highlight: false,
          },
          {
            label: surplus >= 0 ? "Surplus" : "Deficit",
            value: fHeadline(Math.abs(surplus)),
            sub: null,
            highlight: surplus < 0,
          },
          {
            label: "GDP",
            value: fHeadline(budget.gdp),
            sub: `${pct(economicFactors.gdpGrowth)} growth`,
            highlight: false,
          },
          ...(treasuryReserve != null
            ? [
                {
                  label: "Treasury balance",
                  value: fHeadline(Math.abs(treasuryReserve)),
                  sub: treasuryReserve < 0 ? "national debt" : "in surplus",
                  highlight: treasuryReserve < 0,
                },
              ]
            : []),
        ].map((card) => (
          <div
            key={card.label}
            className="rounded-xl border border-card-border bg-card p-4 space-y-1"
          >
            <p className="text-body-sm font-medium text-muted">{card.label}</p>
            <p
              className={`text-heading font-semibold ${card.highlight ? "text-error" : "text-foreground"}`}
            >
              {card.value}
            </p>
            {card.sub && <p className="text-body-sm text-muted">{card.sub}</p>}
          </div>
        ))}
      </div>

      {budget.taxRates && (
        <IncomeTaxRates rates={budget.taxRates} pending={budget.taxRatePhaseIn} />
      )}

      {/* Revenue breakdown bar */}
      <div className="rounded-xl border border-card-border bg-card p-4 space-y-3">
        <p className="text-body font-medium">Revenue breakdown</p>
        {hasAppropriationReduction ? null : (
          <div className="h-7 w-full flex rounded overflow-hidden">
            {revenueSegments.map((seg) => (
              <BarSegment
                key={seg.key}
                value={seg.value}
                total={revenue.total}
                color={seg.color}
                label={seg.label}
                formatValue={f}
              />
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-3 text-body-sm text-muted">
          {revenueSegments
            .filter((s) => s.value > 0)
            .map((seg) => (
              <span key={seg.key}>
                <span className={`inline-block w-2.5 h-2.5 rounded-sm mr-1 ${seg.color}`} />
                {seg.label}: {f(seg.value)}
              </span>
            ))}
        </div>
      </div>

      {(revenue.automationLevy ?? 0) > 0 && (
        <p className="text-body-sm text-muted">
          Automation levy ({f(revenue.automationLevy ?? 0)} a year) is paid by automating companies
          straight into Treasury cash and included in the revenue total above.
        </p>
      )}

      {(revenue.monopolyCharge ?? 0) > 0 && (
        <p className="text-body-sm text-muted">
          Monopoly charges and dominance costs: {f(revenue.monopolyCharge ?? 0)} a year, paid by
          dominant companies straight into Treasury cash after smaller companies get their share,
          and not counted in the revenue total above.
        </p>
      )}

      {/* Spending breakdown bar */}
      <div className="rounded-xl border border-card-border bg-card p-4 space-y-3">
        <p className="text-body font-medium">Spending breakdown</p>
        <div className="h-7 w-full flex rounded overflow-hidden">
          {spendingCategories.map(([cat, amount], i) => (
            <BarSegment
              key={cat}
              value={amount}
              total={totalSpendingForBar}
              color={cat === "other" ? "bg-muted/60" : barClassAt(i)}
              label={resolveFederalSpendingLabel(cat)}
              formatValue={f}
            />
          ))}
          {spending.stateGrants > 0 && (
            <BarSegment
              value={spending.stateGrants}
              total={totalSpendingForBar}
              color="bg-info/70"
              label="Grants"
              formatValue={f}
            />
          )}
          {spending.debtInterest > 0 && (
            <BarSegment
              value={spending.debtInterest}
              total={totalSpendingForBar}
              color="bg-warning/70"
              label="Debt interest"
              formatValue={f}
            />
          )}
        </div>
        <div className="flex flex-wrap gap-3 text-body-sm text-muted">
          {[
            ...spendingCategories.map(([cat, amount], i) => ({
              key: cat,
              label:
                cat === ANNUAL_APPROPRIATION_REDUCTION_LINE
                  ? ANNUAL_APPROPRIATION_REDUCTION_LABEL
                  : resolveFederalSpendingLabel(cat),
              amount,
              color: cat === "other" ? "bg-muted/60" : barClassAt(i),
            })),
            ...(spending.stateGrants > 0
              ? [
                  {
                    key: "stateGrants",
                    label: "State grants",
                    amount: spending.stateGrants,
                    color: "bg-info/70",
                  },
                ]
              : []),
            ...(spending.debtInterest > 0
              ? [
                  {
                    key: "debtInterest",
                    label: "Debt interest",
                    amount: spending.debtInterest,
                    color: "bg-warning/70",
                  },
                ]
              : []),
          ]
            .filter((s) => s.amount > 0 || ALWAYS_VISIBLE_SPENDING_KEYS.has(s.key))
            .sort((a, b) => b.amount - a.amount)
            .map((s) => (
              <span key={s.label}>
                <span className={`inline-block w-2.5 h-2.5 rounded-sm mr-1 ${s.color}`} />
                {s.label}: {f(s.amount)}
              </span>
            ))}
        </div>
      </div>

      {/* Debt & Credit panel */}
      <div className="rounded-xl border border-card-border bg-card p-4 space-y-4">
        <p className="text-body font-medium">Debt &amp; Credit</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-body">
          <div>
            <p className="text-body-sm text-muted mb-0.5">Debt principal</p>
            <p className="font-semibold">{f(debt.principal)}</p>
          </div>
          <div>
            <p className="text-body-sm text-muted mb-0.5">Debt-to-GDP</p>
            <p className="font-semibold">{(debtToGdp * 100).toFixed(1)}%</p>
            {ratioGdp > 0 ? (
              <p className="text-body-sm text-muted">of smoothed budget GDP {f(ratioGdp)}</p>
            ) : null}
          </div>
          <div>
            <p className="text-body-sm text-muted mb-0.5">Credit rating</p>
            <span
              className={`text-body-sm font-semibold px-2 py-0.5 rounded ${creditRatingColor(budget.creditRating)}`}
            >
              {budget.creditRating}
            </span>
          </div>
          <div>
            <p className="text-body-sm text-muted mb-0.5">Effective rate</p>
            <p className="font-semibold">{(debt.interestRate * 100).toFixed(2)}%</p>
          </div>
        </div>

        {/* D/G scale bar */}
        <div className="space-y-1">
          <div className="relative h-4 w-full rounded bg-muted/20 overflow-hidden">
            <div
              className={`h-full transition-all ${
                debtToGdp > 1.2
                  ? "bg-error/60"
                  : debtToGdp > 0.8
                    ? "bg-warning/60"
                    : "bg-success/60"
              }`}
              style={{ width: `${dgBarFill * 100}%` }}
            />
          </div>
          <div className="relative flex text-body-sm text-muted" style={{ height: "1rem" }}>
            {DEBT_RATING_THRESHOLDS.map((t) => (
              <span
                key={t.label}
                className="absolute transform -translate-x-1/2"
                style={{ left: `${(t.maxRatio / dgBarMax) * 100}%` }}
              >
                {t.label}
              </span>
            ))}
          </div>
          <p className="text-body-sm text-muted pt-2">Debt-to-GDP scale: 0 to 200%</p>
        </div>
      </div>

      {/* Foreign Debt Ownership — national scope only */}
      {scope === "national" && (
        <div className="rounded-xl border border-card-border bg-card p-4 space-y-2">
          <div className="flex items-center gap-2">
            <p className="text-body font-medium">Foreign debt ownership</p>
            <span className="text-body-sm font-semibold bg-muted/20 text-muted px-1.5 py-0.5 rounded">
              Planned
            </span>
          </div>
          <p className="text-body-sm text-muted">
            Breakdown of domestic vs. foreign holders of sovereign debt, including foreign reserve
            accumulation by trade partners. Coming in a future update.
          </p>
        </div>
      )}

      {/* Economic Indicators */}
      <div className="rounded-xl border border-card-border bg-card p-4 space-y-3">
        <p className="text-body font-medium">Economic indicators</p>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-body">
          {[
            {
              label: "Inflation rate",
              value: `${(economicFactors.inflationRate ?? 0).toFixed(2)}%`,
              note: "2% target",
              highlight: Math.abs((economicFactors.inflationRate ?? 0) - 2) > 2,
            },
            {
              label: "Real GDP growth",
              value: pct(economicFactors.gdpGrowth),
              note: null,
              highlight: economicFactors.gdpGrowth < 0,
            },
            {
              label: "Wage growth",
              value: pct(economicFactors.wageGrowth),
              note: null,
              highlight: false,
            },
            {
              label: "Prime rate",
              value: `${primeRate.toFixed(2)}%`,
              note: null,
              highlight: false,
            },
            {
              label: "Budget balance, % of GDP",
              value: `${deficitToGdp > 0 ? "+" : ""}${deficitToGdp.toFixed(2)}%`,
              note: deficitToGdp < 0 ? "deficit" : deficitToGdp > 0 ? "surplus" : null,
              highlight: deficitToGdp < -5,
            },
          ].map((ind) => (
            <div key={ind.label}>
              <p className="text-body-sm text-muted mb-0.5">{ind.label}</p>
              <p
                className={`font-semibold text-body ${ind.highlight ? "text-error" : "text-foreground"}`}
              >
                {ind.value}
              </p>
              {ind.note && <p className="text-body-sm text-muted">{ind.note}</p>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

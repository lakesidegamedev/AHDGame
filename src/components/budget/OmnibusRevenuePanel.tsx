"use client";

import { Slider } from "@/components/ui/Slider";
import { StackBar, type StackSegment } from "@/components/budget/treasury/primitives";
import { REV_COLORS } from "@/components/budget/treasury/fiscalColors";
import {
  numberToTitleWord,
  type NationalBudgetProfile,
} from "@/lib/appropriations/rules/countryBudgetProfile";
import type {
  OmnibusFiscalSummary,
  OmnibusRevenueContext,
  OmnibusTaxGroup,
  OmnibusTaxType,
  ProjectedTaxLever,
} from "@/lib/appropriations/rules/fiscalPackage";
import { formatPercent } from "@/lib/ui/numbers";
import {
  formatBudgetAmount,
  formatExactCurrency,
  formatSignedBudgetAmount,
  usesCompactBudgetScale,
} from "./supplyMoneyFormat";

const GROUPS: readonly OmnibusTaxGroup[] = [
  "Personal Income & Capital",
  "Corporate & Sectoral",
  "Consumption, Carbon & Trade",
  "Wealth, Estate & Financial",
];

const SHORT_TAX_BAR_LABELS: Record<OmnibusTaxType, string> = {
  incomeTaxLow: "Income (Low)",
  incomeTaxMiddle: "Income (Mid)",
  incomeTaxHigh: "Income (High)",
  capitalGainsTaxLow: "Cap Gains (Low)",
  capitalGainsTaxMiddle: "Cap Gains (Mid)",
  capitalGainsTaxHigh: "Cap Gains (High)",
  domesticCorporateTax: "Dom. Corp",
  foreignCorporateTax: "Foreign Corp",
  payrollTax: "Payroll",
  salesTax: "Sales Tax",
  tariffs: "Tariffs",
  exciseDuty: "Excise",
  carbonTax: "Carbon",
  resourceWindfallTax: "Resource",
  digitalServicesTax: "Digital",
  stampDuty: "Stamp Duty",
  bankLevy: "Bank Levy",
  estateTax: "Estate Tax",
  wealthTax: "Wealth Tax",
};

const inputClass =
  "rounded-lg border border-card-border bg-background px-2 py-1 font-mono text-body-sm text-foreground tabular-nums focus:border-primary focus:outline-none";

function sliderVariantForTax(
  proposedRate: number,
  currentRate: number
): "error" | "warning" | "primary" | "success" {
  if (proposedRate > currentRate + 0.001) return "success";
  if (proposedRate < currentRate - 0.001) return "warning";
  return "primary";
}

const COMMAND_ECONOMY_CAP_COUNTRIES = new Set([
  "BG",
  "CS",
  "DD",
  "HU",
  "PL",
  "RO",
  "YU",
  "UKR",
  "BLR",
  "BAL",
]);

function multiYearGridClass(columnCount: number): string {
  if (columnCount <= 4) return "sm:grid-cols-4";
  if (columnCount === 5) return "sm:grid-cols-5";
  if (columnCount === 6) return "sm:grid-cols-3 lg:grid-cols-6";
  return "sm:grid-cols-4";
}

export function OmnibusRevenuePanel({
  revenueContext,
  fiscalSummary,
  budgetProfile,
  canInteract,
  busy,
  onSetTaxRate,
  onResetTaxes,
}: {
  revenueContext: OmnibusRevenueContext;
  fiscalSummary: OmnibusFiscalSummary;
  budgetProfile?: NationalBudgetProfile;
  canInteract: boolean;
  busy: boolean;
  onSetTaxRate: (taxType: OmnibusTaxType, rate: number) => void;
  onResetTaxes: () => void;
}) {
  const { revenue } = fiscalSummary;
  const durationYears =
    fiscalSummary.durationYears ?? fiscalSummary.years.length ?? budgetProfile?.durationYears ?? 4;
  const durationWord = numberToTitleWord(durationYears);
  const scopeAdjective = budgetProfile?.cosmetic.scopeAdjective ?? "federal";
  const scopeAdjectiveCap = scopeAdjective.charAt(0).toUpperCase() + scopeAdjective.slice(1);
  const lafferCapPct = COMMAND_ECONOMY_CAP_COUNTRIES.has(revenueContext.countryId.toUpperCase())
    ? 55
    : 40;
  const balanceGridCols = multiYearGridClass(fiscalSummary.years.length + 1);
  const compact = usesCompactBudgetScale(
    Math.max(revenue.baselineTotal, revenue.proposedTotal, fiscalSummary.proposedYearOneSpending)
  );
  const currency = revenueContext.currencyCode;
  const fmt = (v: number | null | undefined) => formatBudgetAmount(v, currency, compact);
  const fmtSigned = (v: number | null | undefined) =>
    formatSignedBudgetAmount(v, currency, compact);
  const exact = (v: number | null | undefined) => formatExactCurrency(v, currency);

  const grouped = new Map<OmnibusTaxGroup, ProjectedTaxLever[]>();
  for (const group of GROUPS) grouped.set(group, []);
  for (const lever of revenue.levers) {
    const list = grouped.get(lever.group);
    if (list) list.push(lever);
  }

  const changedTaxCount = revenue.levers.filter(
    (lever) => Math.abs(lever.proposedRate - lever.currentRate) > 0.001
  ).length;

  // Build revenue mix StackBar from all positive receipt rows so bar slices reconcile with total.
  const mixRaw: { key: string; label: string; value: number }[] = [
    ...revenue.levers
      .filter((l) => l.affectsBudgetReceipts && l.proposedRevenue > 0)
      .map((l) => ({
        key: l.taxType,
        label: SHORT_TAX_BAR_LABELS[l.taxType] ?? l.label,
        value: l.proposedRevenue,
      })),
    ...(revenueContext.nonTaxReceipts.lawRevenue > 0
      ? [
          {
            key: "lawRevenue",
            label: "Law revenue",
            value: revenueContext.nonTaxReceipts.lawRevenue,
          },
        ]
      : []),
    ...((revenueContext.nonTaxReceipts.countrySpecificTaxes ?? 0) > 0
      ? [
          {
            key: "countrySpecificTaxes",
            label: "Statutory surcharges",
            value: revenueContext.nonTaxReceipts.countrySpecificTaxes ?? 0,
          },
        ]
      : []),
    ...(revenue.nonTaxTotal > 0
      ? [{ key: "other", label: "Other receipts", value: revenue.nonTaxTotal }]
      : []),
  ].sort((a, b) => b.value - a.value);
  const mixTotal = mixRaw.reduce((sum, item) => sum + item.value, 0);
  const segments: StackSegment[] = mixRaw.map((item, idx) => ({
    ...item,
    color: REV_COLORS[idx % REV_COLORS.length],
  }));

  return (
    <div className="space-y-4">
      {/* Multi-Year Surplus / Deficit Balance Projection */}
      <section
        aria-label={`${durationWord}-year surplus and deficit projection`}
        className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border px-5 py-3">
          <div className="flex items-center gap-2">
            <span aria-hidden className="h-4 w-[3px] shrink-0 rounded-full bg-primary" />
            <h2 className="text-body font-semibold text-foreground">
              {durationWord}-year fiscal balance (Revenue vs Spending)
            </h2>
          </div>
          <span
            className={`rounded-full border px-2.5 py-0.5 font-mono text-body-sm font-semibold tabular-nums ${
              fiscalSummary.fourYearBalance >= 0
                ? "border-success/40 bg-success/10 text-success"
                : "border-error/40 bg-error/10 text-error"
            }`}
          >
            {fiscalSummary.fourYearBalance >= 0
              ? `${durationYears}-Year Surplus`
              : `${durationYears}-Year Deficit`}{" "}
            {fmtSigned(fiscalSummary.fourYearBalance)}
          </span>
        </div>

        <dl className={`grid grid-cols-2 gap-px bg-card-border ${balanceGridCols}`}>
          {fiscalSummary.years.map((yr) => {
            const isSurplus = yr.surplus >= 0;
            return (
              <div
                key={yr.yearNumber}
                className="min-w-0 bg-card px-3.5 py-2.5"
                title={`Rev ${exact(yr.revenue)} · Spend ${exact(yr.spending)} · Net ${exact(yr.surplus)}`}
              >
                <dt className="text-body-sm font-medium text-muted">
                  Y{yr.yearNumber}
                  {yr.fiscalYear !== null ? ` (FY ${yr.fiscalYear})` : ""}
                </dt>
                <dd
                  className={`mt-0.5 font-mono text-body font-bold tabular-nums ${
                    isSurplus ? "text-success" : "text-error"
                  }`}
                >
                  {fmtSigned(yr.surplus)}
                </dd>
                <dd className="mt-0.5 font-mono text-body-sm text-muted tabular-nums">
                  Rev {fmt(yr.revenue)} · Spend {fmt(yr.spending)}
                </dd>
              </div>
            );
          })}
          <div
            className="min-w-0 bg-card-elevated/40 px-3.5 py-2.5"
            title={`${durationYears}Y Rev ${exact(fiscalSummary.fourYearRevenue)} · ${durationYears}Y Spend ${exact(fiscalSummary.fourYearSpending)}`}
          >
            <dt className="text-body-sm font-semibold text-muted">
              {durationWord}-year net balance
            </dt>
            <dd
              className={`mt-0.5 font-mono text-body font-bold tabular-nums ${
                fiscalSummary.fourYearBalance >= 0 ? "text-success" : "text-error"
              }`}
            >
              {fmtSigned(fiscalSummary.fourYearBalance)}
            </dd>
            <dd className="mt-0.5 font-mono text-body-sm text-muted tabular-nums">
              Rev {fmt(fiscalSummary.fourYearRevenue)} · Spend {fmt(fiscalSummary.fourYearSpending)}
            </dd>
          </div>
        </dl>
      </section>

      {/* Revenue & Tax Levers Table */}
      <section
        aria-label={`${scopeAdjectiveCap} revenue and tax rates`}
        className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border px-5 py-3">
          <div className="flex items-center gap-2">
            <span aria-hidden className="h-4 w-[3px] shrink-0 rounded-full bg-success" />
            <h2 className="text-body font-semibold text-foreground">
              {scopeAdjectiveCap} tax levers &amp; revenue schedule
            </h2>
            {changedTaxCount > 0 && (
              <span className="rounded-full bg-primary/15 px-2 py-0.5 font-mono text-body-sm font-semibold text-primary-ink tabular-nums">
                {changedTaxCount} adjusted
              </span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <span
              className="font-mono text-body-sm text-muted tabular-nums"
              title={exact(revenueContext.gdp)}
            >
              GDP {fmt(revenueContext.gdp)}
            </span>
            {canInteract && changedTaxCount > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={onResetTaxes}
                className="rounded-full border border-card-border bg-card px-2.5 py-0.5 text-body-sm font-medium text-muted hover:bg-card-elevated hover:text-foreground"
              >
                Reset taxes
              </button>
            )}
          </div>
        </div>

        {segments.length > 0 && (
          <div className="border-b border-card-border bg-card px-5 py-2.5">
            <StackBar
              segments={segments}
              total={mixTotal}
              height={20}
              formatValue={(n) => formatBudgetAmount(n, currency, compact)}
            />
          </div>
        )}

        <div className="divide-y divide-card-border">
          {GROUPS.map((group) => {
            const levers = grouped.get(group) ?? [];
            if (levers.length === 0) return null;
            const groupTotal = levers.reduce((sum, l) => sum + l.proposedRevenue, 0);
            const groupDelta = levers.reduce((sum, l) => sum + l.revenueDelta, 0);

            return (
              <div key={group}>
                <div className="flex items-center justify-between gap-3 bg-card-elevated/30 px-5 py-2">
                  <h3 className="text-body-lg font-semibold uppercase tracking-wide text-muted">
                    {group}
                  </h3>
                  <div className="flex items-baseline gap-2 font-mono text-body-sm tabular-nums">
                    <span className="font-semibold text-foreground">{fmt(groupTotal)}</span>
                    {Math.abs(groupDelta) >= 1 && (
                      <span
                        className={`font-semibold ${
                          groupDelta > 0 ? "text-success" : "text-warning"
                        }`}
                      >
                        {fmtSigned(groupDelta)}
                      </span>
                    )}
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-body-sm">
                    <tbody className="divide-y divide-card-border/50">
                      {levers.map((lever) => {
                        const changed = Math.abs(lever.proposedRate - lever.currentRate) > 0.001;
                        return (
                          <tr
                            key={lever.taxType}
                            className={`align-middle transition-colors hover:bg-card-elevated/30 ${
                              changed ? "bg-primary/[0.03]" : ""
                            }`}
                          >
                            <th
                              scope="row"
                              className="min-w-[14rem] py-2.5 pl-5 pr-3 text-left font-normal"
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-body-sm font-medium text-foreground">
                                  {lever.label}
                                </span>
                                {lever.pullsFromRealEconomy && (
                                  <span className="rounded bg-card-elevated px-1.5 py-0.5 text-body-sm font-medium text-muted">
                                    Corps &amp; Economy
                                  </span>
                                )}
                                {lever.taxType === "carbonTax" && (
                                  <span className="rounded bg-success/10 px-1.5 py-0.5 text-body-sm font-medium text-success">
                                    {lever.exemptEntityCount
                                      ? `${lever.exemptEntityCount} green exempt`
                                      : "Green energy exempt"}
                                  </span>
                                )}
                                {changed && (
                                  <span className="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-body-sm font-semibold text-primary-ink tabular-nums">
                                    was {formatPercent(lever.currentRate, 1)}
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 text-body-sm text-muted">
                                {lever.affectsBudgetReceipts ? (
                                  <span className="font-mono tabular-nums">
                                    {lever.pullsFromRealEconomy &&
                                    lever.backgroundEconomyBase !== undefined ? (
                                      <>
                                        Real {fmt(lever.realEconomyBase ?? 0)} + Background{" "}
                                        {fmt(lever.backgroundEconomyBase)}
                                      </>
                                    ) : (
                                      <>Tax base {fmt(lever.baseAmount)}</>
                                    )}
                                  </span>
                                ) : (
                                  <span>{lever.note ?? "Taxed on investor transactions"}</span>
                                )}
                              </div>
                              {lever.note && lever.affectsBudgetReceipts && (
                                <div className="mt-0.5 text-body-sm leading-snug text-muted/85">
                                  {lever.note}
                                </div>
                              )}
                            </th>

                            <td className="w-[17rem] px-3 py-2.5">
                              {canInteract ? (
                                <div className="flex items-center gap-2.5">
                                  <div className="min-w-0 flex-1">
                                    <Slider
                                      aria-label={`Tax rate slider for ${lever.label}`}
                                      min={lever.minRate}
                                      max={lever.maxRate}
                                      step={lever.step}
                                      disabled={busy}
                                      variant={sliderVariantForTax(
                                        lever.proposedRate,
                                        lever.currentRate
                                      )}
                                      value={lever.proposedRate}
                                      onChange={(event) =>
                                        onSetTaxRate(lever.taxType, Number(event.target.value))
                                      }
                                    />
                                  </div>
                                  <label className="inline-flex shrink-0 items-center gap-0.5 text-body-sm text-muted">
                                    <input
                                      aria-label={`Tax rate for ${lever.label}`}
                                      type="number"
                                      min={lever.minRate}
                                      max={lever.maxRate}
                                      step={lever.step}
                                      disabled={busy}
                                      value={lever.proposedRate}
                                      onChange={(event) => {
                                        const next = Number(event.target.value);
                                        if (Number.isFinite(next)) {
                                          onSetTaxRate(
                                            lever.taxType,
                                            Math.max(lever.minRate, Math.min(lever.maxRate, next))
                                          );
                                        }
                                      }}
                                      className={`${inputClass} w-16 text-right`}
                                    />
                                    <span>%</span>
                                  </label>
                                </div>
                              ) : (
                                <div className="text-right font-mono text-body-sm font-semibold tabular-nums text-foreground">
                                  {formatPercent(lever.proposedRate, 1)}
                                </div>
                              )}
                            </td>

                            <td
                              className="w-[10rem] py-2.5 pl-3 pr-5 text-right font-mono tabular-nums"
                              title={
                                lever.affectsBudgetReceipts
                                  ? exact(lever.proposedRevenue)
                                  : undefined
                              }
                            >
                              {lever.affectsBudgetReceipts ? (
                                <>
                                  <div className="text-body-sm font-semibold text-foreground">
                                    {fmt(lever.proposedRevenue)}
                                  </div>
                                  {Math.abs(lever.revenueDelta) >= 1 && (
                                    <div
                                      className={`text-body-sm font-semibold ${
                                        lever.revenueDelta > 0 ? "text-success" : "text-warning"
                                      }`}
                                    >
                                      {fmtSigned(lever.revenueDelta)}
                                    </div>
                                  )}
                                </>
                              ) : (
                                <span className="text-body-sm text-muted">Investor tax</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}

          {/* Non-tax receipts and reconciled total rows */}
          <div className="bg-card-elevated/20">
            <table className="w-full border-collapse text-left text-body-sm">
              <tbody className="divide-y divide-card-border/50">
                <tr>
                  <th scope="row" className="py-2 pl-5 pr-3 font-medium text-muted">
                    Enacted law revenue
                  </th>
                  <td className="px-3 py-2 text-right text-body-sm text-muted">
                    Statutory receipts
                  </td>
                  <td
                    className="w-[10rem] py-2 pl-3 pr-5 text-right font-mono text-body-sm font-medium tabular-nums text-foreground"
                    title={exact(revenueContext.nonTaxReceipts.lawRevenue)}
                  >
                    {fmt(revenueContext.nonTaxReceipts.lawRevenue)}
                  </td>
                </tr>
                {(revenueContext.nonTaxReceipts.countrySpecificTaxes ?? 0) > 0 && (
                  <tr>
                    <th scope="row" className="py-2 pl-5 pr-3 font-medium text-muted">
                      Country-specific statutory taxes &amp; surcharges
                    </th>
                    <td className="px-3 py-2 text-right text-body-sm text-muted">
                      Existing national levies
                    </td>
                    <td
                      className="w-[10rem] py-2 pl-3 pr-5 text-right font-mono text-body-sm font-medium tabular-nums text-foreground"
                      title={exact(revenueContext.nonTaxReceipts.countrySpecificTaxes)}
                    >
                      {fmt(revenueContext.nonTaxReceipts.countrySpecificTaxes)}
                    </td>
                  </tr>
                )}
                <tr>
                  <th scope="row" className="py-2 pl-5 pr-3 font-medium text-muted">
                    Healthcare &amp; other {scopeAdjective} receipts
                  </th>
                  <td className="px-3 py-2 text-right text-body-sm text-muted">Non-tax receipts</td>
                  <td
                    className="w-[10rem] py-2 pl-3 pr-5 text-right font-mono text-body-sm font-medium tabular-nums text-foreground"
                    title={exact(revenue.nonTaxTotal)}
                  >
                    {fmt(revenue.nonTaxTotal)}
                  </td>
                </tr>
                {revenue.proposedCapReduction > 1 && (
                  <tr className="bg-warning/5">
                    <th scope="row" className="py-2 pl-5 pr-3 font-medium text-warning">
                      Laffer revenue cap adjustment (above {lafferCapPct}% of GDP)
                    </th>
                    <td className="px-3 py-2 text-right text-body-sm text-warning">
                      Diminishing returns
                    </td>
                    <td
                      className="w-[10rem] py-2 pl-3 pr-5 text-right font-mono text-body-sm font-semibold tabular-nums text-warning"
                      title={exact(-revenue.proposedCapReduction)}
                    >
                      {fmtSigned(-revenue.proposedCapReduction)}
                    </td>
                  </tr>
                )}
                <tr className="bg-card-elevated/50">
                  <th
                    scope="row"
                    className="py-2.5 pl-5 pr-3 text-body-sm font-bold text-foreground"
                  >
                    Total annual {scopeAdjective} revenue
                  </th>
                  <td className="px-3 py-2.5 text-right font-mono text-body-sm text-muted tabular-nums">
                    Baseline {fmt(revenue.baselineTotal)}
                  </td>
                  <td
                    className="w-[10rem] py-2.5 pl-3 pr-5 text-right font-mono tabular-nums"
                    title={exact(revenue.proposedTotal)}
                  >
                    <div className="text-body font-bold text-foreground">
                      {fmt(revenue.proposedTotal)}
                    </div>
                    {Math.abs(revenue.delta) >= 1 && (
                      <div
                        className={`text-body-sm font-semibold ${
                          revenue.delta > 0 ? "text-success" : "text-warning"
                        }`}
                      >
                        {fmtSigned(revenue.delta)}
                      </div>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}

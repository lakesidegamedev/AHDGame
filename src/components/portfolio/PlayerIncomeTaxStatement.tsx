"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import type { PlayerTaxStatement } from "@/lib/budget/playerIncomeTaxSummary";
import { formatCurrencyFaceAmount } from "@/lib/currency/formatCurrencyFaceAmount";
import type { CurrencyCode } from "@/lib/constants/currencies";

const numericHeadClass = "whitespace-nowrap px-2 py-2 text-right font-medium";
const numericCellClass = "whitespace-nowrap px-2 py-2 text-right tabular-nums";
const DEFAULT_VISIBLE = 10;

type TaxFilter = "all" | "unpaid" | "income" | "capitalGains";

export function PlayerIncomeTaxStatement({ statement }: { statement: PlayerTaxStatement }) {
  const t = useTranslations("profile.incomeTax");
  const [filter, setFilter] = useState<TaxFilter>("all");
  const [showAll, setShowAll] = useState(false);

  const totalCount = statement.assessments.length;
  const unpaidCount = statement.assessments.filter(
    (row) => row.pending || row.remainingTax > 0
  ).length;
  const incomeCount = statement.assessments.filter((row) => row.taxKind !== "capitalGains").length;
  const capitalGainsCount = statement.assessments.filter(
    (row) => row.taxKind === "capitalGains"
  ).length;

  const filtered = statement.assessments.filter((row) => {
    if (filter === "unpaid") return row.pending || row.remainingTax > 0;
    if (filter === "income") return row.taxKind !== "capitalGains";
    if (filter === "capitalGains") return row.taxKind === "capitalGains";
    return true;
  });

  const visibleRows = showAll ? filtered : filtered.slice(0, DEFAULT_VISIBLE);
  const hasUnpaid = unpaidCount > 0 || statement.unpaidTaxAnchor > 0;

  const filterButtons: Array<{ key: TaxFilter; label: string; count: number }> = [
    { key: "all", label: "All", count: totalCount },
    { key: "unpaid", label: "Unpaid", count: unpaidCount },
    { key: "income", label: "Income", count: incomeCount },
    { key: "capitalGains", label: "Capital gains", count: capitalGainsCount },
  ];

  const handleFilterChange = (next: TaxFilter) => {
    setFilter(next);
    setShowAll(false);
  };

  return (
    <section className="space-y-4 rounded-xl border border-card-border bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-body-lg font-semibold text-foreground">{t("title")}</h3>
        <span className="text-body-sm text-muted">
          {t("startingTier")}: {t("tiers." + statement.initialTier)}
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-card-border bg-background/50 px-3.5 py-3">
          <div className="text-body-sm text-muted">{t("currentTier")}</div>
          <div className="mt-1 text-body-lg font-semibold text-foreground">
            {t("tiers." + statement.currentTier)}
          </div>
          <div className="mt-0.5 text-body-sm text-muted">
            {t("startingTier")}: {t("tiers." + statement.initialTier)}
          </div>
        </div>
        <div className="rounded-lg border border-card-border bg-background/50 px-3.5 py-3">
          <div className="text-body-sm text-muted">Standing</div>
          <div
            className={`mt-1 text-body-lg font-semibold ${
              hasUnpaid ? "text-warning" : "text-success"
            }`}
          >
            {unpaidCount > 0
              ? `${unpaidCount} unpaid`
              : statement.unpaidTaxAnchor > 0
                ? "Unpaid balance"
                : "All current"}
          </div>
          <div className="mt-0.5 text-body-sm text-muted">
            {hasUnpaid ? "Deducted from net worth until settled" : "No pending liabilities"}
          </div>
        </div>
        <div className="rounded-lg border border-card-border bg-background/50 px-3.5 py-3">
          <div className="text-body-sm text-muted">Assessments</div>
          <div className="mt-1 text-body-lg font-semibold tabular-nums text-foreground">
            {totalCount}
          </div>
          <div className="mt-0.5 text-body-sm tabular-nums text-muted">
            {incomeCount} income · {capitalGainsCount} capital gains
          </div>
        </div>
      </div>

      {totalCount > 0 ? (
        <>
          <div
            className="flex flex-wrap items-center gap-4 border-b border-card-border"
            role="group"
            aria-label="Filter assessments"
          >
            {filterButtons.map((btn) => {
              const active = filter === btn.key;
              return (
                <button
                  key={btn.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleFilterChange(btn.key)}
                  className={`whitespace-nowrap border-b-2 px-1 pb-2 pt-1 text-body-sm font-medium transition-colors ${
                    active
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:text-foreground"
                  }`}
                >
                  {btn.label} ({btn.count})
                </button>
              );
            })}
          </div>

          {filtered.length === 0 ? (
            <p className="rounded-lg border border-card-border bg-background/40 px-4 py-6 text-center text-body-sm text-muted">
              No assessments match this filter.
            </p>
          ) : (
            <>
              {/* Phones: one card per assessment. Eight columns cannot fit a phone
                  width and the table squeezed every header and figure together. */}
              <ul className="space-y-2 sm:hidden" data-testid="income-tax-cards">
                {visibleRows.map((row, index) => {
                  const format = (amount: number) =>
                    formatCurrencyFaceAmount(amount, row.currency as CurrencyCode);
                  const isPending = row.pending && !row.withheldAtSource;
                  return (
                    <li
                      key={row.turn + ":" + index}
                      className="min-w-0 space-y-2 rounded-lg border border-card-border bg-background/50 p-3 text-body-sm tabular-nums"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="block font-semibold">
                            {t("turn")} {row.turn}
                          </span>
                          <span className="text-muted">
                            {t(row.taxKind === "capitalGains" ? "capitalGains" : "tax")}
                          </span>
                        </div>
                        <span
                          className={`shrink-0 rounded-full border px-2 py-0.5 ${
                            isPending
                              ? "border-warning/40 bg-warning/10 text-warning"
                              : "border-card-border text-muted"
                          }`}
                        >
                          {t(row.withheldAtSource ? "withheld" : row.pending ? "pending" : "paid")}
                        </span>
                      </div>
                      <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
                        <div className="min-w-0">
                          <dt className="text-muted">{t("gross")}</dt>
                          <dd className="break-words font-medium">{format(row.gross)}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-muted">{t("tax")}</dt>
                          <dd className="break-words font-medium">{format(row.tax)}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-muted">{t("paidAmount")}</dt>
                          <dd className="break-words">{format(row.paidTax)}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-muted">{t("remaining")}</dt>
                          <dd className="break-words">{format(row.remainingTax)}</dd>
                        </div>
                      </dl>
                      <div className="flex items-center justify-between gap-2 border-t border-card-border/50 pt-2">
                        <span className="text-muted">{t("collectedTurn")}</span>
                        <span>{row.collectedTurn ?? "n/a"}</span>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <div className="hidden min-w-0 max-w-full overflow-x-auto overscroll-x-contain sm:block">
                <table className="w-full min-w-[640px] text-body-sm">
                  <thead>
                    <tr className="border-b border-card-border text-muted">
                      <th className="whitespace-nowrap px-2 py-2 text-left font-medium">
                        {t("turn")}
                      </th>
                      <th className="whitespace-nowrap px-2 py-2 text-left font-medium">
                        {t("taxType")}
                      </th>
                      <th className={numericHeadClass}>{t("gross")}</th>
                      <th className={numericHeadClass}>{t("tax")}</th>
                      <th className={numericHeadClass}>{t("paidAmount")}</th>
                      <th className={numericHeadClass}>{t("remaining")}</th>
                      <th className={numericHeadClass}>{t("collectedTurn")}</th>
                      <th className="whitespace-nowrap px-2 py-2 text-left font-medium">
                        {t("status")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map((row, index) => {
                      const format = (amount: number) =>
                        formatCurrencyFaceAmount(amount, row.currency as CurrencyCode);
                      const isPending = row.pending && !row.withheldAtSource;
                      return (
                        <tr
                          key={row.turn + ":" + index}
                          className="border-b border-card-border/50 last:border-0"
                        >
                          <td className="whitespace-nowrap px-2 py-2 tabular-nums">{row.turn}</td>
                          <td className="whitespace-nowrap px-2 py-2">
                            {t(row.taxKind === "capitalGains" ? "capitalGains" : "tax")}
                          </td>
                          <td className={numericCellClass}>{format(row.gross)}</td>
                          <td className={numericCellClass}>{format(row.tax)}</td>
                          <td className={numericCellClass}>{format(row.paidTax)}</td>
                          <td className={numericCellClass}>{format(row.remainingTax)}</td>
                          <td className={numericCellClass}>{row.collectedTurn ?? "n/a"}</td>
                          <td className="whitespace-nowrap px-2 py-2">
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-body-sm ${
                                isPending
                                  ? "border-warning/40 bg-warning/10 text-warning"
                                  : "border-card-border text-muted"
                              }`}
                            >
                              {t(
                                row.withheldAtSource ? "withheld" : row.pending ? "pending" : "paid"
                              )}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {filtered.length > DEFAULT_VISIBLE && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-card-border pt-3 text-body-sm">
                  <span className="tabular-nums text-muted">
                    Showing {visibleRows.length} of {filtered.length} assessments
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAll((prev) => !prev)}
                    className="rounded-lg border border-card-border bg-card-elevated px-3 py-1.5 font-medium text-foreground transition-colors hover:bg-card"
                  >
                    {showAll ? "Show recent 10" : `Show all (${filtered.length})`}
                  </button>
                </div>
              )}
            </>
          )}
        </>
      ) : (
        <p className="text-body text-muted">{t("none")}</p>
      )}
    </section>
  );
}

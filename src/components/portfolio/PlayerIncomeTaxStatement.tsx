"use client";
import { useTranslations } from "next-intl";
import type { PlayerTaxStatement } from "@/lib/budget/playerIncomeTaxSummary";
import { formatCurrencyFaceAmount } from "@/lib/currency/formatCurrencyFaceAmount";
import type { CurrencyCode } from "@/lib/constants/currencies";

const numericHeadClass = "whitespace-nowrap px-2 py-2 text-right font-medium";
const numericCellClass = "whitespace-nowrap px-2 py-2 text-right tabular-nums";

export function PlayerIncomeTaxStatement({ statement }: { statement: PlayerTaxStatement }) {
  const t = useTranslations("profile.incomeTax");
  return (
    <section className="rounded-xl border border-card-border bg-card p-4 space-y-3">
      <h3 className="font-medium">{t("title")}</h3>
      <p className="text-body">
        {t("startingTier")}: {t("tiers." + statement.initialTier)}. {t("currentTier")}:{" "}
        {t("tiers." + statement.currentTier)}.
      </p>
      {statement.assessments.length ? (
        <>
          {/* Phones: one card per assessment. Eight columns cannot fit a phone
              width and the table squeezed every header and figure together. */}
          <ul className="space-y-2 sm:hidden" data-testid="income-tax-cards">
            {statement.assessments.map((row, index) => {
              const format = (amount: number) =>
                formatCurrencyFaceAmount(amount, row.currency as CurrencyCode);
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
                    <span className="shrink-0 rounded-full border border-card-border px-2 py-0.5 text-muted">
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
                  <th className="whitespace-nowrap px-2 py-2 text-left font-medium">{t("turn")}</th>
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
                {statement.assessments.map((row, index) => {
                  const format = (amount: number) =>
                    formatCurrencyFaceAmount(amount, row.currency as CurrencyCode);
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
                        {t(row.withheldAtSource ? "withheld" : row.pending ? "pending" : "paid")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p className="text-body text-muted">{t("none")}</p>
      )}
    </section>
  );
}

"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import type { LastTurnReconciliation as Reconciliation } from "@/lib/corporations/rules/lastTurnReconciliation";
import { AnchorUnitNote } from "@/components/currency/AnchorUnit";
import { describeCostDriver } from "@/lib/corporations/rules/costBreakdown";
import { formatCurrency } from "@/lib/utils/formattersCore";
import {
  DenseSection,
  StatementGroup,
  StatementLine,
  StatementTable,
  signTone,
} from "../dense/DenseKit";

interface Props {
  data: Reconciliation;
  /** Whole-money formatters in the company's own currency. */
  fmt: (amount: number) => string;
  fmtSigned: (amount: number) => string;
  /** Render the full reconciliation, income lines only, or cash bridge only. */
  section?: "all" | "income" | "cash";
  /** Omit the outer DenseSection wrapper when embedded inside another statement card. */
  bare?: boolean;
  /** Optional right-aligned header action when rendered with its own DenseSection. */
  actions?: ReactNode;
}

/** "up 34% on the turn before" once the change is big enough to notice. */
export function costChangeNote(costs: number, previous: number | null): string | undefined {
  if (previous == null || !(previous > 0)) return undefined;
  const pct = Math.round(((costs - previous) / previous) * 100);
  if (Math.abs(pct) < 10) return undefined;
  return `${pct > 0 ? "up" : "down"} ${Math.abs(pct)}% on the turn before`;
}

/**
 * One recorded turn, as the books closed it: the income statement, the change
 * in cash on hand, or both. Fixed to a single turn, so every figure is per
 * turn in the recorded currency.
 */
export function LastTurnReconciliation({
  data,
  fmt: fallbackFormat,
  fmtSigned: fallbackSigned,
  section = "all",
  bare = false,
  actions,
}: Props) {
  const { statement, cash } = data;
  const t = useTranslations("corporations.cashLines");
  const fmt = (amount: number) =>
    data.reportingCurrency === undefined
      ? fallbackFormat(amount)
      : data.reportingCurrency === null
        ? `₳${Math.round(amount).toLocaleString("en-US")}`
        : formatCurrency(amount, data.reportingCurrency);
  const fmtSigned = (amount: number) =>
    data.reportingCurrency === undefined
      ? fallbackSigned(amount)
      : `${amount < 0 ? "-" : "+"}${fmt(Math.abs(amount))}`;
  const round = (n: number) => Math.round(n);
  const cost = (n: number) => `(${fmt(round(n))})`;
  // With incomplete evidence the remainder may hold logged movements this view
  // could not place, so it must not be named as rounding or conversion only.
  const evidenceIncomplete =
    cash.evidence != null &&
    (cash.evidence.boundary !== "recorded" || cash.evidence.unconvertedMovements > 0);

  const showIncome = section === "all" || section === "income";
  const showCash = section === "all" || section === "cash";

  const body = (
    <>
      {section === "all" && (
        <p className="py-2 text-body-sm text-muted">
          What the turn actually booked. The Income statement below the estimate is a forecast for
          the next turn and can differ.
        </p>
      )}
      {section === "income" && (
        <p className="py-2 text-body-sm text-muted">
          Actual income and costs recorded when turn {data.turn} closed (per turn, recorded
          currency).
        </p>
      )}
      {section === "cash" && (
        <p className="py-2 text-body-sm text-muted">
          Reconciles opening cash from the previous close to turn {data.turn} close, including
          capital and financing flows outside the income statement.
        </p>
      )}
      {data.reportingCurrency === null && <AnchorUnitNote className="pb-2" />}
      <StatementTable>
        {showIncome && (
          <>
            <StatementGroup>Income, as recorded</StatementGroup>
            <StatementLine strong label="Revenue" amount={fmt(round(statement.revenue))} />
            <StatementLine
              indent
              label="Operating costs"
              amount={cost(statement.costs)}
              note={costChangeNote(statement.costs, statement.previousCosts)}
              title="Wages, upkeep and inputs for every sector. They rise when new capacity finishes and starts hiring."
            />
            {statement.costDrivers.map((driver) => (
              <StatementLine
                key={driver.category}
                indent
                label={describeCostDriver(driver, fmt)}
                amount={`${driver.after >= driver.before ? "+" : "-"}${fmt(round(Math.abs(driver.after - driver.before)))}`}
                title="A main reason operating costs moved, from the categories recorded for these two turns."
              />
            ))}
            {statement.costDriversUnrecorded && (
              <tr>
                <td colSpan={4} className="py-1 pl-4 text-body-sm text-muted">
                  Costs by type were not recorded for one of these turns, so only the total is
                  shown.
                </td>
              </tr>
            )}
            {statement.tax > 0 && <StatementLine indent label="Tax" amount={cost(statement.tax)} />}
            {statement.otherParts.map((part) => (
              <StatementLine
                key={part.key}
                indent
                label={part.label}
                amount={fmtSigned(round(part.amount))}
                amountClass={signTone(part.amount)}
              />
            ))}
            {round(statement.otherUnitemised) !== 0 && (
              <StatementLine
                indent
                label={statement.otherUnitemisedLabel}
                amount={fmtSigned(round(statement.otherUnitemised))}
                amountClass={signTone(statement.otherUnitemised)}
                title="What is left between the operating result after tax and the retained income the turn recorded, after the lines above. Revenue less costs, tax and dividends, plus the lines above and this one, equals retained income."
              />
            )}
            {statement.dividendPaid > 0 && (
              <StatementLine indent label="Dividends" amount={cost(statement.dividendPaid)} />
            )}
            <StatementLine
              strong
              label="Retained income"
              amount={fmtSigned(round(statement.retained))}
              amountClass={signTone(statement.retained)}
            />
          </>
        )}

        {showCash && (
          <>
            <StatementGroup>Cash, as recorded</StatementGroup>
            {cash.evidence &&
              (cash.evidence.boundary !== "recorded" ||
                cash.evidence.unconvertedMovements > 0 ||
                cash.before == null) && (
                <StatementGroup>
                  <span className="text-body-sm text-warning">
                    {cash.evidence.boundary !== "recorded" &&
                      "Snapshot timing is estimated for this comparison. "}
                    {cash.evidence.unconvertedMovements > 0 &&
                      `${cash.evidence.unconvertedMovements} cash movements could not be converted using the recorded currency basis. `}
                    {cash.before == null && "No comparable opening cash snapshot is available. "}
                    Remaining differences are unreconciled, not proof of missing money.
                  </span>
                </StatementGroup>
              )}
            {cash.before != null && (
              <StatementLine
                label="Cash at the previous recorded close"
                amount={fmt(round(cash.before))}
              />
            )}
            <StatementLine
              indent
              label="Retained income"
              amount={fmtSigned(round(cash.retained))}
              amountClass={signTone(cash.retained)}
            />
            {cash.lines.map((line) => (
              <StatementLine
                key={line.key}
                indent
                label={
                  line.key === "construction" || line.key === "construction_fx_fee"
                    ? t(line.key)
                    : line.label
                }
                amount={fmtSigned(round(line.amount))}
                amountClass={signTone(line.amount)}
                title="Cash that moved outside the income statement."
              />
            ))}
            {cash.unitemised != null && round(cash.unitemised) !== 0 && (
              <StatementLine
                indent
                label={
                  evidenceIncomplete
                    ? "Cash change not reconciled by this view"
                    : cash.unitemisedLabel
                }
                amount={fmtSigned(round(cash.unitemised))}
                amountClass={signTone(cash.unitemised)}
                title={
                  evidenceIncomplete
                    ? "Difference remaining after the recorded earnings and cash movements shown here. Inventory, accruals or incomplete evidence can also cause a difference."
                    : cash.unitemisedNote
                }
              />
            )}
            <StatementLine
              strong
              label="Cash at this recorded close"
              amount={fmt(round(cash.after))}
              note={
                cash.change != null ? `${fmtSigned(round(cash.change))} on the turn` : undefined
              }
            />
            {cash.now != null && (
              <StatementLine
                label="Cash now, after later movements"
                amount={fmt(round(cash.now))}
                title="Spending or income since the turn was recorded, such as a research unlock bought after it, appears in the next turn's walk."
              />
            )}
          </>
        )}
      </StatementTable>
    </>
  );

  if (bare) return body;

  const title =
    section === "cash" ? `Cash flow bridge, turn ${data.turn}` : `Turn ${data.turn}, recorded`;

  return (
    <DenseSection
      title={title}
      meta={data.reportingCurrency === null ? "per turn, in ₳" : "per turn, local currency"}
      actions={actions}
    >
      {body}
    </DenseSection>
  );
}

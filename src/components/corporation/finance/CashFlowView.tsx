"use client";

import type { ReactNode } from "react";
import { AnchorUnitNote } from "@/components/currency/AnchorUnit";
import { buildCashFlowBridge } from "@/lib/corporations/rules/cashFlowBridge";
import type {
  CashFlowLine,
  LastTurnReconciliation,
} from "@/lib/corporations/rules/lastTurnReconciliation";
import { formatCount } from "@/lib/ui/numbers";
import { formatCurrency } from "@/lib/utils/formattersCore";
import { DenseSection, KVList, KVRow, signTone } from "../dense/DenseKit";

export interface CashFlowViewProps {
  data: LastTurnReconciliation;
  fmt: (amount: number) => string;
  fmtSigned: (amount: number) => string;
  actions?: ReactNode;
  arrearsPanel?: ReactNode;
}

/**
 * Structured statement of cash flows for the latest recorded turn, paired with
 * a right-hand Cash position summary card that reconciles opening cash,
 * recorded close, and any later mid-turn cash movements to live cash.
 */
export function CashFlowView({
  data,
  fmt: fallbackFormat,
  fmtSigned: fallbackSigned,
  actions,
  arrearsPanel,
}: CashFlowViewProps) {
  const bridge = buildCashFlowBridge(data);
  const { cash } = data;

  const fmt = (amount: number) =>
    data.reportingCurrency === undefined
      ? fallbackFormat(amount)
      : data.reportingCurrency === null
        ? `₳${formatCount(Math.round(amount))}`
        : formatCurrency(amount, data.reportingCurrency);
  const fmtSigned = (amount: number) =>
    data.reportingCurrency === undefined
      ? fallbackSigned(amount)
      : `${amount < 0 ? "-" : "+"}${fmt(Math.abs(amount))}`;

  const hasEvidenceWarning =
    cash.evidence != null &&
    (cash.evidence.boundary !== "recorded" ||
      cash.evidence.unconvertedMovements > 0 ||
      cash.before == null);

  return (
    <div className="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <DenseSection
        title={`Cash flow, turn ${bridge.turn}`}
        meta={data.reportingCurrency === null ? "per turn, in ₳" : "per turn, local currency"}
        actions={actions}
      >
        <p className="py-2 text-body-sm text-muted">
          Cash generated from operations, capital spending, and financing during turn {bridge.turn}.
        </p>
        {data.reportingCurrency === null && <AnchorUnitNote className="pb-2" />}
        {hasEvidenceWarning && cash.evidence && (
          <p className="mb-2 rounded border border-warning/30 bg-warning/5 px-3 py-1.5 text-body-sm text-warning">
            {cash.evidence.boundary !== "recorded" &&
              "Snapshot timing is estimated for this comparison. "}
            {cash.evidence.unconvertedMovements > 0 &&
              `${cash.evidence.unconvertedMovements} cash movements could not be converted using the recorded currency basis. `}
            {cash.before == null && "No comparable opening cash snapshot is available. "}
            Remaining differences are unreconciled, not proof of missing money.
          </p>
        )}

        <table className="w-full border-collapse">
          <tbody>
            {bridge.openingCash != null && (
              <CashRow
                label="Cash at the previous recorded close"
                amount={fmt(bridge.openingCash)}
                strong
              />
            )}

            <CashGroup>Operating activities</CashGroup>
            {bridge.operatingLines.map((line) => (
              <CashLineRow key={line.key} line={line} fmtSigned={fmtSigned} />
            ))}
            {bridge.operatingLines.length > 1 && (
              <CashRow
                label="Net operating cash"
                amount={fmtSigned(bridge.operatingTotal)}
                amountClass={signTone(bridge.operatingTotal)}
                strong
              />
            )}

            {bridge.investingLines.length > 0 && (
              <>
                <CashGroup>Investing activities</CashGroup>
                {bridge.investingLines.map((line) => (
                  <CashLineRow key={line.key} line={line} fmtSigned={fmtSigned} />
                ))}
                {bridge.investingLines.length > 1 && (
                  <CashRow
                    label="Net investing cash"
                    amount={fmtSigned(bridge.investingTotal)}
                    amountClass={signTone(bridge.investingTotal)}
                    strong
                  />
                )}
              </>
            )}

            {bridge.financingLines.length > 0 && (
              <>
                <CashGroup>Financing activities</CashGroup>
                {bridge.financingLines.map((line) => (
                  <CashLineRow key={line.key} line={line} fmtSigned={fmtSigned} />
                ))}
                {bridge.financingLines.length > 1 && (
                  <CashRow
                    label="Net financing cash"
                    amount={fmtSigned(bridge.financingTotal)}
                    amountClass={signTone(bridge.financingTotal)}
                    strong
                  />
                )}
              </>
            )}

            {bridge.unitemised && (
              <>
                <CashGroup>Adjustments</CashGroup>
                <CashRow
                  indent
                  label={bridge.unitemised.label}
                  amount={fmtSigned(bridge.unitemised.amount)}
                  amountClass={signTone(bridge.unitemised.amount)}
                  title={bridge.unitemised.note}
                />
              </>
            )}

            {bridge.netTurnChange != null && (
              <CashRow
                label={`Net change in cash (turn ${bridge.turn})`}
                amount={fmtSigned(bridge.netTurnChange)}
                amountClass={signTone(bridge.netTurnChange)}
                strong
                divider
              />
            )}
            <CashRow
              label="Cash at this recorded close"
              amount={fmt(bridge.closingCash)}
              strong
              divider={bridge.netTurnChange == null}
            />
          </tbody>
        </table>
      </DenseSection>

      <aside className="min-w-0 space-y-6">
        <DenseSection title="Cash position" meta={`turn ${bridge.turn}`}>
          <KVList>
            {bridge.openingCash != null && (
              <KVRow label="Opening cash" value={fmt(bridge.openingCash)} />
            )}
            <KVRow
              label="Operating"
              value={
                <span className={signTone(bridge.operatingTotal)}>
                  {fmtSigned(bridge.operatingTotal)}
                </span>
              }
            />
            {bridge.investingLines.length > 0 && (
              <KVRow
                label="Investing"
                value={
                  <span className={signTone(bridge.investingTotal)}>
                    {fmtSigned(bridge.investingTotal)}
                  </span>
                }
              />
            )}
            {bridge.financingLines.length > 0 && (
              <KVRow
                label="Financing"
                value={
                  <span className={signTone(bridge.financingTotal)}>
                    {fmtSigned(bridge.financingTotal)}
                  </span>
                }
              />
            )}
            {bridge.netTurnChange != null && (
              <KVRow
                label={`Net change (T${bridge.turn})`}
                value={
                  <span className={signTone(bridge.netTurnChange)}>
                    {fmtSigned(bridge.netTurnChange)}
                  </span>
                }
              />
            )}
            <KVRow label={`Closing cash (T${bridge.turn})`} value={fmt(bridge.closingCash)} lead />
            {bridge.liveCashNow != null && bridge.sinceCloseDelta != null && (
              <>
                <KVRow
                  label={`Since turn ${bridge.turn} close`}
                  value={
                    <span className={signTone(bridge.sinceCloseDelta)}>
                      {fmtSigned(bridge.sinceCloseDelta)}
                    </span>
                  }
                  title="Mid-turn spending or income since the turn closed, such as new capacity builds or research unlocks. These appear in the next turn's cash flow statement."
                />
                <KVRow label="Live cash now" value={fmt(bridge.liveCashNow)} lead />
              </>
            )}
          </KVList>
        </DenseSection>
        {arrearsPanel}
      </aside>
    </div>
  );
}

function CashGroup({ children }: { children: ReactNode }) {
  return (
    <tr>
      <td
        colSpan={2}
        className="pb-1 pt-3 text-body-sm font-semibold uppercase tracking-[0.06em] text-muted"
      >
        {children}
      </td>
    </tr>
  );
}

function CashLineRow({
  line,
  fmtSigned,
}: {
  line: CashFlowLine;
  fmtSigned: (amount: number) => string;
}) {
  return (
    <CashRow
      indent
      label={line.label}
      amount={fmtSigned(line.amount)}
      amountClass={signTone(line.amount)}
      title={line.key === "retained" ? undefined : "Cash that moved outside the income statement."}
    />
  );
}

function CashRow({
  label,
  amount,
  amountClass = "text-foreground",
  indent = false,
  strong = false,
  divider = false,
  title,
}: {
  label: string;
  amount: string;
  amountClass?: string;
  indent?: boolean;
  strong?: boolean;
  divider?: boolean;
  title?: string;
}) {
  return (
    <tr
      className={`${strong ? "font-semibold" : ""} ${divider ? "border-t-2 border-card-border" : ""}`.trim()}
      title={title}
    >
      <td
        className={`border-b border-card-border/60 py-1.5 pr-4 text-body-sm ${
          indent ? "pl-4 text-muted" : "text-foreground"
        }`}
      >
        {label}
      </td>
      <td
        className={`whitespace-nowrap border-b border-card-border/60 py-1.5 text-right font-mono text-body-sm tabular-nums ${amountClass}`}
      >
        {amount}
      </td>
    </tr>
  );
}

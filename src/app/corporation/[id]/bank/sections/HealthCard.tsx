"use client";

import { Tooltip } from "@/components/ui/Tooltip";
import { useTranslations } from "next-intl";
import { formatBankMoney } from "@/components/banking/formatBankMoney";
import {
  assessCapital,
  capitalShortfall,
  RECAP_GRACE_TURNS,
} from "@/lib/banking/rules/capitalAdequacy";
import { INSOLVENCY_CURE_TURNS } from "@/lib/banking/rules/solvency";
import { borrowingsFromCharter } from "@/lib/banking/rules/balanceSheet";
import type { ConsolePayload } from "../types";
import { charterLabel, turnsToHours } from "../lib/helpers";

/** English ordinal for the panic-turn copy ("3rd", not "3th"). */
export function panicTurnOrdinal(turns: number): string {
  if (turns === 1) return "first";
  const n = Math.trunc(Math.abs(turns));
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/**
 * Plain-language read on the confidence band. The band alone is a colour with
 * no stated consequence, which is the thing a CEO actually needs to know.
 */
function bandMeaning(
  band: "green" | "amber" | "red" | null,
  panicTurns: number
): { tone: "success" | "warning" | "error" | "default"; headline: string; detail: string } {
  if (panicTurns > 0) {
    return {
      tone: "error",
      headline: "Depositors are running",
      detail: `A bank run is in its ${panicTurnOrdinal(panicTurns)} turn. Withdrawals are elevated and reserves drain fastest now. Raise the deposit rate, sell assets, or draw the discount window.`,
    };
  }
  if (band === "red") {
    return {
      tone: "error",
      headline: "Depositors are losing confidence",
      detail:
        "One more bad turn can start a run. Hold more reserves, cut risk, and consider a better deposit rate before it tips.",
    };
  }
  if (band === "amber") {
    return {
      tone: "warning",
      headline: "Confidence is slipping",
      detail:
        "Depositors are watching. Arrears in the loan book and a thin reserve buffer are the usual causes.",
    };
  }
  if (band === "green") {
    return {
      tone: "success",
      headline: "Depositors are comfortable",
      detail: "Nothing here needs attention today.",
    };
  }
  return {
    tone: "default",
    headline: "No confidence reading yet",
    detail: "A band appears once the bank has traded for a turn.",
  };
}

const BAND_TEXT: Record<"green" | "amber" | "red", { label: string; tone: string }> = {
  green: { label: "Stable", tone: "text-success" },
  amber: { label: "Watch", tone: "text-warning" },
  red: { label: "At risk", tone: "text-error" },
};

const TONE_TEXT: Record<"success" | "warning" | "error" | "default", string> = {
  success: "text-success",
  warning: "text-warning",
  error: "text-error",
  default: "text-foreground",
};

export function HealthCard({
  data,
  onPostCapital,
}: {
  data: ConsolePayload;
  onPostCapital?: () => void;
}) {
  const t = useTranslations("corporations.bankConsole");
  const charter = data.charter!;
  const capital = assessCapital({
    cashReserves: charter.cashReserves,
    sovereignTreasuryMarkValue: charter.sovereignTreasuryMarkValue,
    totalLoans: charter.totalLoans,
    borrowings: borrowingsFromCharter(charter),
    propBookMarkValue: charter.propBookMarkValue,
  });
  const shortfall = capitalShortfall(capital);
  const meaning = bandMeaning(charter.warningBand, charter.panicTurns);
  const requiredReserves = charter.requiredReserves;
  const reserveGap = charter.cashReserves - requiredReserves;
  const arrears = data.loans.filter((l) => l.status === "arrears" || l.status === "defaulted");
  const arrearsValue = arrears.reduce((sum, l) => sum + l.outstanding, 0);

  const insolventSince =
    typeof charter.insolventSinceTurn === "number" ? charter.insolventSinceTurn : null;
  const undercapSince =
    typeof charter.undercapitalizedSinceTurn === "number"
      ? charter.undercapitalizedSinceTurn
      : null;
  const insolventDeadline = insolventSince != null ? insolventSince + INSOLVENCY_CURE_TURNS : null;
  const insolventTurnsLeft =
    insolventDeadline != null ? Math.max(0, insolventDeadline - data.currentTurn) : null;
  const undercapDeadline = undercapSince != null ? undercapSince + RECAP_GRACE_TURNS : null;
  const undercapTurnsLeft =
    undercapDeadline != null ? Math.max(0, undercapDeadline - data.currentTurn) : null;

  // Plain words with the threshold named: "Capital 9.1%, above the 8% minimum"
  // rather than "capital standing: adequate".
  const standingLine =
    capital.standing === "undercapitalized"
      ? `below the 8% minimum`
      : capital.standing === "stressed"
        ? `above the 8% minimum, failing the shock scenario`
        : `above the 8% minimum`;
  // NPC deposits are cash in the vault; player savings pointed at the bank are
  // pointers, not cash. The reserve line names both so the denominator reads
  // honestly wherever it appears.
  const npcCash = Math.max(0, charter.npcDeposits);
  const pointerShare = Math.max(0, charter.pointerDeposits ?? 0);
  const reserveSub =
    `cash ${formatBankMoney(npcCash, charter.currency)} NPC` +
    (pointerShare > 0
      ? `, ${formatBankMoney(pointerShare, charter.currency)} player pointers (not cash, not in reserves)`
      : "");
  const band = charter.warningBand ? BAND_TEXT[charter.warningBand] : null;
  const confidence =
    typeof charter.confidence === "number" && Number.isFinite(charter.confidence)
      ? `${(charter.confidence * 100).toFixed(0)}%`
      : null;

  return (
    <section className="min-w-0 space-y-2.5">
      {insolventDeadline != null && insolventTurnsLeft != null && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-error/40 border-l-4 border-l-error bg-error/5 px-4 py-3 text-body-sm"
        >
          <div className="min-w-0">
            <p className="font-semibold text-error">
              Insolvency cure countdown: {turnsToHours(insolventTurnsLeft)} left (deadline T
              {insolventDeadline})
            </p>
            <p className="mt-0.5 text-muted">
              Post capital before T{insolventDeadline} to close the balance-sheet deficit, or the
              charter will be closed.
            </p>
          </div>
          {onPostCapital && (
            <button
              type="button"
              onClick={onPostCapital}
              className="shrink-0 rounded-md bg-primary px-3 py-1.5 text-body-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
            >
              Post capital
            </button>
          )}
        </div>
      )}
      {insolventDeadline == null && undercapDeadline != null && undercapTurnsLeft != null && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 border-l-4 border-l-warning bg-warning/5 px-4 py-3 text-body-sm"
        >
          <div className="min-w-0">
            <p className="font-semibold text-warning">
              Recapitalization deadline: {turnsToHours(undercapTurnsLeft)} left (deadline T
              {undercapDeadline})
            </p>
            <p className="mt-0.5 text-muted">
              Capital fell below the 8% minimum. Post capital before T{undercapDeadline} to stay
              compliant.
            </p>
          </div>
          {onPostCapital && (
            <button
              type="button"
              onClick={onPostCapital}
              className="shrink-0 rounded-md border border-card-border bg-card px-3 py-1.5 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated"
            >
              Post capital
            </button>
          )}
        </div>
      )}
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-card-border pb-1.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <h2 className={`text-body font-semibold ${TONE_TEXT[meaning.tone]}`}>
            {meaning.headline}
          </h2>
          <span className="text-body-sm text-muted">
            {t("eyebrow.monitor")}, {charterLabel(charter.type)} charter in {charter.currency}
          </span>
        </div>
        <span className="text-body-sm text-muted">
          Confidence{" "}
          {band ? (
            <span className={`font-medium ${band.tone}`}>
              {band.label}
              {confidence ? <span className="font-mono"> {confidence}</span> : null}
            </span>
          ) : (
            <span className="text-foreground">unknown</span>
          )}
        </span>
      </div>
      <p className="max-w-3xl py-1.5 text-body-sm text-muted">{meaning.detail}</p>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 pt-1 sm:grid-cols-3">
        <HealthStat
          label="Capital"
          value={
            capital.riskAssetsAnchor > 0 ? `${(capital.capitalRatio * 100).toFixed(1)}%` : "No risk"
          }
          sub={capital.riskAssetsAnchor > 0 ? standingLine : undefined}
          tone={
            capital.standing === "undercapitalized"
              ? "error"
              : capital.standing === "stressed"
                ? "warning"
                : "success"
          }
          tooltip={
            capital.standing === "undercapitalized"
              ? t("tooltips.capitalUndercapitalized", {
                  amount: formatBankMoney(shortfall, charter.currency),
                })
              : capital.standing === "stressed"
                ? t("tooltips.capitalStressed")
                : t("tooltips.capitalAdequate")
          }
        />
        <HealthStat
          label="Reserves"
          // ring-fenced cash: same quantity the surplus/shortfall tooltip is measured from, so headline and subline stay consistent.
          value={formatBankMoney(charter.cashReserves, charter.currency)}
          sub={reserveSub}
          tone={reserveGap == null ? "default" : reserveGap < 0 ? "error" : "success"}
          tooltip={
            requiredReserves == null
              ? t("tooltips.noReserveRequirement")
              : reserveGap != null && reserveGap < 0
                ? t("tooltips.reserveShortfall", {
                    amount: formatBankMoney(Math.abs(reserveGap), charter.currency),
                  })
                : t("tooltips.reserveSurplus", {
                    amount: formatBankMoney(reserveGap ?? 0, charter.currency),
                  })
          }
        />
        <HealthStat
          label="Bad loans"
          value={arrears.length === 0 ? "None" : String(arrears.length)}
          tone={arrears.length === 0 ? "success" : "warning"}
          tooltip={
            arrears.length === 0
              ? t("tooltips.noBadLoans")
              : t("tooltips.badLoans", {
                  amount: formatBankMoney(arrearsValue, charter.currency),
                })
          }
        />
      </dl>
      {data.corporation.liquidCapital < 0 && (
        <p className="text-body-sm text-muted">
          Bank cash reserves are ring-fenced from corporate liquid capital. Negative parent-company
          cash does not directly drain the bank vault.
        </p>
      )}
    </section>
  );
}

function HealthStat({
  label,
  value,
  sub,
  tooltip,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tooltip: string;
  tone: "success" | "warning" | "error" | "default";
}) {
  const t = useTranslations("corporations.bankConsole");
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1 text-body-sm text-muted">
        {label}
        <Tooltip content={tooltip} label={t("about", { label })} />
      </dt>
      <dd className={`mt-0.5 font-mono text-body font-medium tabular-nums ${TONE_TEXT[tone]}`}>
        {value}
      </dd>
      {sub && <dd className="mt-0.5 text-body-sm text-muted">{sub}</dd>}
    </div>
  );
}

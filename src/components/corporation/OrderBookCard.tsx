"use client";

import { useCurrency } from "@/contexts/CurrencyContext";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { formatCount } from "@/lib/ui/numbers";
import type { CorporationContractView } from "./CorporationPageTypes";
import { SmallButton } from "./dense/DenseKit";

const STATUS_LABEL: Record<string, string> = {
  pending: "Offered",
  active: "Active",
  complete: "Complete",
  cancelled: "Terminated",
  declined: "Declined",
};

/** Status reads as a stamp on the card, so it needs a border as well as a colour. */
const STATUS_PILL: Record<string, string> = {
  pending: "border-warning/40 text-warning",
  active: "border-success/40 text-success",
  complete: "border-card-border text-muted",
  cancelled: "border-error/40 text-error",
  declined: "border-card-border text-muted",
};

/** A small plant can deliver well under one lot a turn; show the fraction, not a flat zero. */
function formatRate(n: number): string {
  if (n <= 0) return "0";
  if (n >= 10) return Math.round(n).toLocaleString("en-US");
  if (n >= 1) return n.toFixed(1);
  return n.toFixed(2);
}

/**
 * Positions along the delivery window, as percentages of the span the order covers.
 * The span runs from signing to whichever is furthest out: the deadline, the projected
 * finish, or today, so a marker never renders outside the track.
 */
function schedule(
  order: CorporationContractView,
  currentTurn: number | undefined
): { start: number; due: number | null; finish: number | null; at: (turn: number) => number } {
  const start = order.awardedTurn;
  const due = order.dueTurn ?? null;
  const finish = order.completedTurn ?? order.deadlineForecast?.projectedTurn ?? null;
  const end = Math.max(
    start + 1,
    due ?? start,
    finish ?? start,
    currentTurn != null && Number.isFinite(currentTurn) ? currentTurn : start
  );
  const span = Math.max(1, end - start);
  const at = (turn: number) => Math.min(100, Math.max(0, ((turn - start) / span) * 100));
  return { start, due, finish, at };
}

/**
 * One order as a schedule rather than a table row.
 *
 * A CEO's question is not "what are the columns" but "will this land late, and what does
 * that cost". So the deadline, the finish the current output projects and the fee at risk
 * are the headline figures, drawn on a track so the gap between "due" and "finish" is
 * visible before it is read.
 */
export function OrderBookCard({
  order,
  isCeo,
  busy,
  currentTurn,
  onAccept,
  onDecline,
  onFactories,
}: {
  order: CorporationContractView;
  isCeo: boolean;
  busy: boolean;
  /** Lets the track place today; absent payloads simply omit the tick. */
  currentTurn?: number;
  onAccept?: () => void;
  onDecline?: () => void;
  onFactories?: (assignedFactories: number) => void;
}) {
  const { formatAmount } = useCurrency();
  const forecast = order.deadlineForecast;
  const live = order.status === "active" || order.status === "pending";
  const pending = order.status === "pending";
  const late = live && forecast != null && forecast.lateTurns > 0;
  const noOutput = live && order.projectedLotsPerTurn <= 0;
  const remaining = Math.max(0, order.lotsOrdered - order.lotsDelivered);
  const pct =
    order.lotsOrdered > 0 ? Math.min(100, (order.lotsDelivered / order.lotsOrdered) * 100) : 0;
  const margin =
    order.unitProductionCost != null ? order.pricePerLot - order.unitProductionCost : null;
  const showLines = isCeo && (order.status === "active" || order.status === "pending");
  const s = schedule(order, currentTurn);
  const nowPct = currentTurn != null && Number.isFinite(currentTurn) ? s.at(currentTurn) : null;
  const finishTone = late ? "text-warning" : noOutput ? "text-error" : "text-success";

  const notes: { text: string; tone: string }[] = [];
  if (order.lotsBuiltNotDelivered > 0 || order.partialLot > 0) {
    notes.push({
      text: `${order.lotsBuiltNotDelivered.toLocaleString("en-US")} built and waiting${
        order.partialLot > 0 ? `, ${(order.partialLot * 100).toFixed(0)}% of another` : ""
      }.`,
      tone: "text-warning",
    });
  }
  if (order.unitProductionCost == null) {
    notes.push({ text: "Build cost unknown: the certified plant is gone.", tone: "text-muted" });
  }
  if (order.encumberedAmount > 0) {
    notes.push({
      text: `${formatAmount(order.encumberedAmount)} committed by the buyer.`,
      tone: "text-muted",
    });
  }
  if (order.carryReasonText) notes.push({ text: order.carryReasonText, tone: "text-warning" });
  if (order.selfDealing) {
    notes.push({
      text: `Declared interest: ${order.selfDealing.ministerName ?? "the awarding minister"} ${
        order.selfDealing.basis === "owner"
          ? "owns this corporation"
          : `holds ${(order.selfDealing.stakeShare * 100).toFixed(1)}% of it`
      }. This award is on the public record.`,
      tone: "text-error",
    });
  }
  if (order.termination) {
    notes.push({
      text:
        order.termination.basis === "withdrawal"
          ? `Offer withdrawn by ${order.termination.ministerName ?? "the minister"} before you answered it.`
          : order.termination.basis === "cause"
            ? `Terminated for cause on ${order.termination.lotsCancelled.toLocaleString("en-US")} undelivered lots. The plant had stopped delivering, so no break fee was owed.`
            : `Terminated by ${order.termination.ministerName ?? "the minister"} on ${order.termination.lotsCancelled.toLocaleString("en-US")} undelivered lots. You were paid ${formatAmount(order.termination.fee)} in break fees.`,
      tone: "text-warning",
    });
  }
  if (order.status === "complete" && order.dueTurn != null && order.completedTurn != null) {
    const daysLate = Math.max(0, order.completedTurn - order.dueTurn);
    notes.push({
      text:
        daysLate > 0
          ? `Delivered turn ${order.completedTurn}, ${daysLate} ${daysLate === 1 ? "turn" : "turns"} past the turn ${order.dueTurn} deadline. The ${formatAmount(order.lateFee ?? 0)} late fee was ${order.lateFeePaid ? "charged" : "not collected"}.`
          : `Delivered turn ${order.completedTurn}, inside the turn ${order.dueTurn} deadline.`,
      tone: daysLate > 0 ? "text-warning" : "text-muted",
    });
  }
  if (!live && order.status !== "complete" && (order.lateFee ?? 0) > 0) {
    notes.push({
      text: `${formatAmount(order.lateFee ?? 0)} in late fees was ${order.lateFeePaid ? "charged" : "not collected"} before this order closed.`,
      tone: "text-warning",
    });
  }
  if (live && order.carryReason === "retooled_off_component" && (order.lateFee ?? 0) > 0) {
    notes.push({
      text: `${formatAmount(order.lateFee ?? 0)} in late fees ${order.lateFeePaid ? "has been charged" : "is owed"} because this plant switched off ${order.component} past the deadline.`,
      tone: "text-warning",
    });
  }
  if (live && order.dueTurn != null) {
    if (forecast == null) {
      notes.push({ text: `Due turn ${order.dueTurn}.`, tone: "text-muted" });
    } else if (forecast.projectedTurn == null) {
      notes.push({
        text:
          order.carryReason === "retooled_off_component"
            ? `Due turn ${order.dueTurn}, and this plant is no longer building ${order.component}, so the order will not finish until it switches back.`
            : `Due turn ${order.dueTurn}, but the plant is producing nothing, so the order will not finish by it.`,
        tone: "text-error",
      });
    } else if (pending) {
      notes.push({
        text: `At ${formatRate(order.projectedLotsPerTurn)} lots a turn this would finish turn ${forecast.projectedTurn}${
          forecast.lateTurns > 0
            ? `, ${forecast.lateTurns} late, which would cost ${formatAmount(forecast.lateFee)} in late fees`
            : ", before the deadline"
        }.`,
        tone: forecast.lateTurns > 0 ? "text-warning" : "text-muted",
      });
    } else if (forecast.lateTurns > 0) {
      notes.push({
        text: `At ${formatRate(order.projectedLotsPerTurn)} lots a turn this finishes turn ${forecast.projectedTurn}, ${forecast.lateTurns} late, costing ${formatAmount(forecast.lateFee)} in late fees.`,
        tone: "text-warning",
      });
    } else {
      notes.push({
        text: `At ${formatRate(order.projectedLotsPerTurn)} lots a turn this finishes turn ${forecast.projectedTurn}, before the deadline.`,
        tone: "text-muted",
      });
    }
  }
  if (pending && noOutput) {
    notes.push({
      text: "This plant is currently producing nothing, so accepting would not start deliveries until its output recovers.",
      tone: "text-error",
    });
  }
  if (pending) {
    notes.push({
      text: isCeo ? "Awaiting your answer." : "Awaiting the CEO's answer.",
      tone: "text-muted",
    });
  }
  if (
    order.status === "active" &&
    order.projectedLotsPerTurn === 0 &&
    order.carryReason !== "retooled_off_component"
  ) {
    notes.push({
      text: `Delivering nothing. This plant is either re-tooled off ${order.component} or producing no output, and the order will not advance until that changes.`,
      tone: "text-error",
    });
  }

  const figure = (label: string, value: string, hint?: string, tone = "text-foreground") => (
    <div className="min-w-0">
      <dt className="text-body-sm text-muted">{label}</dt>
      <dd className={`mt-0.5 font-mono text-body font-semibold tabular-nums ${tone}`}>{value}</dd>
      {hint != null && <p className="mt-0.5 text-body-sm text-muted">{hint}</p>}
    </div>
  );

  const money = (label: string, value: string, title?: string) => (
    <div className="min-w-0" title={title}>
      <dt className="text-body-sm text-muted">{label}</dt>
      <dd className="mt-0.5 font-mono text-body-sm tabular-nums text-foreground">{value}</dd>
    </div>
  );

  return (
    <article
      className={`overflow-hidden rounded-xl border transition-colors ${
        late
          ? "border-warning/40 bg-warning/[0.04]"
          : noOutput
            ? "border-error/30 bg-error/[0.02]"
            : "border-card-border bg-card"
      }`}
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border/70 px-4 py-2.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          <h3 className="truncate text-body-lg font-semibold text-foreground">
            {order.countryId} · {order.component}
          </h3>
          <span className="rounded-full border border-card-border px-2 py-0.5 text-body-sm text-muted">
            {order.plantLabel}
          </span>
          {order.gradeCeiling != null && (
            <span className="text-body-sm text-muted">grade {order.gradeCeiling}</span>
          )}
        </div>
        <span
          className={`rounded-full border px-2 py-0.5 text-body-sm ${
            STATUS_PILL[order.status] ?? "border-card-border text-muted"
          }`}
        >
          {STATUS_LABEL[order.status] ?? order.status}
        </span>
      </header>

      <div className="space-y-3 px-4 py-3">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          {figure(
            "Deadline",
            order.dueTurn != null ? `Turn ${order.dueTurn}` : "None",
            order.dueTurn != null
              ? order.deliveryWindowTurns != null
                ? `${order.deliveryWindowTurns} turns from signing`
                : "a fixed date on this order"
              : "this order carries no deadline"
          )}
          {figure(
            "Projected finish",
            noOutput
              ? order.carryReason === "retooled_off_component"
                ? "Wrong product"
                : "No output"
              : forecast?.projectedTurn != null
                ? `Turn ${forecast.projectedTurn}`
                : order.completedTurn != null
                  ? `Turn ${order.completedTurn}`
                  : "Unknown",
            noOutput
              ? order.carryReason === "retooled_off_component"
                ? "plant switched lines"
                : "the plant is delivering nothing"
              : late
                ? `${forecast?.lateTurns} ${forecast?.lateTurns === 1 ? "turn" : "turns"} late`
                : forecast != null && forecast.projectedTurn != null
                  ? "at current output"
                  : undefined,
            noOutput ? "text-error" : finishTone
          )}
          {figure(
            "Late fee at risk",
            live && late && forecast != null
              ? formatAmount(forecast.lateFee)
              : live && (order.lateFee ?? 0) > 0
                ? formatAmount(order.lateFee ?? 0)
                : "None",
            live && late
              ? "if the current output holds"
              : live && (order.lateFee ?? 0) > 0
                ? order.lateFeePaid
                  ? "charged while stalled"
                  : "owed while stalled"
                : live && noOutput
                  ? order.carryReason === "retooled_off_component"
                    ? "accrues past the deadline"
                    : "the fee is settled on delivery"
                  : pending
                    ? "outside the deadline"
                    : "not late",
            live && (late || (order.lateFee ?? 0) > 0) ? "text-warning" : "text-foreground"
          )}
        </dl>

        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-body-sm">
            <span className="text-muted">
              {formatCount(order.lotsDelivered)} of {formatCount(order.lotsOrdered)} lots delivered
            </span>
            <span className="font-mono tabular-nums text-foreground">
              {formatRate(order.projectedLotsPerTurn)}/turn
              {remaining > 0 && ` · ${formatCount(remaining)} outstanding`}
            </span>
          </div>
          <div
            className="mt-1 h-1.5 overflow-hidden rounded-full bg-card-border/70"
            role="img"
            aria-label={`${Math.round(pct)}% delivered`}
          >
            <div className="h-full rounded-full bg-success" style={{ width: `${pct}%` }} />
          </div>
        </div>

        {order.dueTurn != null && (
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-body-sm text-muted">
              <span>Delivery schedule</span>
              {nowPct != null && (
                <span className="font-mono tabular-nums">now turn {currentTurn}</span>
              )}
            </div>
            <div
              className="relative mt-1 h-6"
              role="img"
              aria-label={`Signed turn ${s.start}. Due turn ${s.due}${
                forecast?.projectedTurn != null
                  ? `. Projected finish turn ${forecast.projectedTurn}`
                  : ""
              }.`}
            >
              <div className="absolute inset-x-0 top-2.5 h-2 rounded-full bg-card-border/50" />
              {late && (
                <div
                  className="absolute top-2.5 h-2 rounded-r-full bg-warning/25"
                  style={{ left: `${s.at(s.due as number)}%`, right: 0 }}
                />
              )}
              <div
                className="absolute top-1.5 h-4 w-px bg-foreground/50"
                style={{ left: `${s.at(s.due as number)}%` }}
                title={`Due turn ${s.due}`}
              />
              {nowPct != null && (
                <div
                  className="absolute top-1 h-5 border-l border-dashed border-primary/70"
                  style={{ left: `${nowPct}%` }}
                  title={currentTurn != null ? `Current turn ${currentTurn}` : undefined}
                />
              )}
              {s.finish != null && (
                <div
                  className={`absolute top-1.5 h-4 w-4 -translate-x-1/2 rounded-full border-2 border-card ${
                    late ? "bg-warning" : "bg-success"
                  }`}
                  style={{ left: `${s.at(s.finish)}%` }}
                  title={`Projected finish turn ${s.finish}`}
                />
              )}
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-body-sm text-muted">
              <span>Signed turn {s.start}</span>
              <span>Due turn {s.due}</span>
              {s.finish != null && (
                <span className={`font-mono tabular-nums ${finishTone}`}>
                  {order.completedTurn != null ? "Delivered" : "Finish"} turn {s.finish}
                </span>
              )}
            </div>
          </div>
        )}

        {notes.length > 0 && (
          <ul className="space-y-1 border-t border-card-border/70 pt-2">
            {notes.map((note) => (
              <li key={note.text} className={`text-body-sm ${note.tone}`}>
                {note.text}
              </li>
            ))}
          </ul>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-card-border/70 px-4 py-2 sm:grid-cols-3 lg:grid-cols-6">
        {money("Per lot", formatAmount(order.pricePerLot))}
        {money(
          "Earned",
          formatAmount(order.earned),
          "Revenue so far: lots delivered x the struck price"
        )}
        {money(
          "Margin",
          margin == null ? "n/a" : formatAmount(margin),
          order.unitProductionCost != null
            ? `Costs ${formatAmount(order.unitProductionCost)} per lot to build`
            : undefined
        )}
        {money("Paid", formatAmount(order.amountPaid))}
        {money("Build cost", formatAmount(order.productionCostPaid))}
        {money("Committed", formatAmount(order.encumberedAmount))}
      </dl>

      {showLines && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-card-border/70 px-4 py-2 text-muted">
          <span className="text-body-sm">Production lines</span>
          <span className={PILL_TRACK}>
            {Array.from({ length: order.totalFactories }, (_, i) => i + 1).map((n) => (
              <button
                key={n}
                type="button"
                disabled={busy || n === order.assignedFactories}
                onClick={() => onFactories?.(n)}
                aria-pressed={n === order.assignedFactories}
                className={`inline-flex h-6 min-w-6 items-center justify-center px-1.5 font-mono text-body-sm disabled:opacity-60 ${pillClass(
                  n === order.assignedFactories
                )}`}
              >
                {n}
              </button>
            ))}
          </span>
          <span className="text-body-sm">
            of {order.totalFactories} lines at {order.plantLabel}. More lines use more of this
            plant; they do not add plants, and the price per lot does not change.
          </span>
        </div>
      )}

      {pending && isCeo && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-card-border/70 bg-card px-4 py-2.5">
          <span className="mr-auto text-body-sm text-muted">
            Nothing is built and nothing is paid until you answer.
          </span>
          <SmallButton onClick={onDecline} disabled={busy}>
            Decline
          </SmallButton>
          <SmallButton tone="primary" onClick={onAccept} disabled={busy}>
            Accept
          </SmallButton>
        </div>
      )}
    </article>
  );
}

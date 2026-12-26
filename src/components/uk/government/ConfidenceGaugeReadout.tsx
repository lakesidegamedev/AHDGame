"use client";

import dynamic from "next/dynamic";
import { memo } from "react";
import { useTranslations } from "next-intl";

const ConfidenceGaugeChart = dynamic(
  () => import("./ConfidenceGaugeChart").then((m) => ({ default: m.ConfidenceGaugeChart })),
  { ssr: false }
);

export interface ConfidenceGaugeHistoryEntry {
  turn: number | null;
  value: number;
  at: string;
  reason: string;
}

export function confidenceBand(value: number): { label: string; color: string } {
  if (value >= 66) return { label: "Secure", color: "#16a34a" };
  if (value >= 33) return { label: "Shaky", color: "#d97706" };
  if (value > 0) return { label: "Crisis", color: "#dc2626" };
  return { label: "Collapsed", color: "#991b1b" };
}

export const ConfidenceGaugeReadout = memo(function ConfidenceGaugeReadout({
  value,
  history,
}: {
  value: number;
  history: ConfidenceGaugeHistoryEntry[];
}) {
  const t = useTranslations("governmentConfidence");
  const clamped = Math.max(0, Math.min(100, value));
  const band = confidenceBand(clamped);
  const chartData = history.map((point, index) => ({
    ...point,
    index,
    turnLabel: point.turn === null ? t("unknownTurn") : `T${point.turn}`,
  }));
  const recent = [...chartData].reverse().slice(0, 6);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-card-border bg-card p-6 shadow-card">
        <div className="flex items-baseline justify-between">
          <h3 className="text-body-lg font-semibold text-muted">{t("title")}</h3>
          <span className="text-body-sm font-medium" style={{ color: band.color }}>
            {t(`bands.${band.label.toLowerCase()}`)}
          </span>
        </div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="text-heading font-semibold text-foreground">{Math.round(clamped)}</span>
          <span className="text-body-sm text-muted">/ 100</span>
        </div>
        <div
          className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-card-muted ring-1 ring-card-border"
          role="meter"
          aria-valuenow={Math.round(clamped)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={t("title")}
        >
          <div
            className="h-full rounded-full transition-all"
            style={{ width: `${clamped}%`, backgroundColor: band.color }}
          />
        </div>
        <p className="mt-2 text-body-sm text-muted">{t("description")}</p>
      </div>

      <section
        className="rounded-2xl border border-card-border bg-card p-4 shadow-card"
        aria-label={t("history.title")}
      >
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h3 className="text-body-lg font-semibold text-foreground">{t("history.title")}</h3>
          {history.length > 0 && (
            <span className="text-body-sm text-muted">
              {t("history.points", { count: history.length })}
            </span>
          )}
        </div>
        {chartData.length < 2 ? (
          <p className="text-body text-muted">{t("history.notEnoughData")}</p>
        ) : (
          <ConfidenceGaugeChart
            chartData={chartData}
            strokeColor={band.color}
            valueLabel={t("history.value")}
            unknownTurnLabel={t("history.unknownTurn")}
            formatTurnLabel={(turn) => t("history.turn", { turn })}
            formatReasonLabel={(reason) => t(`reasons.${reason}`)}
          />
        )}
        {/* The 500-change limit only matters once there is a history to limit;
            under the empty state it repeated the same point. */}
        {chartData.length >= 2 && (
          <p className="mt-2 text-body-sm text-muted">{t("history.retention")}</p>
        )}
        {recent.length > 0 && (
          <ol className="mt-3 space-y-1 border-t border-card-border pt-3 text-body-sm text-muted">
            {recent.map((point) => (
              <li key={`${point.index}-${point.reason}`} className="flex justify-between gap-3">
                <span>
                  {point.turn === null
                    ? t("history.unknownTurn")
                    : t("history.turn", { turn: point.turn })}
                  {" · "}
                  {t(`reasons.${point.reason}`)}
                </span>
                <span className="font-medium text-foreground">{Math.round(point.value)}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
});

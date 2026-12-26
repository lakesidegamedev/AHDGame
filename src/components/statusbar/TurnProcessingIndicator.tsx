"use client";

import { memo, useEffect, useState } from "react";

const PROCESSING_RING_CIRCUMFERENCE = 2 * Math.PI * 7;

/** Isolated so the 1-second countdown interval does not re-render the full StatusBar. */
export const TurnProcessingIndicator = memo(function TurnProcessingIndicator({
  estimatedTurnDurationMs,
  processingStartedAt,
  processingProgress,
}: {
  estimatedTurnDurationMs?: number | null;
  processingStartedAt?: string | null;
  processingProgress?: number | null;
}) {
  const [turnNowMs, setTurnNowMs] = useState(() => Date.now());
  useEffect(() => {
    setTurnNowMs(Date.now());
    const id = window.setInterval(() => setTurnNowMs(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, []);

  const processingEstimateMs =
    typeof estimatedTurnDurationMs === "number" &&
    Number.isFinite(estimatedTurnDurationMs) &&
    estimatedTurnDurationMs > 0
      ? estimatedTurnDurationMs
      : null;
  const processingStartedMs = processingStartedAt ? new Date(processingStartedAt).getTime() : null;
  const processingRemainingMs =
    processingEstimateMs != null &&
    processingStartedMs != null &&
    Number.isFinite(processingStartedMs)
      ? Math.max(0, processingEstimateMs - (turnNowMs - processingStartedMs))
      : null;
  const processingRingFraction =
    processingEstimateMs != null && processingRemainingMs != null
      ? Math.max(0.08, Math.min(1, processingRemainingMs / processingEstimateMs))
      : Math.max(
          0.08,
          Math.min(1, (typeof processingProgress === "number" ? processingProgress : 0) / 100)
        );

  return (
    <span
      className="inline-flex items-center gap-1 rounded-md bg-secondary/10 px-1.5 py-0.5 text-body-sm font-bold text-secondary sm:gap-1.5 sm:px-2 sm:py-1 sm:text-body-sm"
      title={
        processingEstimateMs != null
          ? `Turn processing (estimated ${Math.max(1, Math.round(processingEstimateMs / 1000))}s)`
          : "Turn processing"
      }
    >
      <svg
        className="h-3 w-3 shrink-0 -rotate-90 sm:h-3.5 sm:w-3.5"
        viewBox="0 0 20 20"
        aria-hidden="true"
      >
        <circle
          cx="10"
          cy="10"
          r="7"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.25"
          strokeWidth="2.5"
        />
        <circle
          cx="10"
          cy="10"
          r="7"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={`${PROCESSING_RING_CIRCUMFERENCE * processingRingFraction} ${PROCESSING_RING_CIRCUMFERENCE * (1 - processingRingFraction)}`}
          className="transition-[stroke-dasharray] duration-500 ease-out motion-reduce:transition-none"
        />
      </svg>
      <span className="hidden sm:inline">Turn processing</span>
      <span className="sm:hidden">Processing</span>
      {processingRemainingMs != null && (
        <span className="tabular-nums font-semibold opacity-80">
          {processingRemainingMs <= 50
            ? "..."
            : `${Math.max(1, Math.ceil(processingRemainingMs / 1000))}s`}
        </span>
      )}
    </span>
  );
});

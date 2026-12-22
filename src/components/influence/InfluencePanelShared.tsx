import type { InfluenceResult } from "./useInfluencePanelState";
import { formatLocalFunds } from "@/lib/actions";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { toneText } from "@/lib/ui/tone";

/**
 * Shared loading state for influence panels.
 */
export function InfluencePanelLoading() {
  return (
    <div className="rounded-xl border border-card-border bg-card p-6">
      <div className="text-center text-muted">Loading influence options...</div>
    </div>
  );
}

/**
 * Shared error state for influence panels.
 */
export function InfluencePanelError({ message }: { message: string }) {
  return (
    <div className="rounded-xl border border-error/40 bg-error/10 p-6">
      <div className="text-error">{message}</div>
    </div>
  );
}

/**
 * Shared result message display for influence panels.
 */
export function InfluenceResultMessage({ result }: { result: InfluenceResult }) {
  return (
    <div
      role="status"
      className={`mb-4 rounded-lg border p-3 text-body ${
        result.success
          ? "border-success/40 bg-success/10 text-success"
          : result.outcome === "backfire"
            ? "border-error/40 bg-error/10 text-error"
            : "border-warning/40 bg-warning/10 text-warning"
      }`}
    >
      {result.message}
    </div>
  );
}

/**
 * Inline error message for influence panels.
 */
export function InfluenceErrorMessage({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="mb-4 rounded-lg border border-error/40 bg-error/10 p-3 text-body text-error"
    >
      {message}
    </div>
  );
}

interface CostAndChanceSummaryProps {
  actionCost: number;
  fundCost: number;
  /** Currency to format the fund cost in (defaults to USD). */
  currency?: CurrencyCode;
  estimatedChance: number;
  successLabel?: string;
}

/**
 * Shared cost and chance summary for influence panels.
 */
export function CostAndChanceSummary({
  actionCost,
  fundCost,
  currency = "USD",
  estimatedChance,
  successLabel,
}: CostAndChanceSummaryProps) {
  const isLikely = estimatedChance >= 50;
  const chipLabel = successLabel ?? (isLikely ? "Likely to Accept" : "Likely to Decline");

  return (
    <div className="rounded-lg bg-background p-3">
      <div className="grid grid-cols-2 gap-2 text-body">
        <div>
          <span className="text-muted">Action cost:</span>{" "}
          <span className="font-medium">{actionCost}</span>
        </div>
        {fundCost > 0 && (
          <div>
            <span className="text-muted">Fund cost:</span>{" "}
            <span className={`font-medium ${toneText("gain")}`}>
              {formatLocalFunds(fundCost, currency)}
            </span>
          </div>
        )}
        <div className="col-span-2">
          <span className="text-muted">Estimated response:</span>{" "}
          <span
            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-body-sm font-semibold ${
              isLikely
                ? "border-success/40 bg-success/10 text-success"
                : "border-error/40 bg-error/10 text-error"
            }`}
          >
            {chipLabel}
          </span>
        </div>
      </div>
    </div>
  );
}

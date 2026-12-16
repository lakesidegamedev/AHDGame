import type { SovereignRiskDisclosure } from "@/lib/bonds/sovereignRiskDisclosure";

const SPECULATIVE_RATINGS = new Set(["BB", "B", "CCC"]);

function compactRatingTone(
  rating: string | null | undefined,
  crisisState: string | null | undefined
): string {
  if (
    rating === "CCC" ||
    (crisisState && crisisState !== "normal" && crisisState !== "recovering")
  ) {
    return "border-error/30 bg-error/10 text-error";
  }
  if (rating && SPECULATIVE_RATINGS.has(rating)) {
    return "border-warning/30 bg-warning/10 text-warning";
  }
  if (rating === "AAA" || rating === "AA" || rating === "A") {
    return "border-card-border bg-card-elevated text-foreground";
  }
  return "border-card-border bg-card-elevated text-muted";
}

export function SovereignBondRisk({
  risk,
  compact = false,
}: {
  risk?: SovereignRiskDisclosure | null;
  compact?: boolean;
}) {
  const ratingLabel = risk?.creditRating ?? "Not rated";
  const isSpeculative = Boolean(risk?.creditRating && SPECULATIVE_RATINGS.has(risk.creditRating));
  const crisisLabel = risk?.crisisState ? risk.crisisState.replace(/([A-Z])/g, " $1") : null;
  const defaultLabel =
    risk?.lastDefaultTurn != null
      ? `Last sovereign default: turn ${risk.lastDefaultTurn}`
      : risk
        ? "No recorded sovereign default"
        : "Default history unavailable";

  if (compact) {
    const summaryTitle = [
      `Issuer credit: ${ratingLabel}${isSpeculative ? " (speculative grade)" : ""}`,
      crisisLabel,
      defaultLabel,
    ]
      .filter(Boolean)
      .join(" | ");

    return (
      <span
        className="inline-flex items-center gap-1.5 shrink-0"
        title={summaryTitle}
        role="note"
        aria-label={summaryTitle}
      >
        <span
          className={`inline-flex items-center rounded border px-1.5 py-0.5 text-body-sm font-semibold leading-none tabular-nums ${compactRatingTone(risk?.creditRating, risk?.crisisState)}`}
        >
          {risk?.creditRating ?? "NR"}
        </span>
        {crisisLabel && risk?.crisisState !== "normal" && (
          <span className="text-body-sm text-warning capitalize">{crisisLabel}</span>
        )}
        {risk?.lastDefaultTurn != null && (
          <span className="text-body-sm text-warning tabular-nums">
            Default T{risk.lastDefaultTurn}
          </span>
        )}
      </span>
    );
  }

  return (
    <div className="text-body-sm text-warning" role="note">
      <span className="font-semibold">
        Issuer credit: {ratingLabel}
        {isSpeculative ? " (speculative grade)" : ""}
      </span>
      {crisisLabel && <span> | {crisisLabel}</span>}
      <span> | {defaultLabel}</span>
      <p className="mt-1">
        Ratings can change. A high yield can reflect repayment risk. Default or restructuring can
        reduce or delay payments.
      </p>
    </div>
  );
}

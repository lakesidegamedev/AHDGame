"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

/**
 * One merger-review card, shared by the two surfaces that show referrals.
 *
 * The two surfaces are different jobs and now have different endpoints: the
 * corporation panel shows a CEO the referrals their own deals are caught in,
 * and the cabinet office queue shows the seated officeholder the national
 * referrals they must decide. The CARD is the same object in both places on
 * purpose, so a deal reads identically to the firm and to the regulator.
 *
 * The deadline default is printed on every pending card deliberately. A
 * fallback the player cannot see is indistinguishable from a coin flip.
 */
export interface MergerReviewSummary {
  id: string;
  acquirerName: string;
  targetName: string;
  countryId: string;
  seatName: string;
  leadSectorType: string;
  combinedSharePercent: number;
  thresholdPercent: number;
  /** Concentration (Competition Act) or a foreign takeover (Foreign Investment Act screening). */
  reason?: "concentration" | "foreignScreening";
  crossOwnership?: { maxShares: number; totalShares: number };
  status: "pending" | "cleared" | "clearedWithRemedy" | "blocked";
  resolvedBy?: "authority" | "deadline";
  openedAtTurn: number;
  decideByTurn: number;
  defaultDecision: string;
  remedySectorType?: string;
  decisionNote?: string;
}

const MERGER_STATUS_LABEL: Record<MergerReviewSummary["status"], string> = {
  pending: "Under review",
  cleared: "Cleared",
  clearedWithRemedy: "Cleared with conditions",
  blocked: "Blocked",
};

const MERGER_DECISION_LABEL: Record<string, string> = {
  cleared: "Clear",
  clearedWithRemedy: "Clear with conditions",
  blocked: "Block",
};

export type MergerDecision = "cleared" | "clearedWithRemedy" | "blocked";

interface Props {
  review: MergerReviewSummary;
  /**
   * Present only on the officeholder surface. The server re-resolves the seat
   * on every decision, so this controls what is DRAWN, never what is allowed.
   */
  onDecide?: (id: string, decision: MergerDecision, note?: string) => Promise<void>;
  busy?: boolean;
}

export function MergerReviewCard({ review, onDecide, busy = false }: Props) {
  const [note, setNote] = useState("");
  const isDeadlineBlock = review.status === "blocked" && review.resolvedBy === "deadline";
  const statusLabel = isDeadlineBlock ? "Blocked at deadline" : MERGER_STATUS_LABEL[review.status];
  const canDecideCard = Boolean(
    onDecide && (review.status === "pending" || review.status === "blocked")
  );
  const availableDecisions: readonly MergerDecision[] = review.crossOwnership
    ? review.status === "blocked"
      ? ["cleared"]
      : ["cleared", "blocked"]
    : review.status === "blocked"
      ? ["cleared", "clearedWithRemedy"]
      : ["cleared", "clearedWithRemedy", "blocked"];

  return (
    <li className="rounded-lg border border-card-border bg-card p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-body font-semibold text-foreground">
          {review.acquirerName} to {review.targetName}
        </span>
        <span className="text-body-sm text-muted">{statusLabel}</span>
      </div>
      <p className="mt-1 text-body-sm text-muted">
        {review.crossOwnership ? (
          <StakeReviewDetails review={review} />
        ) : review.reason === "foreignScreening" ? (
          <>
            A takeover by a group controlled from abroad, screened under the {review.countryId}{" "}
            Foreign Investment Act. Referred to the {review.seatName}.
          </>
        ) : (
          <>
            Combined {review.combinedSharePercent}% of the {review.countryId}{" "}
            {review.leadSectorType} market, against a {review.thresholdPercent}% threshold. Referred
            to the {review.seatName}.
          </>
        )}
      </p>
      {review.status === "pending" && !review.crossOwnership && (
        <p className="mt-1 text-body-sm text-muted">
          A decision is due by turn {review.decideByTurn}. If the seat says nothing, this deal is{" "}
          <span className="font-semibold text-foreground">
            {MERGER_DECISION_LABEL[review.defaultDecision]?.toLowerCase() ?? review.defaultDecision}
          </span>
          .
        </p>
      )}
      {review.remedySectorType && (
        <p className="mt-1 text-body-sm text-muted">
          Condition: the combined firm must fall back below {review.thresholdPercent}% of the{" "}
          {review.remedySectorType} market. Spinning it into a wholly-owned subsidiary does not
          count; selling it down does.
        </p>
      )}
      {review.decisionNote && (
        <p className="mt-1 text-body-sm italic text-muted">&ldquo;{review.decisionNote}&rdquo;</p>
      )}
      {isDeadlineBlock && !onDecide && (
        <p className="mt-1 text-body-sm text-muted">
          Blocked automatically when the review deadline passed without a ruling. You can resubmit
          the deal for a new review, or ask the {review.seatName} to clear it.
        </p>
      )}
      {canDecideCard && onDecide && (
        <div className="mt-3 space-y-2">
          {review.status === "blocked" && !review.crossOwnership && (
            <p className="text-body-sm text-muted">
              You can overturn this block by clearing the merger below.
            </p>
          )}
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Reasons (optional, shown to both parties)"
            maxLength={500}
            className="w-full rounded-lg border border-card-border bg-card px-3 py-2 text-body-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none"
          />
          <div className="flex flex-wrap gap-2">
            {availableDecisions.map((decision) => (
              <button
                key={decision}
                type="button"
                disabled={busy}
                onClick={() => void onDecide(review.id, decision, note.trim() || undefined)}
                className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm font-semibold text-foreground hover:bg-card-elevated disabled:opacity-50"
              >
                {MERGER_DECISION_LABEL[decision]}
              </button>
            ))}
          </div>
        </div>
      )}
    </li>
  );
}

function StakeReviewDetails({ review }: { review: MergerReviewSummary }) {
  const t = useTranslations("corporations.stakeReview");
  if (!review.crossOwnership) return null;
  return (
    <>
      {t("case", {
        shares: review.crossOwnership.maxShares,
        stake: review.crossOwnership.maxShares / review.crossOwnership.totalShares,
        marketShare: review.combinedSharePercent / 100,
        sector: review.leadSectorType,
      })}
      {review.status === "pending" ? ` ${t("noDefault")}` : ""}
    </>
  );
}

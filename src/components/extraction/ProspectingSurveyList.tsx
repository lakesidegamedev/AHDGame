"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { COMMODITY_LABELS } from "@/lib/constants/commoditiesCore";
import type { CountryId } from "@/lib/constants/countriesCore";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";
import { regionUrl } from "@/lib/urls";
import type { ProspectingSurveyRow } from "./types";

interface ProspectingSurveyListProps {
  surveys: ProspectingSurveyRow[];
  currentTurn: number;
  loading?: boolean;
  /** Show clickable region badge on each survey (useful on country-wide or cross-state lists). */
  showState?: boolean;
  /** Optional stateId -> display name map (e.g. from cabinet office state options). */
  stateLabels?: Record<string, string>;
  /** Highlight surveys belonging to this corporation as "Your company". */
  highlightCorporationId?: string | null;
  /** Survey IDs owned or initiated by the signed-in viewer. */
  mySurveyIds?: ReadonlySet<string>;
  /** Optional custom empty-state copy. */
  emptyMessage?: string;
}

function surveyProgress(
  startedTurn: number,
  completesTurn: number,
  currentTurn: number
): { elapsed: number; total: number; left: number; pct: number } | null {
  if (!(currentTurn > 0)) return null;
  const total = Math.max(1, completesTurn - startedTurn);
  const elapsed = Math.min(total, Math.max(0, currentTurn - startedTurn));
  const left = Math.max(0, completesTurn - currentTurn);
  const pct = Math.round((elapsed / total) * 100);
  return { elapsed, total, left, pct };
}

/**
 * Active + recently resolved geological surveys for a scope (state, country, or
 * player-wide). Shared by the corp sector detail panel, the state resources tab,
 * and the national cabinet treasury surface.
 */
export function ProspectingSurveyList({
  surveys,
  currentTurn,
  loading = false,
  showState = false,
  stateLabels,
  highlightCorporationId,
  mySurveyIds,
  emptyMessage,
}: ProspectingSurveyListProps) {
  const t = useTranslations("corporations.prospecting");

  if (loading) {
    return (
      <div className="py-4 text-center text-body-sm text-muted animate-pulse">{t("loading")}</div>
    );
  }

  const active = surveys.filter((s) => s.status === "active");
  const resolved = surveys
    .filter((s) => s.status !== "active")
    .sort((a, b) => (b.resolvedTurn ?? 0) - (a.resolvedTurn ?? 0))
    .slice(0, 5);

  if (active.length === 0 && resolved.length === 0) {
    return <p className="text-body-sm text-muted">{emptyMessage ?? t("empty")}</p>;
  }

  function sponsorLabel(s: ProspectingSurveyRow): string {
    const isMine = mySurveyIds?.has(s._id) === true;
    if (s.initiatorType === "national_government") {
      const base = t("sponsorFederal");
      return isMine ? t("sponsorYoursSuffix", { label: base }) : base;
    }
    if (s.initiatorType === "state_government") {
      const base = t("sponsorState");
      return isMine ? t("sponsorYoursSuffix", { label: base }) : base;
    }
    if (highlightCorporationId && s.corporationId === highlightCorporationId) {
      return t("sponsorYourCompany");
    }
    const base = s.corporationName || t("sponsorCorporation");
    return isMine ? t("sponsorYoursSuffix", { label: base }) : base;
  }

  function regionBadge(s: ProspectingSurveyRow) {
    if (!showState) return null;
    const label = stateLabels?.[s.stateId]
      ? stateLabels[s.stateId]
      : `${displayCanadianRegionCode(s.stateId)} (${s.countryId})`;
    return (
      <Link
        href={`${regionUrl(s.countryId as CountryId, s.stateId)}?tab=resources`}
        className="rounded-md border border-card-border bg-card px-2 py-0.5 text-body-sm font-medium text-primary transition-colors hover:border-primary/40 hover:bg-card-elevated"
      >
        {label}
      </Link>
    );
  }

  return (
    <div className="space-y-3">
      {active.length > 0 && (
        <div className="space-y-2">
          <p className="text-body-sm font-medium text-muted">{t("activeHeading")}</p>
          {active.map((s) => {
            const progress = surveyProgress(s.startedTurn, s.completesTurn, currentTurn);
            const sponsor = sponsorLabel(s);
            const isMine =
              mySurveyIds?.has(s._id) === true ||
              (highlightCorporationId != null && s.corporationId === highlightCorporationId);

            return (
              <div
                key={s._id}
                className="space-y-2 rounded-lg border border-card-border bg-card-elevated/40 px-3 py-2.5 text-body"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">
                      {COMMODITY_LABELS[s.resource] ?? s.resource}
                    </span>
                    {regionBadge(s)}
                    <span
                      className={`rounded-md border border-card-border bg-card-muted/60 px-2 py-0.5 text-body-sm font-medium ${
                        isMine ? "text-foreground" : "text-muted"
                      }`}
                    >
                      {sponsor}
                    </span>
                  </div>

                  <span className="text-body-sm text-muted tabular-nums">
                    {progress == null
                      ? t("completesTurn", { turn: s.completesTurn })
                      : progress.left === 0
                        ? t("resolvingTurn", { turn: s.completesTurn })
                        : t("turnsProgress", {
                            elapsed: progress.elapsed,
                            total: progress.total,
                            left: progress.left,
                            completesTurn: s.completesTurn,
                          })}
                  </span>
                </div>

                {progress != null && (
                  <div
                    role="progressbar"
                    aria-valuenow={progress.pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`${COMMODITY_LABELS[s.resource] ?? s.resource} ${progress.pct}%`}
                    className="h-1.5 w-full overflow-hidden rounded-full bg-card-muted"
                  >
                    <div
                      className="h-full rounded-full bg-primary/80 transition-all"
                      style={{ width: `${progress.pct}%` }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {resolved.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-body-sm font-medium text-muted">{t("recentHeading")}</p>
          {resolved.map((s) => (
            <div
              key={s._id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-card-border px-3 py-2 text-body"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">
                  {COMMODITY_LABELS[s.resource] ?? s.resource}
                </span>
                {regionBadge(s)}
                <span className="rounded-md border border-card-border bg-card-muted/60 px-2 py-0.5 text-body-sm font-medium text-muted">
                  {sponsorLabel(s)}
                </span>
              </div>
              <div className="flex items-center gap-2 text-body-sm tabular-nums">
                {s.status === "succeeded" ? (
                  <span className="font-medium text-success">
                    {t("struckDeposits")}
                    {s.capacityGained ? ` (+${s.capacityGained.toLocaleString("en-US")})` : ""}
                  </span>
                ) : (
                  <span className="font-medium text-muted">{t("cameUpDry")}</span>
                )}
                {s.resolvedTurn != null && (
                  <span className="text-muted">
                    {t("resolvedOnTurn", { turn: s.resolvedTurn })}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

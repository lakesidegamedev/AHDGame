"use client";

import { ShareGamePage } from "@/components/ShareGamePage";
import React from "react";
import Link from "next/link";
import BackButton from "@/components/BackButton";
import { US_STATE_NAMES } from "./ElectionDetailHelpers";
import type { ElectionDetail } from "./ElectionDetailTypes";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

/**
 * Builds an election URL from an ID that may be:
 * - A seatId with cycle: "US-senate-PA-1?cycle=2"
 * - A legacy ObjectId: "69b5b04bdf051bb43fc957b7"
 */
function buildElectionUrl(id: string): string {
  // If it contains "?", it's a seatId with query params
  if (id.includes("?")) {
    const [seatId, query] = id.split("?");
    return `/elections/${seatId}?${query}`;
  }
  return `/elections/${id}`;
}

interface ElectionNavigationProps {
  election: ElectionDetail;
  /**
   * Overrides when the "Live results" link shows. The presidential stage only
   * offers it while results are actually coming in.
   */
  showLiveLink?: boolean;
}

export function ElectionNavigation({ election, showLiveLink }: ElectionNavigationProps) {
  const fallbackElectionsHref = `/country/${(election.countryId ?? "US").toLowerCase()}/elections`;
  // Breadcrumb shows the scope only. The full title lives in the <h1> below —
  // rendering it twice, ~40px apart, was pure noise.
  const scopeText = countryHasFeature("usUi", election.state)
    ? "National"
    : (US_STATE_NAMES[election.state] ?? election.state);
  const showLiveResults = election.status !== "upcoming" && showLiveLink !== false;

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center gap-2 text-body">
        <BackButton fallbackLabel="Back to Elections" fallbackHref={fallbackElectionsHref} />
        <span className="text-card-border">/</span>
        <span className="min-w-0 truncate font-medium">{scopeText}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <ShareGamePage href={buildElectionUrl(election.id)} />
          <Link
            href={`/elections/${election.id}/forecast`}
            className="inline-flex shrink-0 items-center rounded-full border border-card-border bg-card px-3 py-1 text-body-sm font-medium text-muted transition-colors hover:bg-card-elevated hover:text-foreground"
          >
            Forecast league
          </Link>
          {showLiveResults && (
            <Link
              href={`/elections/${election.id}/results`}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-body-sm font-medium text-primary transition-colors hover:bg-primary/20"
            >
              {election.status === "active" && (
                <span className="h-1.5 w-1.5 rounded-full bg-primary" />
              )}
              Live results
            </Link>
          )}
        </div>
      </div>

      {(election.prevElectionId || election.nextElectionId) && (
        // Only the directions that lead somewhere: a greyed "Next" with no later
        // election read as plain text beside a real button.
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {election.prevElectionId ? (
            <Link
              href={buildElectionUrl(election.prevElectionId)}
              className="flex items-center gap-1 rounded-lg border border-card-border bg-card px-3 py-1.5 text-body text-muted hover:text-foreground hover:bg-card-elevated transition-colors"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M15 19l-7-7 7-7"
                />
              </svg>
              Previous
            </Link>
          ) : null}
          {election.nextElectionId ? (
            <Link
              href={buildElectionUrl(election.nextElectionId)}
              className="flex items-center gap-1 rounded-lg border border-card-border bg-card px-3 py-1.5 text-body text-muted hover:text-foreground hover:bg-card-elevated transition-colors"
            >
              Next
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M9 5l7 7-7 7"
                />
              </svg>
            </Link>
          ) : null}
        </div>
      )}
    </>
  );
}

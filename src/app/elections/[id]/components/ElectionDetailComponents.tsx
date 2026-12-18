"use client";

import Link from "next/link";
import {
  NPP_HALF_STRENGTH_NOTE,
  nppCandidateIsHalved,
  PRIMARY_ESTIMATE_NOTE,
} from "@/lib/elections/rules/primaryEstimateNote";
import { Avatar } from "@/components/Avatar";
import { PartyLogo } from "@/components/PartyLogo";
import { Card, CardSubLabel } from "@/components/ui";
import { PrimaryLineGraph } from "./ElectionDetailCharts";
import { buildCandidateColorMap } from "@/lib/campaigns/candidateColor";
import type { PartyGroup, SnapshotPoint } from "./ElectionDetailTypes";
import { NppAbbr } from "@/components/elections/NppAbbr";
import { RemoveCandidateButton } from "@/components/elections/admin/RemoveCandidateButton";
import { PrimaryScoreDetails } from "./PrimaryScoreDetails";
import { EndorsementBadges } from "@/components/elections/EndorsementBadges";

function PresidentialPrimaryDelegateRace({ group }: { group: PartyGroup }) {
  const colorMap = buildCandidateColorMap(
    group.candidates.map((candidate) => ({
      candidateId: candidate.id,
      campaignColor: candidate.campaignColor ?? null,
    })),
    group.partyId,
    group.partyColor
  );
  const candidates = group.candidates.map((candidate) => ({
    candidate,
    color: colorMap[candidate.id] ?? group.partyColor,
    pct: Math.max(0, Math.min(100, candidate.sharePct ?? 0)),
  }));
  const hasProjectedData = candidates.some(({ pct }) => pct > 0);

  return (
    <div className="px-4 sm:px-5 pb-4 pt-1 border-t border-card-border">
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="text-body-sm font-medium text-muted">Projected delegate race</div>
        <span className="text-body-sm text-muted">
          Awarded delegates locked, remaining states projected
        </span>
      </div>
      {hasProjectedData ? (
        <>
          <div className="h-3 overflow-hidden rounded-full border border-card-border bg-card-muted flex">
            {candidates.map(({ candidate, color, pct }) =>
              pct > 0 ? (
                <div
                  key={candidate.id}
                  className="h-full flex items-center justify-center"
                  style={{ width: `${pct}%`, backgroundColor: color }}
                  title={`${candidate.characterName}: ${pct.toFixed(1)}% projected delegate share`}
                >
                  {pct >= 18 && (
                    <span className="text-body-sm font-semibold text-white/95 tabular-nums drop-shadow">
                      {pct.toFixed(1)}%
                    </span>
                  )}
                </div>
              ) : null
            )}
          </div>
          <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5">
            {candidates.map(({ candidate, color, pct }) => (
              <span key={candidate.id} className="flex items-center gap-1.5 text-body-sm">
                <span
                  className="h-2.5 w-2.5 rounded-full shrink-0 ring-1 ring-black/20"
                  style={{ backgroundColor: color }}
                />
                {candidate.isNPP ? (
                  <Link
                    href={`/politicians/npp/${candidate.nppId}`}
                    className="text-foreground font-medium underline-offset-4 hover:underline"
                  >
                    {candidate.characterName}
                  </Link>
                ) : (
                  <Link
                    href={`/character/${candidate.characterId}`}
                    className="text-foreground font-medium underline-offset-4 hover:underline"
                  >
                    {candidate.characterName}
                  </Link>
                )}
                <span className="tabular-nums text-muted">{pct.toFixed(1)}%</span>
              </span>
            ))}
          </div>
        </>
      ) : (
        <div className="flex items-center justify-center h-24 text-body-sm text-muted/50 italic">
          Delegate projection appears once candidates have live primary share data
        </div>
      )}
    </div>
  );
}

export function PartySection({
  group,
  inPrimary,
  snapshots,
  isAdmin,
  electionId,
  isEnded,
  onRemoveSuccess,
  isPresident,
  advancingCount = 1,
}: {
  group: PartyGroup;
  inPrimary: boolean;
  snapshots: SnapshotPoint[];
  isAdmin?: boolean;
  electionId?: string;
  isEnded?: boolean;
  onRemoveSuccess?: () => void;
  isPresident?: boolean;
  advancingCount?: number;
}) {
  const isUncontested = inPrimary && group.candidates.length === 1;
  const isGuaranteedAdvance = inPrimary && group.candidates.length <= advancingCount;
  const candidateColorMap = buildCandidateColorMap(
    group.candidates.map((candidate) => ({
      candidateId: candidate.id,
      campaignColor: candidate.campaignColor ?? null,
    })),
    group.partyId,
    group.partyColor
  );
  // Use absolute percentage for bars unless uncontested

  const header = (
    <div className="flex min-w-0 items-center gap-2 sm:gap-3">
      <PartyLogo
        partyId={group.partyId}
        partyColor={group.partyColor}
        countryId={group.countryId}
        size="h-4 w-4"
      />
      <span className="truncate font-semibold">{group.partyName}</span>
      <span className="hidden shrink-0 text-body-sm font-normal text-muted sm:inline">
        Econ {group.partyEcon >= 0 ? "+" : ""}
        {group.partyEcon} · Social {group.partySocial >= 0 ? "+" : ""}
        {group.partySocial}
      </span>
    </div>
  );

  return (
    <Card
      title={header}
      padding="none"
      action={
        isGuaranteedAdvance ? (
          <span className="text-body-sm italic text-muted">
            {isUncontested ? "Uncontested" : "All advance"}
          </span>
        ) : undefined
      }
    >
      <div className="px-4 py-3 sm:px-5">
        {inPrimary && group.primaryShareBasis && (
          <p className="mb-3 text-body-sm text-muted">
            {group.primaryShareBasis === "counted"
              ? "Share of primary votes counted so far"
              : `Estimated share before votes are counted. ${PRIMARY_ESTIMATE_NOTE}`}
          </p>
        )}
        {group.candidates.length === 0 ? (
          <div className="text-body text-muted italic py-1">No candidates declared</div>
        ) : (
          <div className="space-y-3">
            {group.candidates.map((c, i) => {
              const isAdvancing = i < advancingCount;
              const rawPct = isUncontested ? 100 : (c.sharePct ?? 0);
              // Bar width is absolute percentage (0-100%)
              const barPct = isUncontested ? 100 : Math.max(0, Math.min(100, rawPct));
              const href = c.isNPP ? `/politicians/npp/${c.nppId}` : `/character/${c.characterId}`;
              const candidateColor = candidateColorMap[c.id] ?? group.partyColor;

              return (
                <div key={c.id}>
                  {/* Name row */}
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <Avatar
                        url={c.avatarUrl}
                        name={c.characterName}
                        size="h-5 w-5"
                        borderKey={c.borderKey}
                        tintColor={c.tintColor}
                      />
                      <Link
                        href={href}
                        className={`font-semibold truncate hover:text-primary transition-colors ${
                          isAdvancing ? "text-foreground" : "text-muted"
                        }`}
                      >
                        {c.characterName}
                      </Link>
                      {c.isYou && (
                        <span className="rounded-full bg-primary/20 border border-primary/40 px-1.5 py-0.5 text-body-sm text-primary shrink-0">
                          You
                        </span>
                      )}
                      {c.isNPP && (
                        <span className="rounded-full bg-purple-500/20 border border-purple-500/40 px-1.5 py-0.5 text-body-sm text-purple-400 shrink-0">
                          <NppAbbr />
                        </span>
                      )}
                      {c.travelState && (
                        <span
                          className="ml-2 text-body-sm text-muted/60 font-normal"
                          title={`Currently campaigning in ${c.travelState}`}
                        >
                          📍 {c.travelState}
                        </span>
                      )}
                      {isUncontested && (
                        <span className="text-body-sm text-muted italic shrink-0">Uncontested</span>
                      )}
                      {isAdvancing && !isUncontested && inPrimary && (
                        <span className="rounded-full bg-green-500/20 border border-green-500/40 px-1.5 py-0.5 text-body-sm text-green-400 shrink-0 font-medium">
                          {isGuaranteedAdvance ? "Advancing" : "Projected to advance"}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {inPrimary && (
                        <span
                          className={`tabular-nums text-body ${isAdvancing ? "font-bold" : "font-medium text-muted"}`}
                          style={isAdvancing ? { color: candidateColor } : undefined}
                        >
                          {rawPct.toFixed(1)}%
                          {c.primaryVotesCounted != null && (
                            <span className="block text-right text-body-sm font-normal text-muted">
                              {c.primaryVotesCounted.toLocaleString("en-US")} votes
                            </span>
                          )}
                        </span>
                      )}
                      {isAdmin && !isEnded && electionId && onRemoveSuccess && (
                        <RemoveCandidateButton
                          candidateId={c.id}
                          electionId={electionId}
                          onRemoveSuccess={onRemoveSuccess}
                        />
                      )}
                    </div>
                  </div>

                  {/* Vote bar */}
                  {inPrimary && (
                    <div className="h-1.5 rounded-full bg-card-border overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${barPct}%`,
                          backgroundColor: candidateColor,
                          opacity: isAdvancing ? 1 : 0.5,
                        }}
                      />
                    </div>
                  )}

                  {inPrimary &&
                    group.primaryShareBasis === "estimate" &&
                    nppCandidateIsHalved(c, group.candidates) && (
                      <p className="mt-1 text-body-sm text-muted">{NPP_HALF_STRENGTH_NOTE}</p>
                    )}

                  {inPrimary && c.primaryScoreBreakdown && (
                    <PrimaryScoreDetails breakdown={c.primaryScoreBreakdown} />
                  )}
                  <EndorsementBadges endorsements={c.endorsements} />
                </div>
              );
            })}
          </div>
        )}

        {isPresident && group.candidates.length > 0 && (
          <div className="text-body-sm text-muted mt-2">
            {group.candidates.length} candidates · Running mates shown on hover
          </div>
        )}
      </div>

      {/* Presidential primaries use delegate-share display, not the score-share history graph. */}
      {isPresident && inPrimary && group.candidates.length > 0 && (
        <PresidentialPrimaryDelegateRace group={group} />
      )}

      {/* Primary trend graph */}
      {!isPresident && group.hasCompetitivePrimary && inPrimary && snapshots.length >= 2 && (
        <div className="px-4 sm:px-5 pb-4 pt-1 border-t border-card-border">
          <CardSubLabel>Primary trend</CardSubLabel>
          <PrimaryLineGraph
            snapshots={snapshots}
            partyId={group.partyId}
            candidates={group.candidates}
            countryId={group.countryId}
          />
        </div>
      )}
    </Card>
  );
}

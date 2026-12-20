"use client";

import React, { useState } from "react";
import { pickDefaultPartyId } from "@/lib/elections/defaultPrimaryParty";
import { RunningMateSelector } from "./RunningMateSelector";
import { PartyLogo } from "@/components/PartyLogo";
import { Card } from "@/components/ui";
import { PartySection } from "./ElectionDetailComponents";
import { YourStandingCard } from "./YourStandingCard";
import { RaceActionBar } from "./RaceActionBar";
import type { ElectionDetail, PartyGroup } from "./ElectionDetailTypes";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

interface PrimaryPhaseViewProps {
  election: ElectionDetail;
  electionId: string;
  activeParties: PartyGroup[];
  localInPrimary: boolean;
  localIsEnded: boolean;
  canEnter: boolean;
  actionLoading: boolean;
  advancingCount: number;
  onEnter: () => void;
  onRemoveSuccess: () => void;
}

/**
 * Compact one-line-per-party overview. Tabs show one party in depth, so this
 * keeps the cross-party comparison the old stacked-card layout gave for free.
 */
function PartyGlanceRow({
  group,
  active,
  onSelect,
}: {
  group: PartyGroup;
  active: boolean;
  onSelect: () => void;
}) {
  const leader = group.candidates[0];
  const youAreHere = group.candidates.some((c) => c.isYou);

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${
        active
          ? "border-primary/50 bg-primary/5"
          : "border-card-border bg-background hover:bg-card-elevated"
      }`}
      style={active ? { borderLeftWidth: 3, borderLeftColor: group.partyColor } : undefined}
    >
      <PartyLogo
        partyId={group.partyId}
        partyColor={group.partyColor}
        countryId={group.countryId}
        size="h-4 w-4"
      />
      <span className="min-w-0 flex-1 truncate text-body font-medium">{group.partyName}</span>
      {youAreHere && (
        <span className="shrink-0 rounded-full border border-primary/40 bg-primary/20 px-1.5 py-0.5 text-body-sm text-primary">
          You
        </span>
      )}
      {leader && (
        <span className="hidden min-w-0 shrink truncate text-body-sm text-muted sm:inline">
          {leader.characterName}
        </span>
      )}
      <span className="shrink-0 text-body-sm tabular-nums text-muted">
        {group.candidates.length} filed
      </span>
    </button>
  );
}

export function PrimaryPhaseView({
  election,
  electionId,
  activeParties,
  localInPrimary,
  localIsEnded,
  canEnter,
  actionLoading,
  advancingCount,
  onEnter,
  onRemoveSuccess,
}: PrimaryPhaseViewProps) {
  // Default to the primary the reader is actually in: the campaign they manage
  // (candidate, manager or running mate), then their own candidacy, then their
  // own party. Spectators land on the first (largest) party.
  const [selectedPartyId, setSelectedPartyId] = useState<string | null>(null);
  const activePartyId =
    selectedPartyId ??
    pickDefaultPartyId({
      byParty: activeParties,
      myCampaignId: election.myCampaignId ?? null,
      myPartyId: election.myPartyId ?? null,
    }) ??
    activeParties[0]?.partyId ??
    null;
  const selected = activeParties.find((g) => g.partyId === activePartyId) ?? activeParties[0];

  if (activeParties.length === 0) {
    return (
      <Card variant="dashed" padding="lg" className="text-center">
        <div className="text-muted">No candidates have entered this race yet.</div>
        {canEnter && (
          <button
            onClick={onEnter}
            disabled={actionLoading}
            className="mt-4 rounded-lg bg-primary px-5 py-2.5 text-body font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
          >
            Be the first — Enter race
          </button>
        )}
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <RaceActionBar
        election={election}
        electionId={electionId}
        phase="primary"
        onSuccess={onRemoveSuccess}
      />
      <YourStandingCard activeParties={activeParties} advancingCount={advancingCount} />

      {/* Party picker. Stacking every party as a full-width card made a
          multi-party primary a very long scroll where the viewer's own race
          was rarely on screen. One party in depth, all parties at a glance. */}
      {activeParties.length > 1 && (
        <div className="space-y-1.5">
          {activeParties.map((group) => (
            <PartyGlanceRow
              key={group.partyId}
              group={group}
              active={group.partyId === activePartyId}
              onSelect={() => setSelectedPartyId(group.partyId)}
            />
          ))}
        </div>
      )}

      {countryHasFeature("ruUi", election.countryId) &&
        election.electionType === "president" &&
        localInPrimary &&
        !localIsEnded &&
        (() => {
          const mine = election.allCandidates.find((candidate) => candidate.isYou);
          return mine ? (
            <RunningMateSelector
              electionId={electionId}
              currentRunningMateCharacterId={mine.runningMateCharacterId ?? null}
              currentRunningMateName={mine.runningMateName ?? null}
              pendingRunningMateName={mine.pendingRunningMateName ?? null}
              onSuccess={onRemoveSuccess}
            />
          ) : null;
        })()}

      {selected && (
        <PartySection
          key={selected.partyId}
          group={selected}
          inPrimary={localInPrimary}
          snapshots={election.snapshotHistory}
          isAdmin={election.isAdmin}
          electionId={electionId}
          isEnded={localIsEnded}
          onRemoveSuccess={onRemoveSuccess}
          isPresident={
            !countryHasFeature("ruUi", election.countryId) && election.electionType === "president"
          }
          advancingCount={advancingCount}
        />
      )}
    </div>
  );
}

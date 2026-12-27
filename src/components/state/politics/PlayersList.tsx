"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import type { State } from "@/lib/db/types/state";
import { buildCharacterHref } from "@/lib/utils/profileUrls";
import { Avatar } from "@/components/Avatar";
import { PartyChip } from "@/app/congress/components/CongressShared";
import { officeLabelFor } from "@/lib/utils/officeLabel";
import type { SerializedPlayer, PartyOrgDisplay } from "../StatePageTabsTypes";

const COLLAPSED_PLAYER_ROWS = 6;

export function PlayersList({
  state,
  players,
  partyOrg,
}: {
  state: State;
  players: SerializedPlayer[];
  partyOrg: PartyOrgDisplay[];
}) {
  const [playersExpanded, setPlayersExpanded] = useState(false);

  const partyOrgById = useMemo(() => new Map(partyOrg.map((p) => [p.partyId, p])), [partyOrg]);

  const visiblePlayers = playersExpanded ? players : players.slice(0, COLLAPSED_PLAYER_ROWS);

  const renderPartyChip = (partyId: string) => {
    if (partyId === "independent") {
      return <PartyChip partyName="Independent" partyColor="#888888" partyId="independent" />;
    }
    const party = partyOrgById.get(partyId);
    if (party?.partyName && party.partyColor) {
      return (
        <PartyChip
          partyName={party.partyName}
          partyColor={party.partyColor}
          partyId={partyId}
          countryId={party.countryId}
        />
      );
    }
    return <PartyChip partyName={partyId} partyColor="#888888" partyId={partyId} />;
  };

  return (
    <section className="min-w-0 rounded-xl border border-card-border bg-card p-5 shadow-card sm:p-6">
      <h2 className="mb-3 text-heading font-semibold text-foreground">Players</h2>
      {players.length > 0 ? (
        <>
          <div className="overflow-x-auto">
            <div className="flex items-center gap-3 border-b border-card-border py-2 text-body-sm font-medium text-muted">
              <div className="flex-1">Name</div>
              <div className="hidden w-32 text-center sm:block">Party</div>
              <div className="w-16 text-right">Influence</div>
            </div>
            {visiblePlayers.map((player) => {
              const href = buildCharacterHref(player);
              return (
                <div
                  key={player._id.toString()}
                  className="flex items-center gap-3 border-b border-card-border/60 py-3 transition-colors last:border-b-0 hover:bg-card-elevated/30"
                >
                  <Link
                    href={href}
                    className="shrink-0 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    aria-label={player.name}
                  >
                    <Avatar
                      url={player.avatarUrl}
                      name={player.name}
                      size="h-9 w-9"
                      borderKey={player.borderKey}
                      tintColor={player.tintColor}
                    />
                  </Link>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <Link
                        href={href}
                        className="truncate font-medium text-foreground underline-offset-4 hover:text-primary hover:underline"
                      >
                        {player.name}
                      </Link>
                      {player.isAdmin && (
                        <span className="shrink-0 text-body-sm text-warning">Admin</span>
                      )}
                      {player.isModerator && !player.isAdmin && (
                        <span className="shrink-0 text-body-sm text-info">Moderator</span>
                      )}
                    </div>
                    <div className="truncate text-body-sm text-muted">
                      {officeLabelFor(player.countryId, player.currentOffice)}
                    </div>
                    <div className="mt-1 sm:hidden">{renderPartyChip(player.party)}</div>
                  </div>
                  <div className="hidden w-32 justify-center sm:flex">
                    {renderPartyChip(player.party)}
                  </div>
                  <div className="w-16 text-right">
                    <span className="text-body font-medium tabular-nums text-foreground">
                      {(player.politicalInfluence || 0).toFixed(2)}%
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
          {players.length > COLLAPSED_PLAYER_ROWS && (
            <button
              type="button"
              onClick={() => setPlayersExpanded((v) => !v)}
              className="mt-2 text-body font-medium text-foreground underline decoration-card-border underline-offset-4 hover:decoration-foreground"
            >
              {playersExpanded ? "Show less" : `Show all ${players.length} players`}
            </button>
          )}
        </>
      ) : (
        <p className="py-3 text-body text-muted">No players based in {state.name} yet.</p>
      )}
    </section>
  );
}

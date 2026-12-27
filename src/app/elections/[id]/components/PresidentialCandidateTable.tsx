"use client";

import { campaignPageHref } from "@/lib/campaignManager/links";
import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import { formatFundsCompact, formatCompactNumber } from "@/lib/utils/formattersCore";
import { formatVotes } from "./ElectionDetailHelpers";
import type { CandidateDetail } from "./ElectionDetailTypes";
import { CsInfoIcon } from "./CsInfoIcon";
import { NppAbbr } from "@/components/elections/NppAbbr";
import { GlossaryTerm } from "@/components/ui/GlossaryTerm";
import { countedTurns } from "@/lib/elections/snapshotTurns";
import { formatPercent } from "@/lib/ui/numbers";

/**
 * A candidate's campaign strength as it stands right now: the value the
 * payload arrived with, unless a contribution made on this page has
 * already moved it.
 *
 * Shared so the desktop column and the mobile line under the candidate's
 * name cannot drift apart. Null when the candidate has no campaign.
 */
function liveCampaignStrength(
  candidate: CandidateDetail,
  overrides: Record<string, number> | undefined
): number | null {
  if (candidate.campaignId != null && overrides?.[candidate.campaignId] != null) {
    return overrides[candidate.campaignId]!;
  }
  return candidate.campaignStrength ?? null;
}

interface PresidentialCandidateTableProps {
  sorted: CandidateDetail[];
  colorMap: Map<string, string>;
  tally: {
    totalVotes: Record<string, number>;
    turnSnapshots: { turn: number }[];
  };
  grandTotal: number;
  totalVotesCast: number;
  isEnded: boolean;
  electoralVotes: Record<string, number> | undefined;
  /** Seated president (may differ from EV leader after contingent resolution). */
  winnerCandidateId?: string | null;
  canEndorse: boolean | null | undefined;
  endorsedCandidateId: string | null;
  endorsing: boolean;
  onEndorse: (electionCandidateId: string) => void;
  canSupport: boolean | null | undefined;
  supporting: boolean;
  onSupport: (campaignId: string) => void;
  campaignStrengthOverrides?: Record<string, number>;
  /**
   * Whether to render the CS (campaign strength) column. Only the
   * presidential engine consumes campaignStrength, so the column is
   * suppressed for down-ballot races where the number has no vote effect.
   */
  showCampaignStrength?: boolean;
  /** The race, so a campaign link opens it in Campaign mode on the race page. */
  race?: { id: string; countryId: string };
}

export function PresidentialCandidateTable({
  sorted,
  colorMap,
  tally,
  grandTotal,
  totalVotesCast,
  isEnded,
  electoralVotes,
  winnerCandidateId = null,
  canEndorse,
  endorsedCandidateId,
  endorsing,
  onEndorse,
  canSupport,
  supporting,
  onSupport,
  campaignStrengthOverrides,
  showCampaignStrength = true,
  race,
}: PresidentialCandidateTableProps) {
  const hasTurns = tally.turnSnapshots.length > 0;
  const showElectoralVotes = electoralVotes !== undefined;

  return (
    <div className="rounded-xl border border-card-border bg-card overflow-hidden">
      <div
        className={`px-4 py-2 sm:px-5 sm:py-2.5 flex items-center justify-between text-body-sm font-medium ${
          isEnded
            ? "bg-success/10 border-b border-success/20 text-success"
            : "bg-primary/10 border-b border-primary/20 text-primary"
        }`}
      >
        <span className="flex items-center gap-2">
          <span className={`h-1.5 w-1.5 rounded-full ${isEnded ? "bg-success" : "bg-primary"}`} />
          {isEnded ? "Final results" : "Live tally"}
        </span>
        {hasTurns && (
          <span className="text-muted font-normal">
            {formatVotes(totalVotesCast)} votes · {countedTurns(tally.turnSnapshots)} turn
            {countedTurns(tally.turnSnapshots) !== 1 ? "s" : ""}
          </span>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-body lg:min-w-[720px]">
          <thead>
            <tr className="border-b border-card-border bg-background text-left text-body font-semibold text-foreground">
              <th className="px-3 py-3">#</th>
              <th className="px-3 py-3">Candidate</th>
              <th className="hidden px-3 py-3 lg:table-cell">Running mate</th>
              {showElectoralVotes && (
                <th className="px-3 py-3 text-right">
                  <GlossaryTerm
                    term="Electoral votes"
                    label="Electoral votes"
                    definition="Electoral votes won. A candidate needs a majority of the electoral college to win outright."
                  />
                </th>
              )}
              <th className="px-3 py-3 text-right">Vote share</th>
              <th className="px-3 py-3 text-right">Votes</th>
              <th className="hidden px-3 py-3 text-right lg:table-cell">
                <GlossaryTerm term="favorability" label="Favorability" />
              </th>
              <th className="hidden px-3 py-3 text-right lg:table-cell">
                <GlossaryTerm term="NPI" label="Natl influence" />
              </th>
              <th className="hidden px-3 py-3 text-right lg:table-cell">Cash</th>
              {showCampaignStrength && (
                <th className="hidden px-3 py-3 text-right lg:table-cell">
                  <GlossaryTerm
                    term="Campaign strength"
                    label="Campaign strength"
                    definition="Built up by players contributing to the campaign. It multiplies the candidate's votes, up to double at very high strength."
                  />
                </th>
              )}
              <th className="hidden px-3 py-3 text-center lg:table-cell">Endorsements</th>
              {canEndorse && <th className="px-3 py-3 text-center">Endorse</th>}
              {canSupport && <th className="px-3 py-3 text-center">Support</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-card-border">
            {sorted.map((c, i) => {
              const votes = tally.totalVotes[c.id] ?? 0;
              const pct = (votes / grandTotal) * 100;
              const ev = electoralVotes?.[c.id] ?? 0;
              const color = colorMap.get(c.id)!;
              const href = c.isNPP ? `/politicians/npp/${c.nppId}` : `/character/${c.characterId}`;
              const isWinner =
                isEnded && (winnerCandidateId != null ? c.id === winnerCandidateId : i === 0);

              return (
                <tr
                  key={c.id}
                  className={`transition-colors ${
                    c.isYou ? "bg-primary/5" : "hover:bg-background/50"
                  }`}
                >
                  <td className="px-3 py-3">
                    <span
                      className={`tabular-nums font-medium ${i === 0 ? "text-warning" : "text-muted"}`}
                    >
                      {i + 1}
                    </span>
                  </td>

                  <td className="px-3 py-3">
                    <div className="flex items-center gap-2">
                      <Avatar
                        url={c.avatarUrl}
                        name={c.characterName}
                        size="h-6 w-6"
                        borderKey={c.borderKey}
                        tintColor={c.tintColor}
                      />
                      <div className="min-w-0">
                        <Link
                          href={href}
                          className="font-semibold hover:text-primary transition-colors"
                        >
                          {c.characterName}
                        </Link>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-body-sm" style={{ color }}>
                            {c.partyName}
                          </span>
                          {c.isYou && (
                            <span className="rounded bg-primary/20 px-1.5 py-0.5 text-body-sm text-primary">
                              You
                            </span>
                          )}
                          {isWinner && (
                            <span className="rounded bg-warning/20 px-1.5 py-0.5 text-body-sm text-warning">
                              Winner
                            </span>
                          )}
                          {c.isNPP && (
                            <span className="rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-body-sm text-primary">
                              <NppAbbr />
                            </span>
                          )}
                          {c.campaignSuspended && (
                            <span
                              className="rounded bg-warning/20 px-1.5 py-0.5 text-body-sm text-warning"
                              title={
                                c.endorsementTargetWithdrawn
                                  ? "Endorsement target withdrew — transfers stopped"
                                  : c.endorsedCandidateName
                                    ? `Suspended — endorsing ${c.endorsedCandidateName}`
                                    : "Campaign suspended"
                              }
                            >
                              {c.endorsementTargetWithdrawn
                                ? "Suspended"
                                : c.endorsedCandidateName
                                  ? `Endorses ${c.endorsedCandidateName}`
                                  : "Suspended"}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    {/* The CS column is `lg:table-cell`, so on a phone the
                        figure and its contributors tooltip vanished entirely
                        while the Support button stayed: you could fund a
                        campaign without being shown what you were funding.
                        Restoring the column would push the table into a
                        sideways scroll, so the number rides under the name
                        instead. */}
                    {showCampaignStrength &&
                      liveCampaignStrength(c, campaignStrengthOverrides) != null && (
                        <div className="mt-1 text-body-sm text-muted lg:hidden">
                          CS{" "}
                          <span className="tabular-nums font-medium text-primary">
                            {formatCompactNumber(
                              liveCampaignStrength(c, campaignStrengthOverrides)!
                            ).toLowerCase()}
                          </span>{" "}
                          <CsInfoIcon campaignId={c.campaignId} />
                        </div>
                      )}
                  </td>

                  <td className="hidden px-3 py-3 text-body-sm text-muted lg:table-cell">
                    {c.runningMateName ?? "—"}
                  </td>

                  {showElectoralVotes && (
                    <td className="px-3 py-3 text-right">
                      <span className="font-bold tabular-nums text-heading" style={{ color }}>
                        {ev}
                      </span>
                    </td>
                  )}

                  <td className="px-3 py-3 text-right">
                    <span className="font-semibold tabular-nums" style={{ color }}>
                      {formatPercent(pct, 1)}
                    </span>
                  </td>

                  <td className="px-3 py-3 text-right tabular-nums text-muted text-body-sm">
                    {formatVotes(votes)}
                  </td>

                  <td className="hidden px-3 py-3 text-right lg:table-cell">
                    <span className="font-semibold tabular-nums text-body-sm text-warning">
                      {formatPercent(Math.round(c.favorability))}
                    </span>
                  </td>

                  <td className="hidden px-3 py-3 text-right lg:table-cell">
                    <span className="font-semibold tabular-nums text-body-sm text-info">
                      {formatCompactNumber(c.nationalInfluence)}
                    </span>
                  </td>

                  <td className="hidden px-3 py-3 text-right lg:table-cell">
                    {c.campaignFunds != null ? (
                      c.campaignId ? (
                        <Link
                          href={campaignPageHref({
                            campaignId: c.campaignId,
                            electionId: race?.id,
                            countryId: race?.countryId,
                          })}
                          className="font-mono font-semibold tabular-nums text-body-sm text-warning hover:underline transition-colors"
                        >
                          {formatFundsCompact(c.campaignFunds)}
                        </Link>
                      ) : (
                        <span className="font-mono font-semibold tabular-nums text-body-sm text-warning">
                          {formatFundsCompact(c.campaignFunds)}
                        </span>
                      )
                    ) : (
                      <span className="text-muted text-body-sm">—</span>
                    )}
                  </td>

                  {showCampaignStrength && (
                    <td className="hidden px-3 py-3 text-right lg:table-cell">
                      <span className="tabular-nums text-body-sm text-primary font-medium inline-flex items-center gap-1">
                        {liveCampaignStrength(c, campaignStrengthOverrides) != null ? (
                          <>
                            {formatCompactNumber(
                              liveCampaignStrength(c, campaignStrengthOverrides)!
                            ).toLowerCase()}{" "}
                            <CsInfoIcon campaignId={c.campaignId} />
                          </>
                        ) : (
                          "—"
                        )}
                      </span>
                    </td>
                  )}

                  <td className="hidden px-3 py-3 text-center lg:table-cell">
                    {c.endorsements.length > 0 ? (
                      <div className="flex items-center justify-center gap-1">
                        <span className="font-semibold text-body-sm text-warning">
                          {c.endorsements.length}
                        </span>
                        <svg
                          className="h-3 w-3 text-warning"
                          fill="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
                        </svg>
                      </div>
                    ) : (
                      <span className="text-muted text-body-sm">—</span>
                    )}
                  </td>

                  {canEndorse && (
                    <td className="px-3 py-3 text-center">
                      {c.isYou ? (
                        <span className="text-muted text-body-sm">—</span>
                      ) : (
                        <button
                          onClick={() => onEndorse(c.id)}
                          disabled={endorsing}
                          className={`rounded-md px-2.5 py-1 text-body-sm font-medium transition-colors ${
                            endorsedCandidateId === c.id
                              ? "bg-warning/20 text-warning border border-warning/40 hover:bg-error/20 hover:text-error hover:border-error/40"
                              : "bg-primary/10 text-primary border border-primary/30 hover:bg-primary/20 hover:border-primary/50"
                          } disabled:opacity-50`}
                        >
                          {endorsedCandidateId === c.id ? "Endorsed" : "Endorse"}
                        </button>
                      )}
                    </td>
                  )}

                  {canSupport && (
                    <td className="px-3 py-3 text-center">
                      {c.campaignId ? (
                        <button
                          onClick={() => onSupport(c.campaignId!)}
                          disabled={supporting}
                          className="rounded-md px-2.5 py-1 text-body-sm font-medium transition-colors bg-primary/10 text-primary border border-primary/30 hover:bg-primary/20 hover:border-primary/50 disabled:opacity-50"
                        >
                          Support
                        </button>
                      ) : (
                        <span className="text-muted text-body-sm">—</span>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Endorsements expansion */}
      {sorted.some((c) => c.endorsements.length > 0) && (
        <div className="border-t border-card-border p-4 bg-background/30">
          <div className="text-body-sm font-medium text-muted mb-3">Endorsements</div>
          <div className="grid gap-3 sm:grid-cols-2">
            {sorted
              .filter((c) => c.endorsements.length > 0)
              .map((c) => {
                const nppCount = c.endorsements.filter((e) => e.type === "npp").length;
                const playerCount = c.endorsements.filter((e) => e.type === "player").length;
                const summary = [
                  nppCount > 0 ? `${nppCount} NPP` : null,
                  playerCount > 0 ? `${playerCount} player` : null,
                ]
                  .filter(Boolean)
                  .join(", ");
                return (
                  <div key={c.id} className="text-body-sm">
                    <div className="flex items-center gap-1.5 mb-1">
                      <Link
                        href={
                          c.isNPP ? `/politicians/npp/${c.nppId}` : `/character/${c.characterId}`
                        }
                        className="font-semibold underline-offset-4 hover:underline"
                        style={{ color: colorMap.get(c.id)! }}
                      >
                        {c.characterName}
                      </Link>
                      <span className="text-muted opacity-60">· {summary}</span>
                    </div>
                    <div className="flex flex-wrap gap-x-2 gap-y-0.5">
                      {c.endorsements.map((e, i) => (
                        <span
                          key={e.type === "npp" ? e.nppId : (e.characterId ?? `player-${i}`)}
                          className="flex items-center gap-0.5"
                        >
                          {e.type === "npp" ? (
                            <Link
                              href={`/politicians/npp/${e.nppId}`}
                              className="text-warning hover:underline"
                            >
                              {e.nppName}
                            </Link>
                          ) : e.characterId ? (
                            <Link
                              href={`/character/${e.characterId}`}
                              className="text-info hover:underline"
                            >
                              {e.characterName}
                            </Link>
                          ) : (
                            <span className="text-info">{e.characterName}</span>
                          )}
                          <span
                            className={`text-body-sm px-1 rounded ${
                              e.type === "npp"
                                ? "text-warning bg-warning/10"
                                : "text-info bg-info/10"
                            }`}
                          >
                            {e.type === "npp" ? "NPP" : "player"}
                          </span>
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
          </div>
        </div>
      )}
    </div>
  );
}

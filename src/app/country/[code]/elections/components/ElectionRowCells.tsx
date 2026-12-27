"use client";

/**
 * Cell renderers for one race in the grouped elections list.
 *
 * These are deliberately small and flat. The rich presentation (polling donuts,
 * primary grids, per-party tallies) lives on the election detail page and in
 * `ElectionCard`, which the region tab still uses. A country can have hundreds
 * of live races at once, so the list itself has to stay scannable.
 */

import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import { StateFlag } from "@/components/StateFlag";
import { PartyLogo } from "@/components/PartyLogo";
import { Badge } from "@/components/ui/Badge";
import { useGameClock } from "@/contexts/useGameClock";
import type { CountryId } from "@/lib/constants/countriesCore";
import { partyUrl, regionUrl } from "@/lib/urls";
import { getTimerUrgencyStyle } from "@/lib/utils/formattersCore";
import type { CandidateDisplay, ElectionDisplay } from "@/lib/db/types/display";
import { isCompetitiveElection } from "@/app/elections/electionsHelpers";
import type { EntryAction } from "@/lib/elections/entryEligibility";
import { isGeneralOnlyElection } from "@/lib/elections/rules/generalOnly";
import { formatElectionTypeLabel, isByElectionType } from "@/lib/utils/electionLabels";
import { formatRaceRegion } from "@/lib/utils/raceLocationLabel";
import { relevantDeadlineTurn } from "../electionsSelectors";
import { CLOSE_RACE_RULE_TEXT } from "@/lib/elections/rules/closeRace";

const CLASS_ROMAN: Record<number, string> = { 1: "I", 2: "II", 3: "III" };

/**
 * Region plus any class/seat qualifier, e.g. "Connecticut · Class I". A
 * by-election shares its office section and region with the regular race,
 * so it is tagged to tell the two rows apart.
 */
export function RegionCell({
  election,
  showElectionType = false,
}: {
  election: ElectionDisplay;
  showElectionType?: boolean;
}) {
  const countryId = election.countryId as CountryId;
  const regionName = formatRaceRegion(election.state, countryId);
  const cls = election.senateClass ?? election.chamberClass ?? null;
  const seats = election.totalSeats && election.totalSeats > 1 ? election.totalSeats : null;
  const isNational = election.state.toUpperCase() === election.countryId.toUpperCase();

  return (
    <div className="min-w-0">
      {showElectionType && (
        <span className="mr-2 font-medium text-foreground">
          {formatElectionTypeLabel(election.electionType, countryId)}
          <span className="mx-1.5 text-muted opacity-60">·</span>
        </span>
      )}
      {isNational ? (
        <span className="font-medium text-foreground">{regionName}</span>
      ) : (
        <Link
          href={regionUrl(election.countryId, election.state)}
          className="inline-flex items-center gap-1.5 font-medium text-foreground hover:text-primary hover:underline"
        >
          <StateFlag stateId={election.state} size="sm" />
          <span>{regionName}</span>
        </Link>
      )}
      {isByElectionType(election.electionType) && (
        <span className="ml-2">
          <Chip tone="info">By-election</Chip>
        </span>
      )}
      {cls != null && (
        <span className="ml-2 text-body-sm text-muted">Class {CLASS_ROMAN[cls] ?? cls}</span>
      )}
      {seats != null && <span className="ml-2 text-body-sm text-muted">{seats} seats</span>}
    </div>
  );
}

/**
 * What stage the race is at, in the player's terms.
 *
 * "Filing open" is the important one. At the start of an iteration every race
 * has zero candidates, and the old card said "No registered candidates", which
 * reads as broken rather than as an invitation.
 */
export function PhaseCell({ election }: { election: ElectionDisplay }) {
  const contested = election.candidates.length > 0;

  if (election.status === "upcoming") {
    return <Chip tone="info">Not open yet</Chip>;
  }
  if (election.status === "completed") {
    return <Chip tone="muted">Completed</Chip>;
  }
  if (isGeneralOnlyElection(election)) {
    return contested ? (
      <Chip tone="success">General</Chip>
    ) : (
      <Chip tone="success">General · Filing open</Chip>
    );
  }
  if (election.inPrimary) {
    return contested ? (
      <Chip tone="warning">Primary</Chip>
    ) : (
      <Chip tone="success">Filing open</Chip>
    );
  }
  return contested ? <Chip tone="success">General</Chip> : <Chip tone="success">Filing open</Chip>;
}

function Chip({
  tone,
  children,
}: {
  tone: "info" | "warning" | "success" | "muted";
  children: React.ReactNode;
}) {
  const cls =
    tone === "info"
      ? "bg-info/10 border-info/25 text-info"
      : tone === "warning"
        ? "bg-warning/10 border-warning/25 text-warning"
        : tone === "success"
          ? "bg-success/10 border-success/25 text-success"
          : "bg-muted/10 border-muted/25 text-muted";
  return (
    <span
      className={`inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-body-sm font-medium ${cls}`}
    >
      {children}
    </span>
  );
}

/**
 * Turn-based countdown to whichever deadline matters now.
 *
 * Turns lead, not wall-clock dates: turns freeze when the game pauses, so a date
 * can drift away from the deadline the engine will actually act on.
 */
export function DeadlineCell({ election }: { election: ElectionDisplay }) {
  const clock = useGameClock();
  const turn = relevantDeadlineTurn(election);
  if (turn == null) return <span className="text-body-sm text-muted">No deadline</span>;

  const timer = clock.formatRemainingTurns(turn);
  return (
    <div className="min-w-0">
      <div className={`text-body font-medium tabular-nums ${getTimerUrgencyStyle(timer.urgency)}`}>
        {timer.text}
      </div>
    </div>
  );
}

/** How many party leaders the list shows before collapsing the rest. */
const MAX_PRIMARY_LEADERS_SHOWN = 3;

/**
 * Candidate count, or who is ahead.
 *
 * Each party primary sums to 100 on its own, so a primary race has no single
 * leader. It shows each party's front-runner, labelled by party. A single
 * candidate with nobody against them is marked uncontested.
 */
export function FieldCell({ election }: { election: ElectionDisplay }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <FieldCellBody election={election} />
      <IncumbentNote election={election} />
    </div>
  );
}

/** Says so when the sitting officeholder is not defending their seat. */
function IncumbentNote({ election }: { election: ElectionDisplay }) {
  const inc = election.incumbent;
  if (!inc || inc.running !== false || election.status === "completed") return null;
  return (
    <span className="truncate text-body-sm text-muted">
      Incumbent {inc.name} not running{inc.notRunningReason ? `: ${inc.notRunningReason}` : ""}
    </span>
  );
}

function candidateHref(cand: CandidateDisplay | undefined): string | null {
  if (!cand) return null;
  if (cand.isNPP) return cand.nppId ? `/politicians/npp/${cand.nppId}` : null;
  return cand.characterId ? `/character/${cand.characterId}` : null;
}

function FieldCellBody({ election }: { election: ElectionDisplay }) {
  const count = election.candidates.length;
  const polling = election.polling;
  const primaryLeaders = polling?.source === "primary" ? (polling.primaryLeaders ?? []) : [];
  const candidateById = new Map(election.candidates.map((c) => [c.id, c]));

  if (count === 0) {
    return <span className="text-body text-muted">Nobody yet</span>;
  }

  if (primaryLeaders.length > 0) {
    const shown = primaryLeaders.slice(0, MAX_PRIMARY_LEADERS_SHOWN);
    const hidden = primaryLeaders.length - shown.length;
    return (
      <div className="flex min-w-0 flex-col gap-1">
        {shown.map((l) => {
          const cand = candidateById.get(l.candidateId);
          const href = candidateHref(cand);
          return (
            <div key={l.partyId} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              {cand ? (
                <Avatar
                  url={cand.avatarUrl}
                  name={l.name}
                  size="h-5 w-5"
                  borderKey={cand.borderKey}
                  tintColor={cand.tintColor}
                />
              ) : (
                <PartyLogo
                  partyId={l.partyId}
                  partyColor={l.partyColor}
                  countryId={election.countryId as CountryId}
                  size="h-3 w-3"
                />
              )}
              {href ? (
                <Link
                  href={href}
                  className="truncate text-body font-medium text-foreground hover:text-primary hover:underline"
                >
                  {l.name}
                </Link>
              ) : (
                <span className="truncate text-body text-foreground">{l.name}</span>
              )}
              {cand?.isNPP && (
                <Badge color="default" variant="tag">
                  NPP
                </Badge>
              )}
              <Link
                href={partyUrl(election.countryId, l.partyId)}
                className="shrink-0 text-body-sm text-muted hover:text-foreground hover:underline"
              >
                {l.fieldSize === 1 ? "Uncontested" : `${l.sharePct.toFixed(0)}%`} in {l.partyName}{" "}
                primary
              </Link>
            </div>
          );
        })}
        {hidden > 0 && <span className="text-body-sm text-muted">+{hidden} more parties</span>}
        {primaryLeaders.length === 1 && (
          // Without this line a one-party race looked like a row missing its
          // other half.
          <span className="text-body-sm text-muted">No other party has filed</span>
        )}
      </div>
    );
  }

  const leaderId = polling?.leaderId ?? null;
  if (leaderId) {
    const share = polling?.sharesPct?.[leaderId];
    const color = polling?.candidatePartyColors?.[leaderId] ?? "var(--muted)";
    const cand = candidateById.get(leaderId);
    const href = candidateHref(cand);
    const leaderPartyId = polling?.leaderParty ?? cand?.party;
    return (
      <div className="flex min-w-0 items-center gap-2">
        {cand ? (
          <Avatar
            url={cand.avatarUrl}
            name={polling?.leaderName ?? cand.characterName}
            size="h-5 w-5"
            borderKey={cand.borderKey}
            tintColor={cand.tintColor}
          />
        ) : (
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: color }}
            aria-hidden
          />
        )}
        {href ? (
          <Link
            href={href}
            className="truncate text-body font-medium text-foreground hover:text-primary hover:underline"
          >
            {polling?.leaderName ?? "Leading"}
          </Link>
        ) : (
          <span className="truncate text-body text-foreground">
            {polling?.leaderName ?? "Leading"}
          </span>
        )}
        {cand?.isNPP && (
          <Badge color="default" variant="tag">
            NPP
          </Badge>
        )}
        {leaderPartyId && leaderPartyId !== "independent" && (
          <Link
            href={partyUrl(election.countryId, leaderPartyId)}
            className="shrink-0"
            title={polling?.candidatePartyNames?.[leaderId] ?? leaderPartyId}
          >
            <PartyLogo
              partyId={leaderPartyId}
              partyColor={color}
              countryId={election.countryId as CountryId}
              size="h-3 w-3"
            />
          </Link>
        )}
        {count === 1 ? (
          <span className="shrink-0 text-body-sm text-muted">Uncontested</span>
        ) : (
          typeof share === "number" && (
            <span className="shrink-0 text-body-sm tabular-nums text-muted">
              {share.toFixed(0)}%
            </span>
          )
        )}
        {isCompetitiveElection(election) && (
          <span className="shrink-0 text-body-sm text-warning" title={CLOSE_RACE_RULE_TEXT}>
            Close
          </span>
        )}
      </div>
    );
  }

  return (
    <span className="text-body text-foreground">
      {count === 1 ? "1 candidate, uncontested" : `${count} candidates`}
    </span>
  );
}

/** Enter, withdraw, or a link through to the full race. */
export function RaceActions({
  election,
  href,
  action,
  isLoading,
  onEnter,
  onWithdraw,
}: {
  election: ElectionDisplay;
  href: string;
  action: EntryAction;
  isLoading: boolean;
  onEnter: (electionId: string) => void;
  onWithdraw: (electionId: string) => void;
}) {
  return (
    <div className="flex items-center justify-end gap-2">
      <Link
        href={href}
        className="rounded-lg border border-card-border px-2.5 py-1.5 text-body-sm font-medium text-muted transition-colors hover:text-foreground"
      >
        View
      </Link>
      {action === "withdraw" && (
        <button
          onClick={() => onWithdraw(election.id)}
          disabled={isLoading}
          className="rounded-lg border border-error/40 bg-error/10 px-2.5 py-1.5 text-body-sm font-medium text-error transition-colors hover:bg-error/20 disabled:opacity-40"
        >
          {isLoading ? "Working" : "Withdraw"}
        </button>
      )}
      {action === "enter" && (
        <button
          onClick={() => onEnter(election.id)}
          disabled={isLoading}
          className="rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1.5 text-body-sm font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-40"
        >
          {isLoading ? "Joining" : "Enter race"}
        </button>
      )}
      {action === "blocked" && (
        <span
          className="text-body-sm italic text-muted"
          title="Resolution for this race type is still being built, so it resolves vacant for now"
        >
          Filing closed
        </span>
      )}
    </div>
  );
}

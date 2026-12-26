"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { OfficeholderPortrait } from "@/components/OfficeholderPortrait";
import { Badge } from "@/components/ui/Badge";
import { PartyChip } from "@/app/congress/components/CongressShared";
import { CabinetVoteRow } from "@/app/whitehouse/cabinet/components/CabinetVoteRow";
import { CabinetNominateModal } from "@/app/whitehouse/cabinet/components/CabinetNominateModal";
import type { CabinetGroup } from "@/lib/constants/cabinetPositionGroups";
import { cabinetSenateVoteSummary } from "@/lib/cabinet/senateVoteSummary";
import type { Position, PositionMember, PresidentialCabinetState } from "./usePresidentialCabinet";

type RosterFilter = "all" | "filled" | "vacant" | "attention";

/** An office above the cabinet (President, Vice President) shown in the same table. */
export interface LeadOfficeRow {
  key: string;
  office: string;
  /** Small line under the office name ("Elected by the Electoral College"). */
  note?: string;
  holder: {
    name: string;
    href?: string;
    avatarUrl?: string | null;
    partyId?: string;
    partyName?: string;
    partyColor?: string;
  } | null;
  status: { label: string; tone: StatusTone };
  /** Extra line under the status ("since January, Week 3, 1994"). */
  statusNote?: string;
  actions?: ReactNode;
}

type StatusTone = "success" | "warning" | "info" | "default";

const EXECUTIVE_OFFICE = "Executive Office";
const GROUP_ORDER: string[] = [
  EXECUTIVE_OFFICE,
  "Security & Foreign",
  "Economy",
  "Society",
  "Domestic",
  "Nations",
];

function getOrdinal(n: number): string {
  const suffixes = ["th", "st", "nd", "rd"];
  const value = n % 100;
  return `${n}${suffixes[(value - 20) % 10] || suffixes[value] || suffixes[0]}`;
}

/**
 * The administration as one grouped table: the elected executive and its
 * White House staff on top, then every cabinet seat under its policy bucket.
 * One row per office with holder, party, status and the President's controls,
 * so a vacancy, a pending Senate vote or an acting caretaker reads at a glance
 * instead of across a wall of cards.
 */
export function AdministrationTable({
  cabinet,
  leadRows = [],
  title,
  description,
  headerAction,
}: {
  cabinet: PresidentialCabinetState;
  leadRows?: LeadOfficeRow[];
  title: string;
  description?: ReactNode;
  headerAction?: ReactNode;
}) {
  const { data, countryId } = cabinet;
  const code = countryId.toLowerCase();
  const positions = data?.positions ?? [];
  const [filter, setFilter] = useState<RosterFilter>("all");

  // A roster with no real grouping (every seat "Centre") reads as one block.
  const distinctGroups = new Set(positions.map((position) => position.group ?? "Centre"));
  const grouped = distinctGroups.size > 1;
  const groupLabel = (group: CabinetGroup | undefined) =>
    !grouped ? "Cabinet" : (group ?? "Centre") === "Centre" ? EXECUTIVE_OFFICE : group!;

  const filled = positions.filter((position) => position.member).length;
  const vacantCount = positions.filter((position) => !position.member).length;
  const pendingVotes = cabinet.activeNominations.length;
  const attentionCount = positions.filter(
    (position) =>
      position.member?.acting || (!position.member && position.nomination?.status === "active")
  ).length;

  const matchesFilter = (position: Position): boolean => {
    if (filter === "filled") return Boolean(position.member);
    if (filter === "vacant") return !position.member;
    if (filter === "attention") {
      return Boolean(
        position.member?.acting || (!position.member && position.nomination?.status === "active")
      );
    }
    return true;
  };

  // Track total/filled counts per group before filtering so headers show true fill ratio.
  const sectionTotals = new Map<string, { filled: number; total: number }>();
  for (const position of positions) {
    const label = groupLabel(position.group);
    const current = sectionTotals.get(label) ?? { filled: 0, total: 0 };
    current.total += 1;
    if (position.member) current.filled += 1;
    sectionTotals.set(label, current);
  }

  const sections = new Map<string, Position[]>();
  if (leadRows.length > 0 && filter === "all") sections.set(EXECUTIVE_OFFICE, []);
  for (const position of [...positions].sort((a, b) => a.order - b.order)) {
    if (!matchesFilter(position)) continue;
    const label = groupLabel(position.group);
    sections.set(label, [...(sections.get(label) ?? []), position]);
  }
  const orderedSections = [...sections.entries()].sort(
    ([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)
  );

  function actingTurnsLeft(member: PositionMember): number | null {
    if (!member.acting || member.actingExpiresOnTurn == null) return null;
    const turn = data?.currentTurn;
    if (turn == null) return null;
    return Math.max(0, member.actingExpiresOnTurn - turn);
  }

  function seatStatus(position: Position): { label: string; tone: StatusTone; note?: ReactNode } {
    const member = position.member;
    if (member?.acting) {
      const left = actingTurnsLeft(member);
      return {
        label: "Acting",
        tone: "warning",
        note: left !== null ? `${left} turns remaining` : undefined,
      };
    }
    if (member) {
      return position.appointedWithoutConfirmation
        ? { label: "Appointed", tone: "default" }
        : { label: "Confirmed", tone: "default" };
    }
    if (position.nomination?.status === "active") {
      if (position.appointedWithoutConfirmation) {
        return { label: "Starts next turn", tone: "info" };
      }
      const n = position.nomination;
      return {
        label: "Senate vote",
        tone: "info",
        note: (
          <>
            {n.votesFor} for, {n.votesAgainst} against
            <br />
            {cabinetSenateVoteSummary(n.votesFor, n.votesAgainst)}
          </>
        ),
      };
    }
    return {
      label: "Vacant",
      tone: "default",
      note: position.lastNominationNote ?? undefined,
    };
  }

  function seatActions(position: Position): ReactNode {
    const buttons: ReactNode[] = [];
    // The holder's own action. Fire below is the President's, so a viewer who
    // neither sits in this seat nor leads the executive gets no controls at all.
    if (data?.myPositionId === position.id) {
      buttons.push(
        <RowButton
          key="resign"
          disabled={cabinet.submitting}
          onClick={() => cabinet.handleResign(position.id)}
        >
          {cabinet.submitting ? "..." : "Resign"}
        </RowButton>
      );
    }
    if (!data?.isPresident) return buttons.length > 0 ? buttons : null;
    const directSeat = position.appointedWithoutConfirmation === true;
    const nominateLabel = directSeat ? "Appoint" : "Nominate";
    const actingAllowed = data.actingEnabled && !directSeat;
    if (position.member) {
      buttons.push(
        <RowButton
          key="fire"
          tone="error"
          disabled={cabinet.submitting}
          onClick={() => cabinet.handleFire(position.id)}
        >
          {cabinet.submitting ? "..." : "Fire"}
        </RowButton>
      );
    }
    // An acting holder does not block confirmation: nominating sends the seat
    // to the Senate and confirming replaces the caretaker, so the President is
    // not pushed toward firing first.
    if (!position.member || position.member.acting) {
      buttons.unshift(
        <RowButton key="nominate" onClick={() => cabinet.openNominateModal(position.id)}>
          {position.nomination && !position.member ? "Replace nomination" : nominateLabel}
        </RowButton>
      );
      if (actingAllowed && !position.member) {
        buttons.push(
          <RowButton
            key="acting"
            disabled={position.actingChargeSpent === true}
            onClick={() => cabinet.openActingModal(position.id)}
          >
            Appoint acting
          </RowButton>
        );
      }
    }
    return buttons;
  }

  const filterPills: Array<{ key: RosterFilter; label: string; count: number }> = [
    { key: "all", label: "All", count: positions.length },
    { key: "filled", label: "Filled", count: filled },
    { key: "vacant", label: "Vacant", count: vacantCount },
    ...(attentionCount > 0
      ? [{ key: "attention" as const, label: "Pending / Acting", count: attentionCount }]
      : []),
  ];

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-body font-semibold text-foreground">{title}</h2>
          <p className="mt-0.5 text-body-sm text-muted">
            {description ?? (
              <>
                {filled} of {positions.length} cabinet seats filled
                {pendingVotes > 0 &&
                  ` · ${pendingVotes} awaiting Senate vote${pendingVotes === 1 ? "" : "s"}`}
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data?.isPresident && (
            <RowButton tone="primary" onClick={() => cabinet.openNominateModal()}>
              Fill a seat
            </RowButton>
          )}
          {headerAction}
        </div>
      </div>

      {positions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter seats">
          {filterPills.map((pill) => {
            const active = filter === pill.key;
            return (
              <button
                key={pill.key}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(pill.key)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-body-sm font-medium transition-colors ${
                  active
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-card-border bg-card text-muted hover:bg-card-elevated hover:text-foreground"
                }`}
              >
                {pill.label}
                <span className="font-mono text-body-sm opacity-80">{pill.count}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-card-border bg-card shadow-card">
        <table className="w-full min-w-[640px] border-collapse text-body">
          <thead>
            <tr className="border-b border-card-border bg-card-muted text-left text-body-sm font-medium text-muted">
              <th scope="col" className="min-w-[180px] w-[32%] px-4 py-2.5 font-medium">
                Office
              </th>
              <th scope="col" className="min-w-[180px] px-3 py-2.5 font-medium">
                Officeholder
              </th>
              <th scope="col" className="hidden px-3 py-2.5 font-medium md:table-cell">
                Party
              </th>
              <th scope="col" className="min-w-[140px] px-3 py-2.5 font-medium">
                Status
              </th>
              <th scope="col" className="relative min-w-[120px] px-4 py-2.5 text-right font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          {cabinet.loading && !data ? (
            <tbody>
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-body italic text-muted">
                  Loading the administration...
                </td>
              </tr>
            </tbody>
          ) : orderedSections.length === 0 ? (
            <tbody>
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-body text-muted">
                  No seats match this filter.
                </td>
              </tr>
            </tbody>
          ) : (
            orderedSections.map(([label, seats], sectionIndex) => {
              const totals = sectionTotals.get(label);
              return (
                <tbody key={label}>
                  <tr>
                    <th
                      scope="colgroup"
                      colSpan={5}
                      className={`bg-card-muted/50 px-4 py-1.5 text-left text-body-sm font-semibold uppercase tracking-wider text-muted/80 ${
                        sectionIndex > 0 ? "border-t border-card-border" : ""
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span>{label}</span>
                        {totals && totals.total > 0 && (
                          <span className="font-mono text-body-sm font-normal normal-case tracking-normal text-muted">
                            {totals.filled} / {totals.total} filled
                          </span>
                        )}
                      </div>
                    </th>
                  </tr>
                  {label === EXECUTIVE_OFFICE &&
                    leadRows.map((row) => (
                      <OfficeRow
                        key={row.key}
                        office={<span className="font-semibold text-foreground">{row.office}</span>}
                        note={row.note}
                        holder={row.holder}
                        countryId={countryId}
                        status={row.status}
                        statusNote={row.statusNote}
                        actions={row.actions}
                      />
                    ))}
                  {seats.map((position) => {
                    const status = seatStatus(position);
                    const member = position.member;
                    const nominee =
                      !member && position.nomination?.status === "active"
                        ? position.nomination
                        : null;
                    const chargeNote =
                      data?.isPresident &&
                      data.actingEnabled &&
                      !member &&
                      !position.appointedWithoutConfirmation &&
                      position.actingChargeSpent ? (
                        <span className="block text-body-sm leading-snug text-muted">
                          Acting appointment used. It can only be filled by confirmation now.
                        </span>
                      ) : null;
                    return (
                      <OfficeRow
                        key={position.id}
                        office={
                          <Link
                            href={`/country/${code}/executive/cabinet/${position.id}/office`}
                            className="group inline-flex items-center gap-1 font-medium text-foreground transition-colors hover:text-primary"
                          >
                            <span>{position.name}</span>
                            <span
                              aria-hidden
                              className="text-muted/60 transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                            >
                              →
                            </span>
                          </Link>
                        }
                        note={
                          position.outsideSuccession
                            ? "Serves at the President's pleasure"
                            : `${getOrdinal(position.order)} in line`
                        }
                        holder={
                          member
                            ? {
                                name: member.characterName,
                                href: member.isNPP
                                  ? member.sequentialId != null || member.nppId
                                    ? `/politicians/npp/${member.sequentialId ?? member.nppId}`
                                    : undefined
                                  : member.characterId
                                    ? `/character/${member.sequentialId ?? member.characterId}`
                                    : undefined,
                                avatarUrl: member.avatarUrl,
                                borderKey: member.borderKey,
                                tintColor: member.tintColor,
                                isNPP: member.isNPP,
                                partyId: member.party,
                                partyName: member.partyName,
                                partyColor: member.partyColor,
                                partyLogoUrl: member.partyLogoUrl,
                              }
                            : null
                        }
                        nominee={
                          nominee
                            ? {
                                name: nominee.nomineeCharacterName,
                                partyId: nominee.nomineeParty,
                                partyName: nominee.nomineePartyName,
                                partyColor: nominee.nomineePartyColor,
                              }
                            : null
                        }
                        countryId={countryId}
                        status={status}
                        statusNote={
                          <>
                            {status.note}
                            {chargeNote}
                          </>
                        }
                        actions={seatActions(position)}
                      />
                    );
                  })}
                </tbody>
              );
            })
          )}
        </table>
      </div>

      {data?.isSenator && cabinet.activeNominations.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-info/30 bg-card">
          <div className="border-b border-card-border bg-info/5 px-4 py-2 text-body-sm font-semibold text-foreground">
            Your Senate votes
            <span className="ml-2 font-normal text-muted">
              24-hour simple-majority confirmation
            </span>
          </div>
          <table className="w-full min-w-[560px] border-collapse text-body">
            <tbody>
              {cabinet.activeNominations.map((position) => (
                <CabinetVoteRow
                  key={position.nomination!.id}
                  positionName={position.name}
                  nomination={position.nomination!}
                  isSenator={data.isSenator}
                  onVote={cabinet.handleVote}
                  votingId={cabinet.votingId}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && (
        <>
          <CabinetNominateModal
            open={cabinet.nominateModal}
            positions={data.positions}
            characters={cabinet.characters}
            npps={cabinet.npps}
            mode={cabinet.nomineeMode}
            onModeChange={cabinet.setNomineeMode}
            selectedPositionId={cabinet.selectedPositionId}
            selectedCharId={cabinet.selectedCharId}
            selectedNppId={cabinet.selectedNppId}
            onNppChange={cabinet.setSelectedNppId}
            message={cabinet.nominateError}
            submitting={cabinet.submitting}
            onPositionChange={cabinet.setSelectedPositionId}
            onCharChange={cabinet.setSelectedCharId}
            // Confirmation replaces an acting holder at once, so acting-held
            // seats stay nominatable. The acting picker below must NOT set this:
            // installing an acting secretary requires a vacant seat.
            includeActingHeld
            description={
              data.positions.find((p) => p.id === cabinet.selectedPositionId)
                ?.appointedWithoutConfirmation
                ? "This seat needs no Senate vote. Your appointee takes office at the next turn."
                : undefined
            }
            onSubmit={cabinet.handleNominate}
            onCancel={cabinet.closeNominateModal}
          />

          <CabinetNominateModal
            open={cabinet.actingModal}
            positions={data.positions.filter((p) => !p.appointedWithoutConfirmation)}
            characters={cabinet.characters}
            selectedPositionId={cabinet.selectedPositionId}
            selectedCharId={cabinet.selectedCharId}
            message={cabinet.nominateError}
            submitting={cabinet.submitting}
            onPositionChange={cabinet.setSelectedPositionId}
            onCharChange={cabinet.setSelectedCharId}
            onSubmit={cabinet.handleAppointActing}
            title="Appoint an acting secretary"
            description={`An acting secretary takes the seat at once, with no Senate vote. They have the same departmental powers as a confirmed secretary. The appointment ends after ${data.actingTenureTurns ?? 24} turns, and you get only one per office per term.`}
            submitLabel="Appoint"
            nomineeLabel="Appointee"
            pendingNominationLabel=" (confirmation pending)"
            onCancel={cabinet.closeActingModal}
          />
        </>
      )}
    </section>
  );
}

function rank(label: string): number {
  const index = GROUP_ORDER.indexOf(label);
  return index === -1 ? GROUP_ORDER.length : index;
}

interface RowHolder {
  name: string;
  href?: string;
  avatarUrl?: string | null;
  borderKey?: string | null;
  tintColor?: string | null;
  isNPP?: boolean;
  partyId?: string;
  partyName?: string;
  partyColor?: string;
  partyLogoUrl?: string | null;
}

function OfficeRow({
  office,
  note,
  holder,
  nominee,
  countryId,
  status,
  statusNote,
  actions,
}: {
  office: ReactNode;
  note?: string;
  holder: RowHolder | null;
  nominee?: RowHolder | null;
  countryId: PresidentialCabinetState["countryId"];
  status: { label: string; tone: StatusTone };
  statusNote?: ReactNode;
  actions?: ReactNode;
}) {
  const party = holder ?? nominee ?? null;
  const rowTone =
    status.tone === "warning"
      ? "border-l-2 border-l-warning"
      : status.tone === "info"
        ? "border-l-2 border-l-info bg-info/5"
        : status.label === "Vacant"
          ? "border-l-2 border-l-transparent bg-card-muted/20"
          : "border-l-2 border-l-transparent";
  return (
    <tr
      className={`border-t border-card-border/50 align-middle transition-colors hover:bg-card-muted/40 ${rowTone}`}
    >
      <td className="px-4 py-2.5">
        <div className="leading-snug">{office}</div>
        {note && <div className="mt-0.5 text-body-sm text-muted">{note}</div>}
      </td>
      <td className="px-3 py-2.5">
        {nominee && !holder ? (
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="h-8 w-8 shrink-0 rounded-lg border border-dashed border-card-border"
            />
            <span className="min-w-0 wrap-anywhere text-muted">
              <span className="text-body-sm">Nominee </span>
              <span className="font-medium text-foreground/80">{nominee.name}</span>
            </span>
          </div>
        ) : (
          <OfficeholderPortrait
            compact
            holder={holder}
            detail={holder?.isNPP ? "(NPP)" : undefined}
          />
        )}
      </td>
      <td className="hidden whitespace-nowrap px-3 py-2.5 md:table-cell">
        {party?.partyName && party.partyColor ? (
          <PartyChip
            partyName={party.partyName}
            partyColor={party.partyColor}
            partyId={party.partyId}
            logoUrl={party.partyLogoUrl}
            countryId={countryId}
          />
        ) : (
          <span className="text-muted/50">-</span>
        )}
      </td>
      <td className="px-3 py-2.5">
        {status.label === "Vacant" ? (
          <span className="text-body-sm text-muted">Vacant</span>
        ) : (
          <Badge color={status.tone} variant="tag">
            {status.label}
          </Badge>
        )}
        {statusNote && (
          <div className="mt-1 text-body-sm leading-snug text-muted">{statusNote}</div>
        )}
      </td>
      <td className="px-4 py-2.5">
        <div className="flex flex-wrap items-center justify-end gap-1.5">{actions}</div>
      </td>
    </tr>
  );
}

function RowButton({
  children,
  onClick,
  disabled,
  tone = "default",
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  tone?: "default" | "error" | "primary";
}) {
  const toneClass =
    tone === "error"
      ? "border-error/30 text-error hover:bg-error/10"
      : tone === "primary"
        ? "border-primary/40 text-primary hover:bg-primary/10"
        : "border-card-border text-foreground hover:bg-card-elevated";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`whitespace-nowrap rounded-md border px-2.5 py-1 text-body-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${toneClass}`}
    >
      {children}
    </button>
  );
}

"use client";

import { Suspense, useState, useEffect, useCallback, use } from "react";
import Link from "next/link";
import { CoalitionIdentityForm } from "./CoalitionIdentityForm";
import { CoalitionLogo } from "@/components/CoalitionLogo";
import { CountryFlag } from "@/components/CountryFlag";
import { DiscordInviteButton } from "@/components/DiscordInviteButton";
import { GameMonthTime } from "@/components/time/GameMonthTime";
import { PartyLogo } from "@/components/PartyLogo";
import { PartyRegimeBadge } from "@/components/parties/PartyRegimeBadge";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { TabRowSkeleton } from "@/components/ui/loading-skeletons";
import { useConfirmDialog } from "@/hooks/useConfirmDialog";
import { useToast } from "@/contexts/ToastContext";
import { useGameClock } from "@/contexts/useGameClock";
import { CoalitionPrioritiesPanel } from "@/app/country/[code]/parties/components/CoalitionPrioritiesPanel";
import { parseCountryParam } from "@/lib/country/parseCountryParam";
import { getPartyRoleLabel } from "@/lib/parties/partyRoleLabels";
import type { PartyLeadershipTitles } from "@/lib/db/types/party";
import { coalitionApiUrl, countryUrl, partiesApiUrl } from "@/lib/urls";
import type { CountryId } from "@/lib/constants/countriesCore";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import { PlainPositionLabel } from "@/components/party/PlainPositionLabel";
import {
  PARTY_PAGE_TITLE_CLASS,
  PARTY_VALUE_CLASS,
  PartyStat,
  PartyStatsRow,
  PartySwatch,
} from "@/components/party/partyPageStyles";
import type { CoalitionDetail } from "@/lib/coalitions/types";
import { normalizeDiscordInviteUrl } from "@/lib/discord/invite";
import { apiErrorText } from "@/lib/errors/catalog";

type TabId = "overview" | "parties" | "priorities" | "chair-office" | "admin";

interface UserCharacter {
  id: string;
  name: string;
  party?: string;
  partySequentialId?: number;
  countryId?: string;
  isPartyChair?: boolean;
  isNationalChair?: boolean;
  coalitionId?: string | null;
}

interface UserData {
  id: string;
  username: string;
  isAdmin: boolean;
  hasCharacter: boolean;
  character?: UserCharacter;
}

interface PartyListItem {
  id: string;
  sequentialId: number;
  name: string;
  abbreviation: string;
  color: string;
  logoUrl?: string;
  coalitionId?: string | null;
  countryId: "US" | "UK" | "DE" | "CN";
  chair?: { id: string; name: string } | null;
  leadershipTitles?: PartyLeadershipTitles;
  regimeStatus?: "ruling" | "approved" | "banned" | null;
}

const getCoalitionMemberKey = (member: { partyId: number; joinedAt: string }, index: number) =>
  `${member.partyId}-${member.joinedAt}-${index}`;

const getCoalitionInviteKey = (invite: { partyId: number; invitedAt: string }, index: number) =>
  `${invite.partyId}-${invite.invitedAt}-${index}`;

const getCoalitionJoinRequestKey = (
  request: { partyId: number; requestedAt: string },
  index: number
) => `${request.partyId}-${request.requestedAt}-${index}`;

const getPartyListItemKey = (party: PartyListItem, index: number) => `${party.id}-${index}`;

// Full-page skeleton mirroring the coalition layout: back link, header card
// with stats strip, tabs, and the overview leadership list.
function CoalitionPageSkeleton() {
  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-5xl px-6 py-8 space-y-6 overflow-x-hidden">
        {/* Back link */}
        <Skeleton className="h-4 w-24" />

        {/* Header card */}
        <div className="rounded-xl border border-card-border bg-card overflow-hidden">
          <div className="px-6 py-5 flex items-center gap-4 border-b border-card-border">
            <Skeleton className="h-14 w-14 rounded-full shrink-0" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-7 w-56" />
              <Skeleton className="h-4 w-36" />
            </div>
          </div>
          {/* Stats strip */}
          <div className="flex items-center overflow-x-auto divide-x divide-card-border">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="p-4 flex flex-col min-w-[110px] space-y-1.5">
                <Skeleton className="h-2.5 w-16" />
                <Skeleton className="h-5 w-20" />
              </div>
            ))}
          </div>
        </div>

        {/* Tabs */}
        <TabRowSkeleton count={3} />

        {/* Leadership list */}
        <div className="rounded-xl border border-card-border bg-card p-6 space-y-3 min-h-[280px]">
          <Skeleton className="h-5 w-44 mb-4" />
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="flex items-center gap-4 rounded-lg border border-card-border bg-background p-3"
            >
              <Skeleton className="h-8 w-8 rounded-full shrink-0" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-4 w-48" />
                <Skeleton className="h-3 w-32" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function CoalitionDetailClient({
  code,
  id,
  initialCoalition = null,
}: {
  code: string;
  id: string;
  initialCoalition?: CoalitionDetail | null;
}) {
  return (
    <Suspense fallback={<CoalitionPageSkeleton />}>
      <CoalitionDetailContent code={code} id={id} initialCoalition={initialCoalition} />
    </Suspense>
  );
}

function CoalitionDetailContent({
  code,
  id,
  initialCoalition,
}: {
  code: string;
  id: string;
  initialCoalition: CoalitionDetail | null;
}) {
  const resolveCountryName = useCountryDisplayName();
  const requestedCountry = parseCountryParam(code?.toLowerCase() ?? null);
  const { showToast } = useToast();
  const { confirm: confirmDialog, dialog: confirmDialogNode } = useConfirmDialog();
  const clock = useGameClock();

  const [user, setUser] = useState<UserData | null>(null);
  const [coalition, setCoalition] = useState<CoalitionDetail | null>(initialCoalition);
  const [allParties, setAllParties] = useState<PartyListItem[]>([]);
  const [loading, setLoading] = useState(initialCoalition === null);
  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [discordInviteUrl, setDiscordInviteUrl] = useState("");
  const [savingDiscordLink, setSavingDiscordLink] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Chair's Office action state
  const [transferTarget, setTransferTarget] = useState<number | "">("");
  const [adminAddTarget, setAdminAddTarget] = useState<number | "">("");
  const [adminChairTarget, setAdminChairTarget] = useState<number | "">("");

  const effectiveCountry =
    (coalition?.countryId
      ? parseCountryParam(coalition.countryId.toLowerCase())
      : null
    )?.toLowerCase() ??
    requestedCountry?.toLowerCase() ??
    "us";

  const fetchUser = useCallback(async () => {
    try {
      const r = await fetch("/api/auth/me");
      if (r.ok) {
        const d = await r.json();
        setUser(d.user);
      }
    } catch {
      setLoadError("Could not load your account. Check your connection and refresh.");
    }
  }, []);

  const fetchCoalition = useCallback(async () => {
    try {
      const country = requestedCountry?.toLowerCase() ?? "us";
      const r = await fetch(coalitionApiUrl(country, id));
      if (r.ok) {
        const d = await r.json();
        setCoalition(d);
      }
    } catch {
      setLoadError("Could not load this coalition. Check your connection and refresh.");
    } finally {
      setLoading(false);
    }
  }, [id, requestedCountry]);

  const fetchAllParties = useCallback(async () => {
    try {
      const r = await fetch(partiesApiUrl(effectiveCountry));
      if (r.ok) {
        const d = await r.json();
        setAllParties(d.parties ?? d ?? []);
      }
    } catch {
      setLoadError("Could not load the party list. Check your connection and refresh.");
    }
  }, [effectiveCountry]);

  useEffect(() => {
    fetchUser();
    if (initialCoalition === null) {
      fetchCoalition();
    }
  }, [fetchUser, fetchCoalition, initialCoalition]);

  useEffect(() => {
    if (coalition) {
      fetchAllParties();
    }
  }, [coalition, fetchAllParties]);

  useEffect(() => {
    setDiscordInviteUrl(coalition?.discordInviteUrl ?? "");
  }, [coalition?.discordInviteUrl]);

  // Derive user role booleans
  const charId = user?.character?.id ?? null;
  // Derive party sequential ID as a number from the character's party string
  const charPartySeqId = user?.character?.party ? Number(user.character.party) : null;

  const isCoalitionChair = !!(charId && coalition && charId === coalition.chairCharacterId);

  const isMemberPartyChair = !!(
    charPartySeqId &&
    coalition?.members.some((m) => m.partyId === charPartySeqId && m.chairId === charId)
  );

  // National chair = user is chair of their party in the same country as this coalition
  const userPartyInCountry = allParties.find(
    (p) => p.sequentialId === charPartySeqId && p.countryId.toLowerCase() === effectiveCountry
  );
  const isNationalChair = !!(charId && userPartyInCountry?.chair?.id === charId);

  const isInCoalition = !!(
    charPartySeqId && coalition?.members.some((m) => m.partyId === charPartySeqId)
  );

  const hasInvite = !!(
    charPartySeqId && coalition?.pendingInvites.some((inv) => inv.partyId === charPartySeqId)
  );

  const hasJoinRequest = !!(
    charPartySeqId && coalition?.joinRequests.some((req) => req.partyId === charPartySeqId)
  );

  const isAdmin = !!user?.isAdmin;
  const currentDiscordInviteUrl = coalition?.discordInviteUrl?.trim() ?? "";
  const trimmedDiscordInviteUrl = discordInviteUrl.trim();
  const normalizedDiscordInviteUrl = normalizeDiscordInviteUrl(trimmedDiscordInviteUrl);
  const normalizedCurrentDiscordInviteUrl = normalizeDiscordInviteUrl(coalition?.discordInviteUrl);
  const hasDiscordValidationError = !!trimmedDiscordInviteUrl && !normalizedDiscordInviteUrl;
  const hasLegacyInvalidDiscordInvite =
    !!currentDiscordInviteUrl && !normalizedCurrentDiscordInviteUrl;
  const hasDiscordInviteChanged = hasLegacyInvalidDiscordInvite
    ? trimmedDiscordInviteUrl !== currentDiscordInviteUrl
    : (normalizedDiscordInviteUrl ?? "") !== (normalizedCurrentDiscordInviteUrl ?? "");

  // Tabs
  const pendingChairCount =
    (coalition?.pendingInvites.length ?? 0) + (coalition?.joinRequests.length ?? 0);
  const tabs: { id: TabId; label: string; count?: number; className?: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "parties", label: "Parties", count: coalition?.partyCount ?? 0 },
    { id: "priorities", label: "Priorities" },
    ...(isCoalitionChair
      ? [
          {
            id: "chair-office" as TabId,
            label: "Chair's office",
            count: pendingChairCount > 0 ? pendingChairCount : undefined,
          },
        ]
      : []),
    ...(isAdmin ? [{ id: "admin" as TabId, label: "Admin", className: "text-error" }] : []),
  ];

  // API mutation helper
  const apiPost = useCallback(
    async (url: string, body: object) => {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (res.ok) {
          showToast(data.message ?? "Success", "success");
          fetchCoalition();
        } else {
          showToast(apiErrorText(data, "Failed"), "error");
        }
      } catch {
        showToast("Network error", "error");
      }
    },
    [showToast, fetchCoalition]
  );

  // Action handlers
  const handleAcceptInvite = () =>
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/invite/accept`, {
      partySequentialId: charPartySeqId,
    });

  const handleDeclineInvite = () =>
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/invite/decline`, {
      partySequentialId: charPartySeqId,
    });

  const handleRequestJoin = () => apiPost(`${coalitionApiUrl(effectiveCountry, id)}/join`, {});

  const handleCancelRequest = () =>
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/join/cancel`, {
      partySequentialId: charPartySeqId,
    });

  const handleLeaveCoalition = async () => {
    const confirmed = await confirmDialog({
      title: `Leave ${coalition?.name ?? "coalition"}`,
      message: `Leave ${coalition?.name}? This cannot be undone.`,
      confirmLabel: "Leave coalition",
      destructive: true,
    });
    if (!confirmed) return;
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/leave`, {});
  };

  const handleInviteParty = (partySequentialId: number) =>
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/invite`, {
      partySequentialId: Number(partySequentialId),
    });

  const handleAcceptJoinRequest = (partySequentialId: number) =>
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/join/accept`, {
      partySequentialId: Number(partySequentialId),
    });

  const handleDeclineJoinRequest = (partySequentialId: number) =>
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/join/decline`, {
      partySequentialId: Number(partySequentialId),
    });

  const handleKickMember = async (partySequentialId: number, partyName: string) => {
    const confirmed = await confirmDialog({
      title: "Remove member party",
      message: `Kick ${partyName} from the coalition?`,
      confirmLabel: "Kick party",
      destructive: true,
    });
    if (!confirmed) return;
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/kick`, { partySequentialId });
  };

  const handleTransferChair = async () => {
    if (!transferTarget) return;
    const confirmed = await confirmDialog({
      title: "Transfer coalition chair",
      message: "Transfer coalition chair to this party's chair?",
      confirmLabel: "Transfer chair",
    });
    if (!confirmed) return;
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/transfer`, {
      partySequentialId: transferTarget,
    });
    setTransferTarget("");
  };

  const handleInitiateDisband = async () => {
    const confirmed = await confirmDialog({
      title: "Initiate disband vote",
      message: "Initiate a disband vote? All member party chairs will be able to vote.",
      confirmLabel: "Start vote",
      destructive: true,
    });
    if (!confirmed) return;
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/disband/start`, {});
  };

  const handleDiscordLinkSave = async () => {
    if (!hasDiscordInviteChanged) return;
    if (hasDiscordValidationError) {
      showToast("Discord link must be a valid Discord invite URL", "error");
      return;
    }

    setSavingDiscordLink(true);
    try {
      const res = await fetch(`${coalitionApiUrl(effectiveCountry, id)}/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ discordInviteUrl: normalizedDiscordInviteUrl }),
      });
      const data = await res.json();
      if (res.ok) {
        showToast(
          normalizedDiscordInviteUrl
            ? "Coalition Discord link updated"
            : "Coalition Discord link cleared",
          "success"
        );
        fetchCoalition();
      } else {
        showToast(apiErrorText(data, "Failed to update Discord link"), "error");
      }
    } catch {
      showToast("Network error", "error");
    } finally {
      setSavingDiscordLink(false);
    }
  };

  const handleDisbandVote = (vote: "yes" | "no") =>
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/disband/vote`, { vote });

  const handleAdminAdd = () => {
    if (!adminAddTarget) return;
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/admin/add`, {
      partySequentialId: adminAddTarget,
    });
    setAdminAddTarget("");
  };

  const handleAdminRemove = async (partySequentialId: number, partyName: string) => {
    const confirmed = await confirmDialog({
      title: "Remove party from coalition",
      message: `Remove ${partyName} from the coalition?`,
      confirmLabel: "Remove party",
      destructive: true,
    });
    if (!confirmed) return;
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/admin/remove`, {
      partySequentialId,
    });
  };

  const handleAdminChair = () => {
    if (!adminChairTarget) return;
    apiPost(`${coalitionApiUrl(effectiveCountry, id)}/admin/chair`, {
      partySequentialId: adminChairTarget,
    });
    setAdminChairTarget("");
  };

  // Eligible parties for invite (not already in a coalition)
  const eligibleParties = allParties.filter(
    (p) => !p.coalitionId && !coalition?.members.some((m) => m.partyId === p.sequentialId)
  );

  if (loading) {
    return <CoalitionPageSkeleton />;
  }

  if (!coalition) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <p className="text-heading font-semibold mb-2">
            {loadError ? "Could not load coalition" : "Coalition not found"}
          </p>
          <p className="text-body text-muted mb-4">
            {loadError ?? "This coalition may not exist or may have been disbanded."}
          </p>
          <Link
            href={`/country/${effectiveCountry}/parties`}
            className="text-primary hover:underline text-body"
          >
            Back to parties
          </Link>
        </div>
      </div>
    );
  }

  // Disband vote time remaining. Turn-first (freezes on pause; matches the
  // server resolver `resolveExpiredDisbandVotes`) with a wall-clock fallback
  // for legacy votes that pre-date `expiresOnTurn`.
  const disbandVote = coalition.disbandVote;
  const disbandTurnsRemaining = disbandVote
    ? typeof disbandVote.expiresOnTurn === "number" && clock.currentTurn != null
      ? Math.max(0, disbandVote.expiresOnTurn - clock.currentTurn)
      : Math.max(
          0,
          Math.round((new Date(disbandVote.expiresAt).getTime() - Date.now()) / 3_600_000)
        )
    : 0;
  const userPartyDisbandVote = disbandVote?.votes.find((v) => v.partyId === charPartySeqId);

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-5xl px-6 py-8 overflow-x-hidden">
        {loadError ? (
          <div className="mb-4 rounded-lg border border-error/40 bg-error/10 p-3 text-body-sm text-error">
            {loadError}
          </div>
        ) : null}
        {/* Breadcrumb */}
        <nav
          className="mb-4 flex flex-wrap items-center gap-1.5 text-body-sm text-muted"
          aria-label="Breadcrumb"
        >
          <Link
            href={countryUrl(coalition.countryId as CountryId)}
            className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
          >
            <CountryFlag country={coalition.countryId as CountryId} size="sm" />
            <span>{resolveCountryName(coalition.countryId as CountryId)}</span>
          </Link>
          <span aria-hidden>/</span>
          <Link
            href={`/country/${effectiveCountry}/parties`}
            className="transition-colors hover:text-foreground"
          >
            Parties
          </Link>
          <span aria-hidden>/</span>
          <span className="font-medium text-foreground">{coalition.name}</span>
        </nav>

        {/* Header band: name, figures and the join or leave control */}
        <header className="mb-10 overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
          <div className="flex flex-col gap-4 px-4 py-6 sm:flex-row sm:items-start sm:justify-between sm:px-7 sm:py-8">
            <div className="flex min-w-0 items-start gap-4">
              <CoalitionLogo
                coalitionId={coalition.id}
                coalitionColor={coalition.color}
                logoUrl={coalition.logoUrl}
                size="h-14 w-14"
                className="shrink-0"
                countryId={coalition.countryId}
              />
              <div className="min-w-0">
                <h1 className={PARTY_PAGE_TITLE_CLASS}>{coalition.name}</h1>
                <p className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-body text-muted">
                  <PartySwatch color={coalition.color} />
                  <span className="font-medium text-foreground">{coalition.abbreviation}</span>
                  <span aria-hidden>·</span>
                  <span>Coalition</span>
                </p>
              </div>
            </div>

            {/* Contextual action buttons: invite accept/decline, join/leave in header */}
            <div className="flex flex-wrap shrink-0 items-center gap-2.5">
              <DiscordInviteButton
                inviteUrl={coalition.discordInviteUrl}
                entityName={coalition.name}
              />
              {hasInvite && isNationalChair && (
                <>
                  <Button variant="primary" size="md" onClick={handleAcceptInvite}>
                    Accept invite
                  </Button>
                  <Button variant="secondary" size="md" onClick={handleDeclineInvite}>
                    Decline
                  </Button>
                </>
              )}
              {isNationalChair && !isInCoalition && !hasJoinRequest && !hasInvite && (
                <Button variant="primary" size="md" onClick={handleRequestJoin}>
                  Request to join
                </Button>
              )}
              {hasJoinRequest && (
                <Button variant="secondary" size="md" onClick={handleCancelRequest}>
                  Cancel request
                </Button>
              )}
              {isMemberPartyChair && isInCoalition && (
                <Button variant="destructive" size="md" onClick={handleLeaveCoalition}>
                  Leave coalition
                </Button>
              )}
            </div>
          </div>

          <PartyStatsRow>
            <PartyStat label="Parties">
              <span className={PARTY_VALUE_CLASS}>{coalition.partyCount}</span>
            </PartyStat>
            <PartyStat label="Members">
              <span className={PARTY_VALUE_CLASS}>{coalition.totalMembers}</span>
            </PartyStat>
            <PartyStat label="Economic">
              <PlainPositionLabel
                value={coalition.economicPosition}
                axis="economic"
                className="text-body-lg font-semibold text-foreground"
              />
            </PartyStat>
            <PartyStat label="Social">
              <PlainPositionLabel
                value={coalition.socialPosition}
                axis="social"
                className="text-body-lg font-semibold text-foreground"
              />
            </PartyStat>
            <PartyStat label="Chair">
              {coalition.chairCharacterId ? (
                <Link
                  href={`/character/${coalition.chairCharacterId}`}
                  className="block truncate text-body-lg font-semibold text-foreground transition-colors hover:text-primary hover:underline"
                >
                  {coalition.chairName}
                </Link>
              ) : (
                <span className="block truncate text-body-lg font-semibold text-foreground">
                  {coalition.chairName}
                </span>
              )}
            </PartyStat>
          </PartyStatsRow>
        </header>

        {/* Invite acceptance banner */}
        {hasInvite && isNationalChair && (
          <div className="mb-6 rounded-xl border border-warning/40 bg-warning/10 p-4">
            <div className="text-body font-semibold text-warning mb-1">
              Your party has been invited to join {coalition.name}
            </div>
            <p className="text-body-sm text-muted mb-3">
              {`As the ${getPartyRoleLabel(code, "chair", userPartyInCountry?.leadershipTitles)}, you can accept or decline this invitation on behalf of your party.`}
            </p>
            <div className="flex gap-3">
              <Button variant="primary" size="md" onClick={handleAcceptInvite}>
                Accept invite
              </Button>
              <Button variant="secondary" size="md" onClick={handleDeclineInvite}>
                Decline
              </Button>
            </div>
          </div>
        )}

        {/* Tabs */}
        <div className="border-b border-card-border mb-6">
          <nav
            role="tablist"
            aria-label="Coalition sections"
            className="-mb-px flex gap-6 overflow-x-auto pb-px"
          >
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex shrink-0 items-center gap-1.5 border-b-2 px-1 py-3 text-body font-medium transition-colors whitespace-nowrap ${
                    active
                      ? tab.id === "admin"
                        ? "border-error text-error"
                        : "border-primary text-primary"
                      : (tab.className ??
                        "border-transparent text-muted hover:border-muted hover:text-foreground")
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.count !== undefined && (
                    <span className="font-mono text-body-sm tabular-nums text-muted">
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Overview Tab */}
        {activeTab === "overview" && (
          <div className="space-y-6">
            {/* Disband vote panel */}
            {disbandVote && isMemberPartyChair && (
              <div className="rounded-xl border border-error/35 bg-card p-6 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-heading font-semibold text-error">Active disband vote</h2>
                    <p className="text-body-sm text-muted">
                      Requires a majority of member party chairs to dissolve the coalition.
                    </p>
                  </div>
                  <span className="rounded-full border border-error/30 bg-error/10 px-3 py-1 text-body-sm font-medium text-error">
                    {disbandTurnsRemaining > 0
                      ? `~${disbandTurnsRemaining} turn${disbandTurnsRemaining === 1 ? "" : "s"} left`
                      : "Expiring soon"}
                  </span>
                </div>

                {/* Ratio progress bar */}
                {disbandVote.totalMembers > 0 && (
                  <div className="h-2 w-full flex overflow-hidden rounded-full bg-track">
                    {disbandVote.yesCount > 0 && (
                      <div
                        className="h-full bg-error transition-all"
                        style={{
                          width: `${(disbandVote.yesCount / disbandVote.totalMembers) * 100}%`,
                        }}
                      />
                    )}
                    {disbandVote.noCount > 0 && (
                      <div
                        className="h-full bg-success transition-all"
                        style={{
                          width: `${(disbandVote.noCount / disbandVote.totalMembers) * 100}%`,
                        }}
                      />
                    )}
                  </div>
                )}

                <div className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border font-mono tabular-nums">
                  <div className="bg-background/60 px-3 py-2.5">
                    <div className="font-sans text-body-sm text-muted">Vote Yes</div>
                    <div className="text-heading font-bold text-error">{disbandVote.yesCount}</div>
                  </div>
                  <div className="bg-background/60 px-3 py-2.5">
                    <div className="font-sans text-body-sm text-muted">Vote No</div>
                    <div className="text-heading font-bold text-success">{disbandVote.noCount}</div>
                  </div>
                  <div className="bg-background/60 px-3 py-2.5">
                    <div className="font-sans text-body-sm text-muted">Member Parties</div>
                    <div className="text-heading font-bold text-foreground">
                      {disbandVote.totalMembers}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap gap-2.5">
                    <Button
                      onClick={() => handleDisbandVote("yes")}
                      variant={userPartyDisbandVote?.vote === "yes" ? "destructive" : "secondary"}
                      size="md"
                      className={
                        userPartyDisbandVote?.vote === "yes"
                          ? undefined
                          : "border-error/40 text-error hover:bg-error/10"
                      }
                    >
                      Vote yes (disband)
                    </Button>
                    <Button
                      onClick={() => handleDisbandVote("no")}
                      variant={userPartyDisbandVote?.vote === "no" ? "primary" : "secondary"}
                      size="md"
                      className={
                        userPartyDisbandVote?.vote === "no"
                          ? undefined
                          : "border-success/40 text-success hover:bg-success/10"
                      }
                    >
                      Vote no (keep)
                    </Button>
                  </div>
                  {userPartyDisbandVote && (
                    <span className="text-body-sm text-muted">
                      Your vote:{" "}
                      <span
                        className={
                          userPartyDisbandVote.vote === "yes"
                            ? "font-semibold text-error"
                            : "font-semibold text-success"
                        }
                      >
                        {userPartyDisbandVote.vote === "yes" ? "Yes (disband)" : "No (keep)"}
                      </span>
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Leadership grid */}
            <div className="rounded-xl border border-card-border bg-card p-6">
              <div className="mb-4 flex items-baseline justify-between gap-2">
                <h2 className="text-heading font-semibold">Coalition leadership</h2>
                <span className="text-body-sm tabular-nums text-muted">
                  {coalition.totalMembers} total members
                </span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {coalition.members
                  .slice()
                  .sort((a, b) => {
                    if (a.isCoalitionChair) return -1;
                    if (b.isCoalitionChair) return 1;
                    return new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime();
                  })
                  .map((member, index) => {
                    const seatSharePct =
                      coalition.totalMembers > 0
                        ? Math.round((member.memberCount / coalition.totalMembers) * 100)
                        : 0;
                    return (
                      <div
                        key={getCoalitionMemberKey(member, index)}
                        className={`flex items-start gap-3.5 rounded-xl border bg-background/60 p-4 ${
                          member.isCoalitionChair ? "border-primary/40" : "border-card-border"
                        }`}
                      >
                        <PartyLogo
                          partyId={member.partyId.toString()}
                          partyColor={member.color}
                          logoUrl={member.logoUrl}
                          size="h-10 w-10"
                          countryId={coalition.countryId}
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <Link
                              href={`/country/${effectiveCountry}/parties/${member.partyId}`}
                              className="truncate font-semibold text-body text-foreground hover:text-primary transition-colors"
                            >
                              {member.name}
                            </Link>
                            <span className="shrink-0 text-body-sm tabular-nums text-muted">
                              {seatSharePct}%
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-body-sm text-muted">
                            <span className="font-medium">{member.abbreviation}</span>
                            <span aria-hidden>·</span>
                            <span className="tabular-nums">{member.memberCount} members</span>
                            {member.isCoalitionChair && (
                              <span className="rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-body-sm font-medium text-primary">
                                Coalition chair
                              </span>
                            )}
                          </div>
                          <div className="mt-2 text-body-sm text-muted">
                            Party chair:{" "}
                            {member.chairId ? (
                              <Link
                                href={`/character/${member.chairId}`}
                                className="font-medium text-primary hover:underline"
                              >
                                {member.chairName}
                              </Link>
                            ) : (
                              <span className="italic">Vacant</span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>
        )}

        {/* ── Parties Tab ── */}
        {activeTab === "parties" && (
          <div className="rounded-xl border border-card-border bg-card p-6">
            <h2 className="text-heading font-semibold mb-4">Member parties</h2>
            {coalition.members.length === 0 ? (
              <p className="text-body text-muted italic">No member parties.</p>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {coalition.members.map((member, index) => (
                  <div
                    key={getCoalitionMemberKey(member, index)}
                    className="flex items-center gap-4 rounded-xl border border-card-border bg-background/60 p-4"
                  >
                    <PartyLogo
                      partyId={member.partyId.toString()}
                      partyColor={member.color}
                      logoUrl={member.logoUrl}
                      size="h-10 w-10"
                      countryId={coalition.countryId}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Link
                          href={`/country/${effectiveCountry}/parties/${member.partyId}`}
                          className="font-medium text-primary hover:underline text-body"
                        >
                          {member.name}
                        </Link>
                        <span className="text-body-sm text-muted">({member.abbreviation})</span>
                        <PartyRegimeBadge regimeStatus={member.regimeStatus} />
                        {member.isCoalitionChair && (
                          <span className="inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-body-sm font-medium text-primary border border-primary/20">
                            Chair party
                          </span>
                        )}
                      </div>
                      <div className="text-body-sm text-muted mt-0.5">
                        {member.memberCount} member{member.memberCount !== 1 ? "s" : ""} · Joined{" "}
                        <GameMonthTime value={member.joinedAt} />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ── Priorities Tab ── */}
        {activeTab === "priorities" && (
          <CoalitionPrioritiesPanel effectiveCountry={effectiveCountry} coalitionId={id} />
        )}

        {/* ── Chair's Office Tab ── */}
        {activeTab === "chair-office" && isCoalitionChair && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="lg:col-span-2">
              <CoalitionIdentityForm
                coalition={coalition}
                endpoint={`${coalitionApiUrl(effectiveCountry, id)}/settings`}
                onSaved={fetchCoalition}
              />
            </div>
            <div className="rounded-xl border border-card-border bg-card p-6">
              <h2 className="text-heading font-semibold mb-1">Coalition Discord</h2>
              <p className="text-body text-muted mb-4">
                Add a Discord invite link for {coalition.name}. It appears in coalition headers and
                the coalition list.
              </p>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <input
                  type="url"
                  value={discordInviteUrl}
                  onChange={(e) => setDiscordInviteUrl(e.target.value)}
                  placeholder="https://discord.gg/your-invite"
                  aria-invalid={hasDiscordValidationError}
                  className={`flex-1 rounded-lg border bg-card px-3 py-2 text-body ${
                    hasDiscordValidationError ? "border-error/60" : "border-card-border"
                  }`}
                />
                <button
                  onClick={handleDiscordLinkSave}
                  disabled={
                    savingDiscordLink || !hasDiscordInviteChanged || hasDiscordValidationError
                  }
                  className="rounded-lg border border-secondary/40 bg-secondary/10 px-4 py-2 text-body font-medium text-secondary hover:bg-secondary/20 disabled:opacity-50"
                >
                  {savingDiscordLink
                    ? "Saving..."
                    : trimmedDiscordInviteUrl
                      ? "Save link"
                      : coalition.discordInviteUrl
                        ? "Clear link"
                        : "Save link"}
                </button>
              </div>
              <p
                className={`mt-3 text-body-sm ${hasDiscordValidationError ? "text-error" : "text-muted"}`}
              >
                {hasDiscordValidationError
                  ? "Enter a valid Discord invite URL such as https://discord.gg/your-invite or https://discord.com/invite/your-invite."
                  : "Only Discord invite URLs are supported here."}
              </p>
            </div>
            {/* Send Invites */}
            <div className="rounded-xl border border-card-border bg-card p-6">
              <h2 className="text-heading font-semibold mb-1">Send invites</h2>
              <p className="text-body text-muted mb-4">
                Invite parties not currently in a coalition to join {coalition.name}.
              </p>
              {eligibleParties.length === 0 ? (
                <p className="text-body text-muted italic">No eligible parties to invite.</p>
              ) : (
                <div className="space-y-2">
                  {eligibleParties.map((party, index) => (
                    <div
                      key={getPartyListItemKey(party, index)}
                      className="flex items-center justify-between gap-4 rounded-lg border border-card-border bg-background p-3"
                    >
                      <div className="flex items-center gap-3">
                        <PartyLogo
                          partyId={party.sequentialId.toString()}
                          partyColor={party.color}
                          logoUrl={party.logoUrl}
                          size="h-6 w-6"
                          countryId={party.countryId}
                        />
                        <span className="text-body font-medium">{party.name}</span>
                        <span className="text-body-sm text-muted">({party.abbreviation})</span>
                        <PartyRegimeBadge regimeStatus={party.regimeStatus} />
                      </div>
                      <button
                        onClick={() => handleInviteParty(party.sequentialId)}
                        className="rounded-lg border border-primary/50 px-3 py-1.5 text-body-sm font-medium text-primary hover:bg-primary/10 transition-colors"
                      >
                        Invite
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Pending Invites */}
            <div className="rounded-xl border border-card-border bg-card p-6">
              <h2 className="text-heading font-semibold mb-4">Pending invites</h2>
              {coalition.pendingInvites.length === 0 ? (
                <p className="text-body text-muted italic">No pending invites.</p>
              ) : (
                <div className="space-y-2">
                  {coalition.pendingInvites.map((inv, index) => (
                    <div
                      key={getCoalitionInviteKey(inv, index)}
                      className="flex items-center justify-between rounded-lg border border-card-border bg-background p-3"
                    >
                      <span className="text-body font-medium">{inv.partyName}</span>
                      <span className="text-body-sm text-muted">
                        Invited <GameMonthTime value={inv.invitedAt} />
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Join Requests */}
            <div className="rounded-xl border border-card-border bg-card p-6">
              <h2 className="text-heading font-semibold mb-4">Join requests</h2>
              {coalition.joinRequests.length === 0 ? (
                <p className="text-body text-muted italic">No pending join requests.</p>
              ) : (
                <div className="space-y-2">
                  {coalition.joinRequests.map((req, index) => (
                    <div
                      key={getCoalitionJoinRequestKey(req, index)}
                      className="flex items-center justify-between gap-4 rounded-lg border border-card-border bg-background p-3"
                    >
                      <div>
                        <span className="text-body font-medium">{req.partyName}</span>
                        <div className="text-body-sm text-muted mt-0.5">
                          Requested <GameMonthTime value={req.requestedAt} />
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <Button
                          onClick={() => handleAcceptJoinRequest(req.partyId)}
                          variant="primary"
                          size="sm"
                        >
                          Accept
                        </Button>
                        <Button
                          onClick={() => handleDeclineJoinRequest(req.partyId)}
                          variant="secondary"
                          size="sm"
                        >
                          Decline
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Kick Member */}
            <div className="rounded-xl border border-card-border bg-card p-6">
              <h2 className="text-heading font-semibold mb-4">Kick member</h2>
              {coalition.members.filter((m) => m.partyId !== charPartySeqId).length === 0 ? (
                <p className="text-body text-muted italic">No other members to kick.</p>
              ) : (
                <div className="space-y-2">
                  {coalition.members
                    .filter((m) => m.partyId !== charPartySeqId)
                    .map((member, index) => (
                      <div
                        key={getCoalitionMemberKey(member, index)}
                        className="flex items-center justify-between gap-4 rounded-lg border border-card-border bg-background p-3"
                      >
                        <div className="flex items-center gap-3">
                          <PartyLogo
                            partyId={member.partyId.toString()}
                            partyColor={member.color}
                            logoUrl={member.logoUrl}
                            size="h-6 w-6"
                            countryId={coalition.countryId}
                          />
                          <span className="text-body font-medium">{member.name}</span>
                        </div>
                        <button
                          onClick={() => handleKickMember(member.partyId, member.name)}
                          className="rounded-lg border border-error/50 px-3 py-1.5 text-body-sm font-medium text-error hover:bg-error/10 transition-colors"
                        >
                          Kick
                        </button>
                      </div>
                    ))}
                </div>
              )}
            </div>

            {/* Transfer Chair */}
            <div className="rounded-xl border border-card-border bg-card p-6">
              <h2 className="text-heading font-semibold mb-4">Transfer chair</h2>
              <p className="text-body text-muted mb-4">
                Transfer the Coalition Chair role to another member party.
              </p>
              <div className="flex gap-3">
                <select
                  value={transferTarget}
                  onChange={(e) => setTransferTarget(e.target.value ? Number(e.target.value) : "")}
                  className="flex-1 rounded-lg border border-card-border bg-background px-3 py-2 text-body"
                >
                  <option value="">Select party…</option>
                  {coalition.members
                    .filter((m) => m.partyId !== charPartySeqId)
                    .map((member, index) => (
                      <option key={getCoalitionMemberKey(member, index)} value={member.partyId}>
                        {member.name}
                      </option>
                    ))}
                </select>
                <button
                  onClick={handleTransferChair}
                  disabled={!transferTarget}
                  className="rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border transition-colors"
                >
                  Transfer
                </button>
              </div>
            </div>

            {/* Disband */}
            <div className="rounded-xl border border-error/30 bg-card p-6 lg:col-span-2">
              <h2 className="text-heading font-semibold text-error mb-2">Disband coalition</h2>
              <p className="text-body text-muted mb-4">
                Initiates a vote among all member party chairs. A majority of &apos;yes&apos; votes
                disbands the coalition.
              </p>
              <button
                onClick={handleInitiateDisband}
                disabled={!!disbandVote}
                className="rounded-lg border border-error/50 bg-error/10 px-4 py-2 text-body font-medium text-error hover:bg-error/20 disabled:opacity-50 transition-colors"
              >
                {disbandVote ? "Disband vote already active" : "Initiate disband vote"}
              </button>
            </div>
          </div>
        )}

        {/* Admin Tab */}
        {activeTab === "admin" && isAdmin && (
          <div className="space-y-6">
            {/* Add Party */}
            <div className="rounded-xl border border-error/30 bg-card p-6">
              <h2 className="text-heading font-semibold text-error mb-4">Add party</h2>
              <div className="flex gap-3">
                <select
                  value={adminAddTarget}
                  onChange={(e) => setAdminAddTarget(e.target.value ? Number(e.target.value) : "")}
                  className="flex-1 rounded-lg border border-card-border bg-background px-3 py-2 text-body"
                >
                  <option value="">Select eligible party…</option>
                  {eligibleParties.map((party, index) => (
                    <option key={getPartyListItemKey(party, index)} value={party.sequentialId}>
                      {party.name} ({party.abbreviation})
                    </option>
                  ))}
                </select>
                <Button onClick={handleAdminAdd} disabled={!adminAddTarget} variant="destructive">
                  Add
                </Button>
              </div>
            </div>

            {/* Remove Party */}
            <div className="rounded-xl border border-error/30 bg-card p-6">
              <h2 className="text-heading font-semibold text-error mb-4">Remove party</h2>
              {coalition.members.length === 0 ? (
                <p className="text-body text-muted italic">No members to remove.</p>
              ) : (
                <div className="space-y-2">
                  {coalition.members.map((member, index) => (
                    <div
                      key={getCoalitionMemberKey(member, index)}
                      className="flex items-center justify-between gap-4 rounded-lg border border-card-border bg-background p-3"
                    >
                      <div className="flex items-center gap-3">
                        <PartyLogo
                          partyId={member.partyId.toString()}
                          partyColor={member.color}
                          logoUrl={member.logoUrl}
                          size="h-6 w-6"
                          countryId={coalition.countryId}
                        />
                        <span className="text-body font-medium">{member.name}</span>
                      </div>
                      <button
                        onClick={() => handleAdminRemove(member.partyId, member.name)}
                        className="rounded-lg border border-error/50 px-3 py-1.5 text-body-sm font-medium text-error hover:bg-error/10 transition-colors"
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Appoint Chair */}
            <div className="rounded-xl border border-error/30 bg-card p-6">
              <h2 className="text-heading font-semibold text-error mb-4">Appoint chair</h2>
              <p className="text-body text-muted mb-4">
                Override and appoint any member party as the Coalition Chair.
              </p>
              <div className="flex gap-3">
                <select
                  value={adminChairTarget}
                  onChange={(e) =>
                    setAdminChairTarget(e.target.value ? Number(e.target.value) : "")
                  }
                  className="flex-1 rounded-lg border border-card-border bg-background px-3 py-2 text-body"
                >
                  <option value="">Select member party…</option>
                  {coalition.members.map((member, index) => (
                    <option key={getCoalitionMemberKey(member, index)} value={member.partyId}>
                      {member.name} ({member.abbreviation})
                      {member.isCoalitionChair ? " (current chair)" : ""}
                    </option>
                  ))}
                </select>
                <Button
                  onClick={handleAdminChair}
                  disabled={!adminChairTarget}
                  variant="destructive"
                >
                  Appoint
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
      {confirmDialogNode}
    </div>
  );
}

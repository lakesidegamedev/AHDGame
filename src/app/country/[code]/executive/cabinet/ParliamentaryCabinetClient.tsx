"use client";

import { useEffect, useCallback, useReducer, useState } from "react";
import Link from "next/link";
import { HeroImage } from "@/components/HeroImage";
import { CountryFlag } from "@/components/CountryFlag";
import { OfficeholderPortrait } from "@/components/OfficeholderPortrait";
import { Skeleton, Button } from "@/components/ui";
import { PartyChip } from "@/app/congress/components/CongressShared";
import { useToast } from "@/contexts/ToastContext";
import { useImperialPossessive } from "@/hooks/useImperialPossessive";
import { executiveApiUrl } from "@/lib/urls";
import { formatRealTimeCountdown } from "@/lib/utils/formattersCore";
import { AppointModal } from "./AppointModal";
import { parliamentaryCabinetRequiresSeat } from "@/lib/countryCore/rules/governmentTypeRules";
import { CabinetAdminTab } from "./CabinetAdminTab";
import { CabinetTabNav, type CabinetTabKey } from "./CabinetTabNav";
import { ReshufflePanel } from "./ReshufflePanel";
import { WhipPanel } from "./WhipPanel";
import type { ParliamentaryCabinetConfig } from "./parliamentaryCabinetConfig";
import { apiErrorText } from "@/lib/errors/catalog";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

interface Position {
  id: string;
  name: string;
  order: number;
  isHeadOfGovernment?: boolean;
  member: {
    // Null for an NPP-held seat (caretaker or NPP-government minister); the
    // seat is filled, but by an NPP rather than a player character.
    characterId: string | null;
    sequentialId?: number | null;
    characterName: string;
    avatarUrl?: string | null;
    borderKey?: string | null;
    tintColor?: string | null;
    party?: string;
    partyName?: string | null;
    partyColor?: string | null;
    partyLogoUrl?: string | null;
    confirmedAt: string;
    isNPP?: boolean;
  } | null;
  cooldownUntil: string | null;
  nomination: unknown;
}

interface CabinetResponse {
  countryId: string;
  positions: Position[];
  isPrimeMinister: boolean;
  isAdmin: boolean;
  isOnePartyState?: boolean;
  governingPartyId: string | null;
  coalitionPartnerIds: string[];
  // Issue #859 additions. Optional so older cached payloads still render.
  reshuffle?: { available: boolean; reason: string };
  myPositionId?: string | null;
}

interface EligibleCharacter {
  _id: string;
  name: string;
  party?: string;
  partyName?: string;
  avatarUrl?: string;
  constituency: string;
  sequentialId?: number | null;
}

type State = {
  data: CabinetResponse | null;
  loading: boolean;
  selectedPosition: Position | null;
  isAppointModalOpen: boolean;
  eligibleCharacters: EligibleCharacter[];
  charactersLoading: boolean;
  actionLoading: Record<string, boolean>;
  now: number;
};

type Action =
  | { type: "SET_DATA"; payload: CabinetResponse }
  | { type: "SET_LOADING"; payload: boolean }
  | { type: "OPEN_APPOINT_MODAL"; payload: Position }
  | { type: "CLOSE_APPOINT_MODAL" }
  | { type: "SET_CHARACTERS"; payload: EligibleCharacter[] }
  | { type: "SET_CHARACTERS_LOADING"; payload: boolean }
  | { type: "SET_ACTION_LOADING"; positionId: string; loading: boolean }
  | { type: "TICK" };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "SET_DATA":
      return { ...state, data: action.payload, loading: false };
    case "SET_LOADING":
      return { ...state, loading: action.payload };
    case "OPEN_APPOINT_MODAL":
      return { ...state, selectedPosition: action.payload, isAppointModalOpen: true };
    case "CLOSE_APPOINT_MODAL":
      return {
        ...state,
        selectedPosition: null,
        isAppointModalOpen: false,
        eligibleCharacters: [],
      };
    case "SET_CHARACTERS":
      return { ...state, eligibleCharacters: action.payload, charactersLoading: false };
    case "SET_CHARACTERS_LOADING":
      return { ...state, charactersLoading: action.payload };
    case "SET_ACTION_LOADING":
      return {
        ...state,
        actionLoading: { ...state.actionLoading, [action.positionId]: action.loading },
      };
    case "TICK":
      return { ...state, now: Date.now() };
    default:
      return state;
  }
}

// Cabinet cooldowns are real-clock — the API records expiry as a wall-clock
// timestamp (see src/lib/countries/uk/cabinetApi.ts and parallel DE/JP/CN paths). Display
// routes through formatRealTimeCountdown rather than the game clock.
function formatCooldownRemaining(targetDate: string): string {
  const result = formatRealTimeCountdown(targetDate);
  return result === "Ended" ? "Ready" : result;
}

interface Props {
  config: ParliamentaryCabinetConfig;
}

export default function ParliamentaryCabinetClient({ config }: Props) {
  const { countryId, governmentLinkPath, description, hero } = config;
  // Call the hook unconditionally — safe because parliamentary cabinet pages
  // are separate routes (different countryId → remount → stable hook order).
  // Non-imperial countries fall through to the fallback string; the resolved
  // possessive is then passed to hero.titleFor() which ignores it for those
  // countries.
  const imperialPossessive = useImperialPossessive(countryId);
  const heroTitle = hero.titleFor(imperialPossessive);

  const { showToast } = useToast();
  const [activeTab, setActiveTab] = useState<CabinetTabKey>("overview");
  const [rosterFilter, setRosterFilter] = useState<"all" | "filled" | "vacant" | "cooldown">("all");
  const [error, setError] = useState<string | null>(null);
  const [state, dispatch] = useReducer(reducer, {
    data: null,
    loading: true,
    selectedPosition: null,
    isAppointModalOpen: false,
    eligibleCharacters: [],
    charactersLoading: false,
    actionLoading: {},
    now: Date.now(),
  });

  useEffect(() => {
    const interval = setInterval(() => dispatch({ type: "TICK" }), 60000);
    return () => clearInterval(interval);
  }, []);

  const fetchData = useCallback(async () => {
    dispatch({ type: "SET_LOADING", payload: true });
    setError(null);
    try {
      const res = await fetch(`${executiveApiUrl(countryId)}/cabinet`);
      if (res.ok) {
        const data = await res.json();
        dispatch({ type: "SET_DATA", payload: data });
      } else {
        setError("Failed to load cabinet data. Please try again.");
      }
    } catch (error) {
      console.error("Failed to fetch cabinet data:", error);
      setError("Network error - could not reach the server.");
    } finally {
      dispatch({ type: "SET_LOADING", payload: false });
    }
  }, [countryId]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // The vacant position rides along (issue #2049) so a UK minister holding the
  // complementary slot stays eligible: one department plus one central title.
  const fetchEligibleCharacters = async (vacantPositionId?: string) => {
    dispatch({ type: "SET_CHARACTERS_LOADING", payload: true });
    try {
      const query = vacantPositionId ? `?positionId=${encodeURIComponent(vacantPositionId)}` : "";
      const res = await fetch(`${executiveApiUrl(countryId)}/cabinet/characters${query}`);
      if (res.ok) {
        const data = await res.json();
        dispatch({ type: "SET_CHARACTERS", payload: data.characters });
      } else {
        dispatch({ type: "SET_CHARACTERS", payload: [] });
      }
    } catch (error) {
      console.error("Failed to fetch eligible characters:", error);
      dispatch({ type: "SET_CHARACTERS", payload: [] });
    }
  };

  const handleOpenAppointModal = async (position: Position) => {
    dispatch({ type: "OPEN_APPOINT_MODAL", payload: position });
    await fetchEligibleCharacters(position.id);
  };

  const handleCloseAppointModal = () => {
    dispatch({ type: "CLOSE_APPOINT_MODAL" });
  };

  const handleAppoint = async (positionId: string, characterId: string) => {
    dispatch({ type: "SET_ACTION_LOADING", positionId, loading: true });
    try {
      const res = await fetch(`${executiveApiUrl(countryId)}/cabinet/appoint`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ positionId, characterId }),
      });
      const data = await res.json();
      if (res.ok) {
        showToast(data.message, "success");
        handleCloseAppointModal();
        await fetchData();
      } else {
        showToast(apiErrorText(data, "Failed to appoint minister"), "error");
      }
    } catch {
      showToast("An unexpected error occurred", "error");
    } finally {
      dispatch({ type: "SET_ACTION_LOADING", positionId, loading: false });
    }
  };

  const handleResign = async (positionId: string) => {
    const position = state.data?.positions.find((p) => p.id === positionId);
    if (!position) return;
    if (!confirm(`Resign as ${position.name}? The seat will be left vacant.`)) return;

    dispatch({ type: "SET_ACTION_LOADING", positionId, loading: true });
    try {
      const res = await fetch(`${executiveApiUrl(countryId)}/cabinet/resign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ positionId }),
      });
      const data = await res.json();
      if (res.ok) {
        showToast(data.message, "success");
        await fetchData();
      } else if (res.status === 404) {
        showToast(apiErrorText(data, "You do not hold this cabinet seat"), "error");
      } else {
        showToast(apiErrorText(data, "Failed to resign"), "error");
      }
    } catch {
      showToast("An unexpected error occurred", "error");
    } finally {
      dispatch({ type: "SET_ACTION_LOADING", positionId, loading: false });
    }
  };

  const handleFire = async (positionId: string) => {
    const position = state.data?.positions.find((p) => p.id === positionId);
    if (!position?.member) return;
    if (!confirm(`Remove ${position.member.characterName} from ${position.name}?`)) return;

    dispatch({ type: "SET_ACTION_LOADING", positionId, loading: true });
    try {
      const res = await fetch(`${executiveApiUrl(countryId)}/cabinet/fire`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ positionId }),
      });
      const data = await res.json();
      if (res.ok) {
        showToast(data.message, "success");
        await fetchData();
      } else {
        showToast(apiErrorText(data, "Failed to remove minister"), "error");
      }
    } catch {
      showToast("An unexpected error occurred", "error");
    } finally {
      dispatch({ type: "SET_ACTION_LOADING", positionId, loading: false });
    }
  };

  if (state.loading) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <main className="mx-auto max-w-7xl px-4 sm:px-6 py-10">
          <Skeleton className="h-64 rounded-2xl" />
        </main>
      </div>
    );
  }

  if (error || !state.data) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <main className="mx-auto max-w-7xl px-4 sm:px-6 py-10">
          <div className="rounded-xl border border-card-border bg-card p-8 text-center">
            <p className="mb-4 text-muted">{error ?? "Failed to load cabinet data."}</p>
            <Button variant="primary" onClick={fetchData}>
              Retry
            </Button>
          </div>
        </main>
      </div>
    );
  }

  const filledCount = state.data.positions.filter((p) => p.member).length;

  return (
    <>
      <div className="min-h-screen bg-background pb-16">
        <main className="mx-auto max-w-7xl px-4 sm:px-6 py-6 sm:py-8 space-y-6 sm:space-y-8 overflow-x-hidden">
          <nav className="flex flex-wrap items-center gap-2 text-body">
            <Link
              href={governmentLinkPath}
              className="inline-flex items-center gap-1.5 text-muted transition-colors hover:text-foreground hover:underline"
            >
              <CountryFlag country={countryId} size="sm" />
              <span>← Government</span>
            </Link>
          </nav>

          <header className="relative mb-8 overflow-hidden rounded-2xl border border-card-border bg-card shadow-lg">
            <div className="relative h-[175px] w-full sm:h-[220px]">
              <HeroImage
                src={hero.src}
                alt={hero.alt}
                fill
                className="object-cover object-center"
                sizes="(max-width: 1024px) 100vw, 1024px"
                priority
              />
              <div
                className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent"
                aria-hidden
              />
              <div className="absolute inset-0 flex flex-col justify-end px-5 pb-4 sm:px-6 sm:pb-5">
                <h1 className="text-heading font-bold tracking-tight text-white drop-shadow-md sm:text-heading">
                  {heroTitle}
                </h1>
                <p className="mt-1 text-body text-white/90 drop-shadow sm:text-body-lg">
                  {hero.tagline}
                </p>
              </div>
            </div>
            <div className="flex items-center overflow-x-auto divide-x divide-card-border border-t border-card-border">
              <div className="flex flex-col px-5 py-3 min-w-[110px]">
                <span className="text-body-sm font-medium text-muted">Positions</span>
                <span className="text-body-lg font-bold tabular-nums">
                  {filledCount}
                  <span className="text-body-sm font-normal text-muted">
                    {" "}
                    / {state.data.positions.length} filled
                  </span>
                </span>
              </div>
            </div>
          </header>

          <CabinetTabNav
            active={activeTab}
            showAdmin={state.data.isAdmin}
            onChange={setActiveTab}
          />

          {activeTab === "admin" && state.data.isAdmin && (
            <CabinetAdminTab
              countryId={countryId}
              seats={state.data.positions.map((position) => ({
                id: position.id,
                name: position.name,
                isHeadOfGovernment: position.isHeadOfGovernment,
                memberName: position.member?.characterName ?? null,
                cooldownUntil: position.cooldownUntil,
              }))}
              onChanged={fetchData}
            />
          )}

          {activeTab === "overview" &&
            (() => {
              const allPositions = state.data!.positions;
              const hogPosition = allPositions.find((p) => p.isHeadOfGovernment) ?? null;
              const portfolioPositions = allPositions.filter((p) => !p.isHeadOfGovernment);
              const isCooldownActive = (pos: Position) =>
                Boolean(
                  !pos.member && pos.cooldownUntil && new Date(pos.cooldownUntil) > new Date()
                );
              const vacantCount = portfolioPositions.filter((p) => !p.member).length;
              const cooldownCount = portfolioPositions.filter(isCooldownActive).length;
              const filledPortfolioCount = portfolioPositions.filter((p) => p.member).length;
              const visiblePortfolios = portfolioPositions.filter((pos) => {
                if (rosterFilter === "filled") return Boolean(pos.member);
                if (rosterFilter === "vacant") return !pos.member;
                if (rosterFilter === "cooldown") return isCooldownActive(pos);
                return true;
              });
              const filterOptions: Array<{
                key: "all" | "filled" | "vacant" | "cooldown";
                label: string;
                count: number;
              }> = [
                { key: "all", label: "All", count: portfolioPositions.length },
                { key: "filled", label: "Filled", count: filledPortfolioCount },
                { key: "vacant", label: "Vacant", count: vacantCount },
                ...(cooldownCount > 0
                  ? [{ key: "cooldown" as const, label: "Cooldown", count: cooldownCount }]
                  : []),
              ];

              const renderSeatCard = (pos: Position, spotlight = false) => {
                const member = pos.member ?? null;
                const cooldownUntil = pos.cooldownUntil ?? null;
                const isOnCooldown = isCooldownActive(pos);
                const isLoading = state.actionLoading[pos.id] ?? false;

                return (
                  <div
                    key={pos.id}
                    className={`flex flex-col overflow-hidden rounded-xl border bg-card shadow-card transition-colors ${
                      spotlight
                        ? "border-primary/40"
                        : member
                          ? "border-card-border"
                          : isOnCooldown
                            ? "border-warning/35"
                            : "border-card-border/80 bg-card-muted/20"
                    }`}
                  >
                    <div
                      className={`flex flex-1 flex-col p-4 ${spotlight ? "sm:flex-row sm:items-center sm:justify-between sm:gap-5" : ""}`}
                    >
                      {spotlight ? (
                        <>
                          <div className="min-w-0 flex-1">
                            <div className="mb-2 flex flex-wrap items-center gap-2">
                              <h3 className="text-body-lg font-semibold uppercase tracking-wider text-muted">
                                {pos.name}
                              </h3>
                              <span className="shrink-0 rounded-full border border-primary/40 bg-primary/15 px-2 py-0.5 text-body-sm font-semibold text-primary">
                                Head of government
                              </span>
                            </div>
                            <OfficeholderPortrait
                              compact
                              holder={
                                member && {
                                  ...member,
                                  name: member.characterName,
                                  href: member.characterId
                                    ? `/character/${member.sequentialId ?? member.characterId}`
                                    : undefined,
                                }
                              }
                              detail={member && !member.characterId ? "(NPP)" : undefined}
                            />
                            {member?.partyName && member.partyColor && (
                              <div className="mt-2 pl-10">
                                <PartyChip
                                  partyName={member.partyName}
                                  partyColor={member.partyColor}
                                  partyId={member.party}
                                  logoUrl={member.partyLogoUrl}
                                  countryId={countryId}
                                />
                              </div>
                            )}
                          </div>
                        </>
                      ) : (
                        <div className="min-w-0 flex-1">
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <h3 className="truncate text-body-lg font-semibold text-muted">
                              {pos.name}
                            </h3>
                            {member ? (
                              <span className="shrink-0 rounded-full border border-success/35 bg-success/10 px-2 py-0.5 text-body-sm font-medium text-success">
                                Filled
                              </span>
                            ) : isOnCooldown ? (
                              <span className="shrink-0 rounded-full border border-warning/35 bg-warning/10 px-2 py-0.5 text-body-sm font-medium text-warning">
                                Cooldown
                              </span>
                            ) : (
                              <span className="shrink-0 rounded-full border border-card-border bg-card-muted px-2 py-0.5 text-body-sm font-medium text-muted">
                                Vacant
                              </span>
                            )}
                          </div>
                          <OfficeholderPortrait
                            compact
                            holder={
                              member && {
                                ...member,
                                name: member.characterName,
                                href: member.characterId
                                  ? `/character/${member.sequentialId ?? member.characterId}`
                                  : undefined,
                              }
                            }
                            detail={member && !member.characterId ? "(NPP)" : undefined}
                          />
                          <div className="mt-2.5 flex flex-wrap items-center gap-2 pl-10">
                            {member?.partyName && member.partyColor && (
                              <PartyChip
                                partyName={member.partyName}
                                partyColor={member.partyColor}
                                partyId={member.party}
                                logoUrl={member.partyLogoUrl}
                                countryId={countryId}
                              />
                            )}
                            {isOnCooldown && !member && (
                              <span className="text-body-sm text-warning">
                                Cooldown: {formatCooldownRemaining(cooldownUntil!)}
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    {(!pos.isHeadOfGovernment ||
                      (state.data!.isPrimeMinister && !pos.isHeadOfGovernment)) && (
                      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-card-border/60 bg-card-muted/30 px-4 py-2.5">
                        {!pos.isHeadOfGovernment ? (
                          <Link
                            href={`${governmentLinkPath}/cabinet/${pos.id}/office`}
                            className="text-body-sm font-medium text-primary hover:underline"
                          >
                            View office →
                          </Link>
                        ) : (
                          <span />
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          {state.data!.isPrimeMinister &&
                            !member &&
                            !isOnCooldown &&
                            !pos.isHeadOfGovernment && (
                              <Button
                                variant="secondary"
                                onClick={() => handleOpenAppointModal(pos)}
                                disabled={isLoading}
                              >
                                {isLoading ? "..." : "Appoint"}
                              </Button>
                            )}
                          {state.data!.isPrimeMinister && member && !pos.isHeadOfGovernment && (
                            <Button
                              variant="secondary"
                              onClick={() => handleFire(pos.id)}
                              disabled={isLoading}
                              aria-label={`Remove ${member.characterName} from ${pos.name}`}
                              className="shrink-0 border-error/40 text-error hover:bg-error/10 hover:text-error"
                            >
                              {isLoading ? "..." : "Fire"}
                            </Button>
                          )}
                          {/* Issue #859: only the holder may resign their own
                              seat. UK surface only. */}
                          {countryHasFeature("ukUi", config.countryId) &&
                            member?.characterId &&
                            state.data!.myPositionId === pos.id &&
                            !pos.isHeadOfGovernment && (
                              <Button
                                variant="secondary"
                                onClick={() => handleResign(pos.id)}
                                disabled={isLoading}
                                aria-label={`Resign as ${pos.name}`}
                                className="shrink-0"
                              >
                                {isLoading ? "..." : "Resign"}
                              </Button>
                            )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              };

              return (
                <>
                  <p className="max-w-3xl text-body text-muted">{description}</p>

                  {hogPosition && (
                    <section aria-label="Head of government">
                      {renderSeatCard(hogPosition, true)}
                    </section>
                  )}

                  <section className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h2 className="text-body font-semibold text-foreground">Cabinet positions</h2>
                      {portfolioPositions.length > 0 && (
                        <div
                          className="flex flex-wrap items-center gap-1.5"
                          role="group"
                          aria-label="Filter cabinet positions"
                        >
                          {filterOptions.map((opt) => {
                            const active = rosterFilter === opt.key;
                            return (
                              <button
                                key={opt.key}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setRosterFilter(opt.key)}
                                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-body-sm font-medium transition-colors ${
                                  active
                                    ? "border-primary/50 bg-primary/15 text-primary"
                                    : "border-card-border bg-card text-muted hover:bg-card-elevated hover:text-foreground"
                                }`}
                              >
                                {opt.label}
                                <span className="font-mono opacity-80">{opt.count}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    {visiblePortfolios.length === 0 && portfolioPositions.length > 0 ? (
                      <div className="rounded-xl border border-card-border bg-card p-6 text-center text-body text-muted">
                        No cabinet positions match this filter.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        {/* Render the API roster — it is year-resolved (era-gated
                            seats filtered, era names substituted), unlike the static
                            config.positions. */}
                        {visiblePortfolios.map((pos) => renderSeatCard(pos, false))}
                      </div>
                    )}
                  </section>

                  {/* Issue #859 mechanics: reshuffle token + roster editor for the
                      PM, holder-only resignation above, PM-only whip controls
                      below. UK surface only; other parliamentary countries keep
                      the appoint/fire flow unchanged. */}
                  {countryHasFeature("ukUi", config.countryId) && (
                    <>
                      <ReshufflePanel
                        countryId={countryId}
                        seats={state.data!.positions.map((position) => ({
                          id: position.id,
                          name: position.name,
                          isHeadOfGovernment: position.isHeadOfGovernment,
                          member: position.member
                            ? {
                                characterName: position.member.characterName,
                                isNPP: position.member.isNPP,
                              }
                            : null,
                        }))}
                        available={state.data!.reshuffle?.available ?? false}
                        reason={state.data!.reshuffle?.reason ?? "reshuffle status unavailable"}
                        isPrimeMinister={state.data!.isPrimeMinister}
                        candidates={state.eligibleCharacters}
                        candidatesLoading={state.charactersLoading}
                        onLoadCandidates={fetchEligibleCharacters}
                        onSubmitted={fetchData}
                      />
                      {state.data!.isPrimeMinister && <WhipPanel countryId={countryId} />}
                    </>
                  )}
                </>
              );
            })()}
        </main>
      </div>

      {state.selectedPosition && (
        <AppointModal
          isOpen={state.isAppointModalOpen}
          onClose={handleCloseAppointModal}
          position={state.selectedPosition}
          characters={state.eligibleCharacters}
          loading={state.charactersLoading}
          chamberMemberLabel={config.chamberMemberLabel}
          chamberName={config.chamberName}
          requiresLegislativeSeat={parliamentaryCabinetRequiresSeat(
            countryId,
            state.data?.isOnePartyState ?? false
          )}
          onAppoint={handleAppoint}
        />
      )}
    </>
  );
}

"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useCallback, useEffect, useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/contexts/ToastContext";
import { getPartyHex } from "@/lib/utils/politics";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import { executiveUrl, scotusJusticeOfficeUrl } from "@/lib/urls";
import { SCOTUS_HERO_IMAGE_URL } from "@/lib/scotus/justiceImages";
import { formatDeathChancePercent } from "@/lib/scotus/tenure";
import { ScotusSeatCard, vacancyNotice, type SeatCardData } from "./components/ScotusSeatCard";
import {
  ScotusNominateModal,
  type NomineeMode,
  type NominateCharacterOption,
  type NominatePartyOption,
} from "./components/ScotusNominateModal";
import { ScotusVoteRow, type ScotusNominationRow } from "./components/ScotusVoteRow";
import { CountryFlag } from "@/components/CountryFlag";
import { DocketExplainer, DocketHistoryTab } from "./components/DocketHistoryTab";
import { ConstitutionalChallengesPanel } from "./components/ConstitutionalChallengesPanel";

interface ScotusResponse {
  seats: SeatCardData[];
  nominations: ScotusNominationRow[];
  isPresident: boolean;
  isSenator: boolean;
  isJustice: boolean;
  mySeatNumber: number | null;
  rpMode?: boolean;
}

interface PartyOption {
  id: string;
  name: string;
  color: string;
}

type TabKey = "bench" | "docket" | "challenges";

/** Hero banner (public-domain U.S. Supreme Court building). Uses next/image
 *  `unoptimized` because the external host is not in next.config remotePatterns;
 *  hides itself on a load error so a broken image never leaves an empty band. */
function ScotusHero() {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <div className="relative h-40 w-full sm:h-48">
      <Image
        src={SCOTUS_HERO_IMAGE_URL}
        alt="United States Supreme Court building"
        fill
        priority
        unoptimized
        sizes="100vw"
        className="object-cover object-[center_30%]"
        onError={() => setFailed(true)}
      />
      <div className="absolute inset-0 bg-gradient-to-t from-card via-card/40 to-transparent" />
    </div>
  );
}

/**
 * SCOTUS UI, US only: bench composition, presidential nomination, Senate
 * confirmation, and Docket History. Mirrors PresidentialCabinetClient and
 * CabinetNominateModal/CabinetVoteRow for consistent look and feel rather
 * than inventing a new pattern.
 */
export default function SupremeCourtClient({ countryId }: { countryId: CountryId }) {
  const code = countryId.toLowerCase();
  const isUS = countryId === COUNTRY_CLIENT_CONFIGS.US.id;
  const countryQuery = `?country=${encodeURIComponent(countryId)}`;
  const { showToast } = useToast();

  const [data, setData] = useState<ScotusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>("bench");

  const [parties, setParties] = useState<PartyOption[]>([]);

  const [nominateModal, setNominateModal] = useState(false);
  const [selectedSeatNumber, setSelectedSeatNumber] = useState<number | null>(null);
  const [nominateForm, setNominateForm] = useState<{
    mode: NomineeMode;
    characters: NominateCharacterOption[];
    npps: NominateCharacterOption[];
    selectedCharId: string;
    selectedNppId: string;
    selectedPartyId: string;
    rpInstantConfirm: boolean;
  }>({
    mode: "character",
    characters: [],
    npps: [],
    selectedCharId: "",
    selectedNppId: "",
    selectedPartyId: "",
    rpInstantConfirm: false,
  });
  const [submitting, setSubmitting] = useState(false);
  const [nominateError, setNominateError] = useState("");
  const [votingId, setVotingId] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/whitehouse/scotus${countryQuery}`);
      if (!response.ok) {
        setError("Failed to load Supreme Court data. Please try again.");
        return;
      }
      setData((await response.json()) as ScotusResponse);
    } catch {
      setError("Network error - could not reach the server.");
    } finally {
      setLoading(false);
    }
  }, [countryQuery]);

  useEffect(() => {
    if (!isUS) {
      setLoading(false);
      return;
    }
    fetchData();
  }, [fetchData, isUS]);

  useEffect(() => {
    if (!isUS) return;
    fetch(`/api/country/${code}/parties`)
      .then((res) => (res.ok ? res.json() : { parties: [] }))
      .then((json: { parties?: { id: string; name: string; color: string }[] }) => {
        setParties(
          (json.parties ?? [])
            .filter((p) => p.id !== "independent")
            .map((p) => ({ id: p.id, name: p.name, color: p.color }))
        );
      })
      .catch(() => setParties([]));
  }, [code, isUS]);

  useEffect(() => {
    if (!nominateModal || !data?.isPresident) return;
    fetch(`/api/whitehouse/cabinet/characters${countryQuery}`)
      .then((res) => (res.ok ? res.json() : { characters: [] }))
      .then(
        (json: { characters?: NominateCharacterOption[]; npps?: NominateCharacterOption[] }) => {
          setNominateForm((prev) => ({
            ...prev,
            characters: json.characters ?? [],
            npps: json.npps ?? [],
          }));
        }
      )
      .catch(() => {
        setNominateForm((prev) => ({ ...prev, characters: [], npps: [] }));
      });
  }, [nominateModal, data?.isPresident, countryQuery]);

  const partyMap = useMemo(() => new Map(parties.map((p) => [p.id, p])), [parties]);
  const partyOptions: NominatePartyOption[] = useMemo(
    () => parties.map((p) => ({ id: p.id, name: p.name })),
    [parties]
  );

  function resolveParty(partyId: string | null): { name: string | null; color: string | null } {
    if (!partyId) return { name: null, color: null };
    const known = partyMap.get(partyId);
    return { name: known?.name ?? partyId, color: getPartyHex(partyId, known?.color) };
  }

  const vacantSeats = useMemo(() => data?.seats.filter((s) => s.vacant) ?? [], [data]);
  const nominationBySeat = useMemo(
    () => new Map((data?.nominations ?? []).map((n) => [n.seatNumber, n])),
    [data]
  );
  const seatedCount = data?.seats.filter((s) => !s.vacant).length ?? 0;

  function openNominateModal(seatNumber?: number) {
    setSelectedSeatNumber(seatNumber ?? null);
    setNominateForm((prev) => ({
      ...prev,
      mode: "character",
      selectedCharId: "",
      selectedNppId: "",
      selectedPartyId: "",
      rpInstantConfirm: false,
    }));
    setNominateError("");
    setNominateModal(true);
  }

  async function handleNominate() {
    if (!selectedSeatNumber) {
      setNominateError("Select a seat");
      return;
    }
    if (nominateForm.mode === "character" && !nominateForm.selectedCharId) {
      setNominateError("Select a nominee");
      return;
    }
    if (nominateForm.mode === "existing-npp" && !nominateForm.selectedNppId) {
      setNominateError("Select an AI candidate");
      return;
    }
    if (nominateForm.mode === "npp" && !nominateForm.selectedPartyId) {
      setNominateError("Select a party");
      return;
    }
    setSubmitting(true);
    setNominateError("");
    try {
      const response = await fetch("/api/whitehouse/scotus/nominate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          seatNumber: selectedSeatNumber,
          ...(data?.rpMode && nominateForm.rpInstantConfirm ? { rpInstantConfirm: true } : {}),
          ...(nominateForm.mode === "character"
            ? { nomineeCharacterId: nominateForm.selectedCharId }
            : nominateForm.mode === "existing-npp"
              ? { nomineeNppId: nominateForm.selectedNppId }
              : { nppLegalScholarParty: nominateForm.selectedPartyId }),
        }),
      });
      const json = (await response.json()) as { message?: string; error?: string };
      if (!response.ok) {
        setNominateError(apiErrorText(json, "Failed to submit nomination"));
        return;
      }
      showToast(json.message ?? "Nomination submitted", "success");
      setNominateModal(false);
      await fetchData();
    } catch {
      setNominateError("Network error - please try again");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVote(nominationId: string, vote: "for" | "against" | "abstain") {
    setVotingId(nominationId);
    try {
      const response = await fetch(`/api/whitehouse/scotus/nominations/${nominationId}/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vote }),
      });
      const json = (await response.json()) as { message?: string; error?: string };
      if (!response.ok) {
        showToast(apiErrorText(json, "Failed to record vote"), "error");
        return;
      }
      showToast(json.message ?? "Vote recorded", "success");
      await fetchData();
    } catch {
      showToast("Network error - please try again", "error");
    } finally {
      setVotingId(null);
    }
  }

  if (!isUS) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
          <div className="rounded-xl border border-card-border bg-card p-8 text-center">
            <h1 className="text-heading font-semibold text-foreground">Supreme Court</h1>
            <p className="mt-2 text-body text-muted">
              The Supreme Court is currently modeled for the United States only.
            </p>
            <Link
              href={executiveUrl(countryId)}
              className="mt-4 inline-block text-body text-primary hover:underline"
            >
              Back to {COUNTRY_CLIENT_CONFIGS[countryId]?.executiveTitle ?? "Executive"}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
          <Skeleton className="h-40 rounded-2xl" />
          <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
            {Array.from({ length: 9 }).map((_, i) => (
              <Skeleton key={i} className="h-32 rounded-xl" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
          <div className="rounded-xl border border-card-border bg-card p-8 text-center">
            <p className="mb-4 text-muted">{error ?? "Failed to load Supreme Court data."}</p>
            <Button variant="primary" onClick={fetchData}>
              Retry
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const activeNominations = data.nominations;

  return (
    <>
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-7xl space-y-6 overflow-x-hidden px-4 py-6 sm:px-6 sm:py-8">
          <nav className="flex flex-wrap items-center gap-2 text-body-sm text-muted">
            <Link
              href={`/country/${code}`}
              className="inline-flex items-center gap-1.5 font-medium text-foreground transition-colors hover:text-primary"
            >
              <CountryFlag
                country={countryId}
                size="sm"
                className="shrink-0 rounded-[2px]"
                aria-hidden="true"
              />
              <span>{COUNTRY_CLIENT_CONFIGS[countryId]?.name ?? "United States"}</span>
            </Link>
            <span aria-hidden="true">/</span>
            <Link href="/whitehouse" className="transition-colors hover:text-foreground">
              White House
            </Link>
            <span aria-hidden="true">/</span>
            <span className="text-foreground">Supreme Court</span>
            <span className="ml-auto flex flex-wrap items-center gap-3">
              <a href="#senate-confirmations" className="transition-colors hover:text-foreground">
                Senate confirmations
              </a>
              {data.isJustice && (
                <Link
                  href={scotusJusticeOfficeUrl(countryId)}
                  className="font-medium text-primary transition-colors hover:underline"
                >
                  My justice office
                </Link>
              )}
            </span>
          </nav>

          <header className="overflow-hidden rounded-2xl border border-card-border bg-card shadow-card">
            <ScotusHero />
            <div className="p-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <h1 className="text-heading font-bold text-foreground">Supreme Court</h1>
                  <p className="mt-1 max-w-2xl text-body text-muted">
                    Nine seats. The President nominates and the Senate confirms by simple majority.
                  </p>
                </div>
                {data.isPresident && vacantSeats.length > 0 && activeTab !== "bench" && (
                  <Button variant="primary" onClick={() => openNominateModal()}>
                    Nominate a justice
                  </Button>
                )}
              </div>
              <details className="mt-3 max-w-2xl text-body text-muted">
                <summary className="cursor-pointer font-medium text-foreground">
                  How the Court works
                </summary>
                <div className="mt-2 space-y-2">
                  <p>
                    Original justices with a scheduled departure leave on their historical dates.
                    Others can leave after the historical records end. Player and NPP justices have
                    a {formatDeathChancePercent()} chance of dying each turn after their first two
                    years.
                  </p>
                  <DocketExplainer />
                </div>
              </details>
            </div>
            <div className="grid grid-cols-3 gap-px border-t border-card-border bg-card-border">
              <div className="bg-card px-5 py-3.5">
                <span className="text-body-sm font-medium uppercase tracking-[0.06em] text-muted">
                  Seated
                </span>
                <p className="mt-0.5 font-mono text-body-lg font-bold tabular-nums text-foreground">
                  {seatedCount}
                  <span className="text-body-sm font-normal text-muted"> / 9</span>
                </p>
              </div>
              <div className="bg-card px-5 py-3.5">
                <span className="text-body-sm font-medium uppercase tracking-[0.06em] text-muted">
                  Vacant
                </span>
                <p
                  className={`mt-0.5 font-mono text-body-lg font-bold tabular-nums ${
                    vacantSeats.length > 0 ? "text-warning" : "text-foreground"
                  }`}
                >
                  {vacantSeats.length}
                </p>
              </div>
              <div className="bg-card px-5 py-3.5">
                <span className="text-body-sm font-medium uppercase tracking-[0.06em] text-muted">
                  Pending votes
                </span>
                <p
                  className={`mt-0.5 font-mono text-body-lg font-bold tabular-nums ${
                    activeNominations.length > 0 ? "text-primary" : "text-foreground"
                  }`}
                >
                  {activeNominations.length}
                </p>
              </div>
            </div>
          </header>

          <section
            id="senate-confirmations"
            className="scroll-mt-24 rounded-xl border border-card-border bg-card p-4 shadow-card"
          >
            <h2 className="text-body-lg font-semibold text-foreground">Senate confirmations</h2>
            {activeNominations.length === 0 ? (
              <p className="text-body text-muted">
                No Supreme Court nominations are awaiting a vote.
              </p>
            ) : (
              <div className="mt-3 space-y-3">
                {activeNominations.map((nomination) => (
                  <ScotusVoteRow
                    key={nomination.id}
                    nomination={nomination}
                    isSenator={data.isSenator}
                    onVote={handleVote}
                    votingId={votingId}
                  />
                ))}
              </div>
            )}
          </section>

          <nav
            className="flex gap-1 overflow-x-auto border-b border-card-border"
            aria-label="Supreme Court sections"
          >
            <button
              onClick={() => setActiveTab("bench")}
              className={`shrink-0 whitespace-nowrap border-b-2 px-4 py-2.5 text-body font-medium transition-colors ${
                activeTab === "bench"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
              aria-current={activeTab === "bench" ? "page" : undefined}
            >
              Bench
            </button>
            <button
              onClick={() => setActiveTab("docket")}
              className={`shrink-0 whitespace-nowrap border-b-2 px-4 py-2.5 text-body font-medium transition-colors ${
                activeTab === "docket"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
              aria-current={activeTab === "docket" ? "page" : undefined}
            >
              Docket
            </button>
            <button
              onClick={() => setActiveTab("challenges")}
              className={`shrink-0 whitespace-nowrap border-b-2 px-4 py-2.5 text-body font-medium transition-colors ${
                activeTab === "challenges"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
              aria-current={activeTab === "challenges" ? "page" : undefined}
            >
              Constitutional Challenges
            </button>
          </nav>

          {activeTab === "bench" && (
            <>
              {data.isPresident && vacantSeats.length > 0 && (
                <div className="rounded-xl border border-warning/40 border-l-4 border-l-warning bg-warning/5 p-4 shadow-card">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <h2 className="text-body-lg font-semibold text-foreground">
                        Vacancy action required
                      </h2>
                      <p className="text-body text-muted">
                        Sends a nomination to the Senate for confirmation before the seat is filled.
                      </p>
                      {vacantSeats.map((seat) => (
                        <p key={seat.seatNumber} className="mt-1 text-body-sm text-muted">
                          {vacancyNotice(seat)}
                        </p>
                      ))}
                    </div>
                    <Button variant="primary" onClick={() => openNominateModal()}>
                      Nominate a justice
                    </Button>
                  </div>
                </div>
              )}

              <section>
                <h2 className="mb-4 text-body font-semibold text-muted">The bench</h2>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {data.seats.length === 0 ? (
                    <div className="col-span-full rounded-xl border border-card-border bg-card p-6 text-center text-body text-muted">
                      The Court has not been seeded for this game yet.
                    </div>
                  ) : (
                    data.seats.map((seat) => {
                      const { name, color } = resolveParty(seat.justiceParty);
                      const pendingForSeat = nominationBySeat.get(seat.seatNumber);
                      return (
                        <div key={seat.seatNumber}>
                          <ScotusSeatCard
                            seat={seat}
                            partyName={name}
                            partyColor={color}
                            canNominate={data.isPresident && !pendingForSeat}
                            onNominate={() => openNominateModal(seat.seatNumber)}
                          />
                          {pendingForSeat && (
                            <div className="mt-2 rounded-lg border border-warning/30 bg-warning/10 p-3">
                              <p className="truncate text-body-sm font-medium text-foreground">
                                {pendingForSeat.nomineeName} - Senate vote pending
                              </p>
                              {data.isPresident && (
                                <button
                                  onClick={() => openNominateModal(seat.seatNumber)}
                                  className="mt-1 text-body-sm text-primary hover:underline"
                                >
                                  Replace nomination
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>
            </>
          )}

          {activeTab === "docket" && <DocketHistoryTab countryCode={code} />}

          {activeTab === "challenges" && <ConstitutionalChallengesPanel countryCode={code} />}
        </div>
      </div>

      <ScotusNominateModal
        open={nominateModal}
        vacantSeats={vacantSeats.map((s) => ({
          seatNumber: s.seatNumber,
          hasPendingNomination: nominationBySeat.has(s.seatNumber),
        }))}
        characters={nominateForm.characters}
        npps={nominateForm.npps}
        parties={partyOptions}
        selectedSeatNumber={selectedSeatNumber}
        mode={nominateForm.mode}
        selectedCharId={nominateForm.selectedCharId}
        selectedNppId={nominateForm.selectedNppId}
        selectedPartyId={nominateForm.selectedPartyId}
        rpMode={data?.rpMode === true}
        rpInstantConfirm={nominateForm.rpInstantConfirm}
        message={nominateError}
        submitting={submitting}
        onSeatChange={setSelectedSeatNumber}
        onModeChange={(next) => setNominateForm((prev) => ({ ...prev, mode: next }))}
        onCharChange={(next) => setNominateForm((prev) => ({ ...prev, selectedCharId: next }))}
        onNppChange={(next) => setNominateForm((prev) => ({ ...prev, selectedNppId: next }))}
        onPartyChange={(next) => setNominateForm((prev) => ({ ...prev, selectedPartyId: next }))}
        onRpInstantChange={(next) =>
          setNominateForm((prev) => ({ ...prev, rpInstantConfirm: next }))
        }
        onSubmit={handleNominate}
        onCancel={() => setNominateModal(false)}
      />
    </>
  );
}

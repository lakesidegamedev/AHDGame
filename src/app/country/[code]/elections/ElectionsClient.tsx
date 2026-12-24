"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";

import { useGameEvents } from "@/hooks/useGameEvents";

import {
  useCallback,
  useEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  startTransition,
} from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { toElectionDisplay } from "@/lib/elections/electionDisplay";
import { fetchAllElections } from "@/lib/elections/fetchAllElections";
import { useCountdownTimer } from "@/hooks/useCountdownTimer";
import { useCountryManifestos } from "@/hooks/useCountryManifestos";
import { useElectionActions } from "@/hooks/useElectionActions";
import { type CountryId } from "@/lib/constants/countriesCore";
import { getCountryDisplayName } from "@/lib/country/countryDisplayNames";
import { getCountryRegionLabels } from "@/lib/country/countryRegionLabels";
import { getMessageStyle } from "@/lib/utils/formattersCore";
import type { CharacterBasic, ElectionDisplay, GameStateDisplay } from "@/lib/db/types/display";
import type { CompositionResponse } from "@/lib/elections/electionResponseTypes";
import { EmptyState } from "@/components/ui";
import { CountryFlag } from "@/components/CountryFlag";
import { isMapAvailable, selectElectionGroups } from "@/app/elections/components/electionsMapModel";
import { useHasSession } from "@/contexts/AuthDataContext";
import {
  electionNightTitle,
  pickElectionNightAnchor,
} from "@/lib/elections/liveResults/electionNightChrome";
import { resolveChamberForOffice } from "@/lib/elections/officeResolution";
import { CommonsCarveUpPanel } from "@/components/uk/elections/CommonsCarveUpPanel";
import { ManifestoFlavorBar } from "@/components/uk/elections/ManifestoFlavorBar";
import { buildCommonsCarveUpSlices } from "@/lib/countries/uk/elections/commonsCarveUp";
import { ELECTION_STATE_NAMES } from "@/app/elections/electionsHelpers";
import { isCommonsGeneralElection } from "@/lib/utils/electionLabels";
import {
  hasManifestoCampaign,
  nationalManifestoKey,
  usesNationalManifesto,
  usesPublicCampaignManifestos,
} from "@/lib/elections/manifestos/campaigns";

import {
  electionsHref,
  parseElectionsParams,
  toElectionsParams,
  type ElectionsFilters,
  type RaceFilter,
} from "./electionsUrlState";
import { buildOfficeSections, defaultOpenSections, summarize } from "./electionsSelectors";
import { ElectionsHero } from "./components/ElectionsHero";
import { ElectionsControls } from "./components/ElectionsControls";
import { ElectionsSkeleton } from "./components/ElectionsSkeleton";
import { EMBEDDED_RESULTS_PLACEHOLDER_CLASS } from "@/components/elections/liveResults/embeddedResultsPlaceholder";
import { OfficeSection } from "./components/OfficeSection";
import { apiErrorText } from "@/lib/errors/catalog";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

// The map pulls in react-simple-maps and only renders behind a toggle, so keep
// it out of this page's initial bundle.
const ElectionMap = dynamic(
  () => import("@/app/elections/components/ElectionMap").then((m) => m.ElectionMap),
  {
    ssr: false,
    loading: () => (
      <div className="h-[400px] w-full animate-pulse rounded-xl border border-card-border bg-card" />
    ),
  }
);

// Chamber composition only renders once the viewer narrows to a single office,
// so it is interaction-only. It drags in the seat chart with it; keeping the
// panel's own frame while the chunk loads means the list below does not jump.
const ChamberComposition = dynamic(
  () => import("@/app/elections/components/ChamberComposition").then((m) => m.ChamberComposition),
  {
    ssr: false,
    loading: () => (
      <div className="h-64 w-full animate-pulse rounded-xl border border-card-border bg-card" />
    ),
  }
);

// Live results only render on an election night, and the embed's chain reaches
// the turn engine's seat allocation tables. Its own loading state is the same
// placeholder, sized to the finished board, so neither step moves the list.
const EmbeddedParliamentaryResults = dynamic(
  () =>
    import("@/components/elections/liveResults/EmbeddedParliamentaryResults").then(
      (m) => m.EmbeddedParliamentaryResults
    ),
  {
    ssr: false,
    loading: () => <div className={EMBEDDED_RESULTS_PLACEHOLDER_CLASS} aria-hidden />,
  }
);

/** Must stay <= the GET /api/elections max limit so one request covers a country. */

interface ElectionsClientProps {
  code: string;
  /** Server-seeded elections so the list renders without a client round trip. */
  initialElections?: ElectionDisplay[];
}

export default function ElectionsClient({ code, initialElections }: ElectionsClientProps) {
  const countryId = code.toUpperCase() as CountryId;
  const countryName = getCountryDisplayName(countryId);
  const regionLabels = getCountryRegionLabels(countryId);
  const regionLabel = regionLabels?.singular ?? "State";
  const regionLabelPlural = regionLabels?.plural ?? "States";

  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const [elections, setElections] = useState<ElectionDisplay[]>(initialElections ?? []);
  const [character, setCharacter] = useState<CharacterBasic | null>(null);
  const [characterChecked, setCharacterChecked] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [, setGameState] = useState<GameStateDisplay | null>(null);
  const [composition, setComposition] = useState<CompositionResponse | null>(null);
  const [loading, setLoading] = useState(initialElections === undefined);
  const skipInitialFetch = useRef(initialElections !== undefined);

  // The URL is the single source of truth for every filter, so a view is
  // linkable and survives back/forward. `useOptimistic` applies a change at once
  // and reconciles when the navigation commits, otherwise the controls freeze
  // until the server payload lands and a second click merges from stale state.
  const urlFilters = useMemo(
    () => parseElectionsParams(searchParams, countryId),
    [searchParams, countryId]
  );
  const [filters, applyOptimisticFilters] = useOptimistic(urlFilters);

  const navigate = useCallback(
    (next: Partial<ElectionsFilters>, mode: "push" | "replace") => {
      const merged = { ...filters, ...next };
      const qs = toElectionsParams(merged).toString();
      const url = qs ? `${pathname}?${qs}` : pathname;
      startTransition(() => {
        applyOptimisticFilters(merged);
        if (mode === "push") router.push(url, { scroll: false });
        else router.replace(url, { scroll: false });
      });
    },
    [filters, pathname, router, applyOptimisticFilters]
  );

  useCountdownTimer();

  // A signed-out visitor has no character. Asking anyway answers 401, which is
  // a console error on an otherwise public page.
  const hasSession = useHasSession();

  const fetchSecondary = useCallback(async () => {
    try {
      const opts = { signal: AbortSignal.timeout(15_000) };
      const [charRes, compositionRes, gameStateRes] = await Promise.all([
        hasSession ? fetch("/api/character/me", opts) : Promise.resolve(null),
        fetch(`/api/elections/composition?country=${countryId}`, opts),
        fetch(`/api/game/turn/status`, opts),
      ]);
      if (charRes?.ok) {
        const data = await charRes.json();
        setCharacter(data.character);
        setCharacterChecked(true);
      } else if (!charRes || charRes.status === 404) {
        setCharacterChecked(true);
      }
      if (compositionRes.ok) setComposition(await compositionRes.json());
      if (gameStateRes.ok) {
        const gs = await gameStateRes.json();
        setGameState({
          isActive: gs.isActive,
          pausedAt: gs.pausedAt ?? null,
          lastTurnProcessed: gs.lastTurnProcessed ?? null,
          currentYear: gs.currentYear,
          currentTurn: gs.currentTurn,
        });
      }
    } catch (err) {
      console.error("Error fetching election secondaries:", err);
    }
  }, [countryId, hasSession]);

  const fetchData = useCallback(
    async (background = false) => {
      if (!background) setLoading(true);
      setFetchError(null);
      try {
        const result = await fetchAllElections(countryId);
        setElections(result.elections.map(toElectionDisplay));
        if (result.error) setFetchError(apiErrorText(result, "Request failed. Try again."));
        await fetchSecondary();
      } catch (err) {
        console.error("Error fetching elections:", err);
        setFetchError(String(err));
      } finally {
        setLoading(false);
      }
    },
    [countryId, fetchSecondary]
  );

  useEffect(() => {
    if (skipInitialFetch.current) {
      skipInitialFetch.current = false;
      fetchSecondary();
      return;
    }
    fetchData();
  }, [fetchData, fetchSecondary]);
  useGameEvents(() => void fetchData(true), ["turn_complete", "market_tick"]);

  const {
    actionLoading,
    message,
    handleEnterRace,
    handleWithdraw,
    isInRace,
    isInAnyRace,
    confirmDialog,
  } = useElectionActions({ character, elections, onSuccess: fetchData });

  const allRegions = useMemo(() => [...new Set(elections.map((e) => e.state))].sort(), [elections]);

  // One derivation for both views: `mapGroups` stays country-wide while the list honors the region filter. Separate derivations let the map read region-filtered data and collapse to one region.
  const { listElections: filtered, mapGroups: groupsAll } = useMemo(
    () =>
      selectElectionGroups(elections, allRegions, {
        race: filters.race,
        hideUpcoming: filters.hideUpcoming,
        competitive: filters.competitive,
        primary: filters.primary,
        contest: filters.contest,
        region: filters.state,
      }),
    [
      elections,
      allRegions,
      filters.race,
      filters.hideUpcoming,
      filters.competitive,
      filters.primary,
      filters.contest,
      filters.state,
    ]
  );

  // Every contested Commons race renders a manifesto bar (see `sectionFooter`).
  // Derived from the UNFILTERED list on purpose: the bars are the same whatever
  // the viewer has filtered to, so keying off `filtered` would refetch the whole
  // batch on every filter click.
  const manifestoCampaigns = useMemo(() => {
    if (!hasSession) return [];
    if (countryHasFeature("ukUi", countryId)) {
      return elections.filter(
        (e) => isCommonsGeneralElection(e.electionType) && e.candidates.length > 0
      );
    }
    const campaigns = new Map<string, ElectionDisplay>();
    for (const election of elections) {
      if (!hasManifestoCampaign(countryId, election.electionType)) continue;
      if (election.status !== "active" && election.status !== "upcoming") continue;
      const key = usesNationalManifesto(countryId)
        ? nationalManifestoKey(countryId, election)
        : election.id;
      if (key && !campaigns.has(key)) campaigns.set(key, election);
    }
    return [...campaigns.values()];
  }, [countryId, elections, hasSession]);
  const manifestoElectionIds = manifestoCampaigns.map(({ id }) => id);
  const manifestos = useCountryManifestos(code, manifestoElectionIds);

  const sections = useMemo(() => buildOfficeSections(countryId, filtered), [countryId, filtered]);
  const summary = useMemo(() => summarize(filtered), [filtered]);

  // `null` means the viewer has not chosen, so the page opens the largest
  // section. An explicit empty array is a deliberate all-collapsed.
  const openSections = filters.open ?? defaultOpenSections(sections);
  const toggleSection = useCallback(
    (key: string) => {
      const current = filters.open ?? defaultOpenSections(sections);
      const next = current.includes(key) ? current.filter((k) => k !== key) : [...current, key];
      navigate({ open: next }, "replace");
    },
    [filters.open, sections, navigate]
  );

  const mapAvailable = isMapAvailable(countryId, filters.race, groupsAll);
  const effectiveView = mapAvailable ? filters.view : "list";

  // The composition panel needs a single chamber to describe, so it shows only
  // when the viewer has narrowed to one office that sits in one.
  const compositionChamber = useMemo(() => {
    if (!filters.race) return null;
    const officeKey = filters.race.includes("-") ? filters.race.split("-")[0] : filters.race;
    return resolveChamberForOffice(countryId, officeKey);
  }, [countryId, filters.race]);

  /**
   * UK Commons races carry a demographic carve-up and a manifesto bar. They were
   * rendered per race in the old card list; here they sit under the section's
   * table so a contested race keeps its detail without turning every row into a
   * panel. Only contested races have anything to show.
   */
  const sectionFooter = useCallback(
    (sectionKey: string) => {
      if (!countryHasFeature("ukUi", countryId) || sectionKey !== "commons") return null;
      const contested = filtered.filter(
        (e) => isCommonsGeneralElection(e.electionType) && e.candidates.length > 0
      );
      if (contested.length === 0) return null;
      const content = (
        <div className="space-y-4">
          {contested.map((election) => {
            const carveUp = buildCommonsCarveUpSlices(election);
            return (
              <div key={election.id} className="space-y-3">
                <ManifestoFlavorBar countryCode={code} electionId={election.id} data={manifestos} />
                <CommonsCarveUpPanel
                  regionName={
                    ELECTION_STATE_NAMES[election.state] ??
                    displayCanadianRegionCode(election.state)
                  }
                  regionId={election.state}
                  slices={carveUp.slices}
                  topDemographics={carveUp.topDemographics}
                />
              </div>
            );
          })}
        </div>
      );
      if (contested.length === 1) return content;
      return (
        <details className="rounded-xl border border-card-border bg-card/50 p-4">
          <summary className="cursor-pointer text-body-sm font-medium text-foreground hover:text-primary">
            Demographic carve-ups &amp; manifestos ({contested.length} contested races)
          </summary>
          <div className="mt-4">{content}</div>
        </details>
      );
    },
    [countryId, filtered, code, manifestos]
  );

  return (
    <div className="min-h-screen bg-background pb-16">
      {confirmDialog}
      <main className="mx-auto min-w-0 max-w-7xl space-y-6 overflow-x-hidden px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        {loading ? (
          <ElectionsSkeleton />
        ) : (
          <>
            <div className="flex items-center gap-2 text-body-sm text-muted">
              <Link
                href={`/country/${code.toLowerCase()}`}
                className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground hover:underline"
              >
                <CountryFlag country={countryId} size="sm" />
                <span>← {countryName}</span>
              </Link>
              <span>/</span>
              <span className="font-medium text-foreground">Elections</span>
            </div>

            <ElectionsHero countryName={countryName} summary={summary} showStats />

            {message && (
              <div className={`rounded-lg p-4 ${getMessageStyle(message)}`}>{message}</div>
            )}

            {fetchError && (
              <div className="rounded-xl border border-error/50 bg-error/10 p-4">
                <p className="text-error">
                  Failed to load election data. Please try refreshing the page.
                </p>
              </div>
            )}

            {!character && characterChecked && (
              <div className="rounded-xl border border-warning/50 bg-warning/10 p-4">
                <p className="text-warning">
                  You need to{" "}
                  <Link href="/register" className="underline hover:text-warning">
                    create a character
                  </Link>{" "}
                  before you can stand in an election.
                </p>
              </div>
            )}

            <ElectionsControls
              countryId={countryId}
              regionLabel={regionLabel}
              regionLabelPlural={regionLabelPlural}
              availableRegions={allRegions}
              race={filters.race}
              region={filters.state}
              competitive={filters.competitive}
              hideUpcoming={filters.hideUpcoming}
              primary={filters.primary}
              contest={filters.contest}
              view={effectiveView}
              mapAvailable={mapAvailable}
              onRace={(race: RaceFilter) => navigate({ race, open: null }, "push")}
              onRegion={(state) => navigate({ state }, "push")}
              onToggleCompetitive={() => navigate({ competitive: !filters.competitive }, "replace")}
              onToggleHideUpcoming={() =>
                navigate({ hideUpcoming: !filters.hideUpcoming }, "replace")
              }
              onPrimary={(primary) => navigate({ primary }, "replace")}
              onContest={(contest) => navigate({ contest }, "replace")}
              onView={(view) => navigate({ view }, "push")}
            />

            {usesPublicCampaignManifestos(countryId) && manifestoCampaigns.length > 0 && (
              <div className="space-y-2">
                <ManifestoFlavorBar
                  countryCode={code}
                  electionId={manifestoCampaigns[0].id}
                  data={manifestos}
                  authoringClosed={
                    manifestoCampaigns[0].status === "active" &&
                    manifestoCampaigns[0].inPrimary === false
                  }
                />
                {manifestoCampaigns.length > 1 && (
                  <details className="rounded-xl border border-card-border bg-card/50 px-4 py-2.5">
                    <summary className="cursor-pointer text-body-sm font-medium text-muted hover:text-foreground">
                      Other active manifestos ({manifestoCampaigns.length - 1})
                    </summary>
                    <div className="mt-3 space-y-2">
                      {manifestoCampaigns.slice(1).map((election) => (
                        <ManifestoFlavorBar
                          key={election.id}
                          countryCode={code}
                          electionId={election.id}
                          data={manifestos}
                          authoringClosed={
                            election.status === "active" && election.inPrimary === false
                          }
                        />
                      ))}
                    </div>
                  </details>
                )}
              </div>
            )}

            {composition && compositionChamber && (
              <ChamberComposition
                composition={composition}
                chamberKey={compositionChamber.key}
                activeSenateClass={
                  filters.race.includes("-")
                    ? Number.parseInt(filters.race.split("-")[1] ?? "", 10) || null
                    : composition.activeUpperClass
                }
              />
            )}

            {(() => {
              const anchor = pickElectionNightAnchor(filtered);
              if (!anchor) return null;
              return (
                <EmbeddedParliamentaryResults
                  electionId={anchor.id}
                  electionType={anchor.electionType}
                  title={electionNightTitle(anchor.electionType)}
                />
              );
            })()}

            {effectiveView === "map" && (
              <div className="rounded-xl border border-card-border bg-card p-5">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="text-body font-semibold text-foreground">Election map</h2>
                  <span className="text-body-sm text-muted">
                    Click a {regionLabel.toLowerCase()} to see its races
                  </span>
                </div>
                <ElectionMap
                  countryId={countryId}
                  electionsByState={groupsAll}
                  onRegionClick={(regionId) => navigate({ state: regionId, view: "list" }, "push")}
                  regionHref={(regionId) =>
                    electionsHref(pathname, { ...filters, state: regionId, view: "list" })
                  }
                />
              </div>
            )}

            {effectiveView === "list" &&
              (sections.length === 0 ? (
                <div className="rounded-xl border border-card-border bg-card p-12">
                  <EmptyState
                    title="No races match these filters"
                    description="Clear a filter, or check back when the next cycle opens."
                    actionLabel={`Back to ${countryName}`}
                    actionHref={`/country/${code.toLowerCase()}`}
                  />
                </div>
              ) : (
                <div className="space-y-6">
                  {sections.map((section) => (
                    <OfficeSection
                      key={section.key}
                      section={section}
                      regionLabel={regionLabel}
                      expanded={openSections.includes(section.key)}
                      onToggle={toggleSection}
                      character={character}
                      isInRace={isInRace}
                      isInAnyRace={isInAnyRace}
                      actionLoading={actionLoading}
                      onEnterRace={handleEnterRace}
                      onWithdraw={handleWithdraw}
                      footer={sectionFooter(section.key)}
                    />
                  ))}
                </div>
              ))}

            <div className="pt-2">
              <Link
                href={`/country/${code.toLowerCase()}`}
                className="text-body text-muted transition-colors hover:text-foreground"
              >
                &larr; Back to {countryName}
              </Link>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

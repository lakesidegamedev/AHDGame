"use client";

import { useEffect, useState, useRef } from "react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { useParams } from "next/navigation";
import { useCabinetOffice } from "./useCabinetOffice";
import { useMergerReviewQueue } from "./useMergerReviewQueue";
import { CabinetOfficeLayout } from "./components/CabinetOfficeLayout";
import { RestrictedOfficeNotice } from "./components/RestrictedOfficeNotice";
import { CabinetStatStrip } from "./components/CabinetStatStrip";
import { CabinetPositionRail } from "./components/CabinetPositionRail";
import { CabinetForceStrip } from "./components/CabinetForceStrip";
import { CabinetEstateStrip } from "./components/CabinetEstateStrip";
import { CabinetEnergyStrip } from "./components/CabinetEnergyStrip";
import { CabinetInfraStrip } from "./components/CabinetInfraStrip";
import { CabinetMonetaryStrip } from "./components/CabinetMonetaryStrip";
import { CabinetBannerUploader } from "./components/CabinetBannerUploader";
import { RegionalBreakdownTable } from "./components/RegionalBreakdownTable";
import { TierSettingPanel } from "./components/TierSettingPanel";
import { ActingLockProvider } from "./components/ActingLock";
import { ActingOfficeNotice } from "./components/ActingOfficeNotice";
import { RegionalTargetPanel } from "./components/RegionalTargetPanel";
import { DirectivesPanel } from "./components/DirectivesPanel";
import { AdvocacyTogglePanel } from "./components/AdvocacyTogglePanel";
import { MinisterialOrderPanel } from "./components/MinisterialOrderPanel";
import { EmergencyMechanicPanel } from "./components/EmergencyMechanicPanel";
import { ChancellorFundingPanel } from "./components/ChancellorFundingPanel";
import type { MilitaryUnit } from "@/lib/db/types/militaryUnit";
import {
  resolveCabinetTabs,
  isFinanceMinister,
  isForeignMinister,
  isDefenseMinister,
  isIntelligenceMinister,
  isCompetitionSeat,
  type CabinetTabId,
} from "./cabinetTabs";
import { FOREIGN_AFFAIRS_POSITION_BY_COUNTRY } from "@/lib/constants/internationalOrganizations";
import {
  getCabinetMechanics,
  getCabinetPositions,
  getCabinetPositionGroup,
} from "@/lib/constants/cabinetMechanics";
import { resolveEstatePortfolio } from "@/lib/cabinet/rules/estates";
import { resolveEnergyPosition } from "@/lib/constants/cabinetEnergy";
import { resolveInfraPosition } from "@/lib/cabinet/rules/infra";
import { resolveFinancePosition } from "@/lib/constants/cabinetMonetary";
import { getCabinetIdentity } from "@/lib/constants/cabinetIdentity";
import { TRADE_MINISTER_POSITION_BY_COUNTRY } from "@/lib/constants/internationalOrganizations";
import { CardSkeleton } from "@/components/ui/loading-skeletons";
import { Skeleton } from "@/components/ui/Skeleton";
import type { CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CURRENCY_MAP, CURRENCY_SYMBOLS } from "@/lib/constants/currencyCodes";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import { ResetCabinetActionPanel } from "./components/ResetCabinetActionPanel";

// Only the Overview tab is open on arrival. Every other tab, and the panels that
// only a trade or finance seat can see, pull their own heavy tree (the contracts
// board drags the whole country client registry in with it, the flagship router
// the metric catalog). Same card skeleton the party hub panels use, so the tab
// body keeps its height while the chunk lands.
const PanelFallback = () => (
  <CardSkeleton className="min-h-[240px] space-y-4">
    <Skeleton className="h-5 w-36" />
    <Skeleton className="h-4 w-full" />
    <Skeleton className="h-4 w-3/4" />
    <Skeleton className="h-4 w-1/2" />
  </CardSkeleton>
);

const FlagshipRouter = dynamic(
  () => import("./components/FlagshipRouter").then((m) => ({ default: m.FlagshipRouter })),
  { loading: PanelFallback }
);
const CabinetContractsPanel = dynamic(
  () =>
    import("@/components/governmentContracts/CabinetContractsPanel").then((m) => ({
      default: m.CabinetContractsPanel,
    })),
  { loading: PanelFallback }
);

const ForeignSecPanels = dynamic(
  () => import("./components/ForeignSecPanels").then((m) => ({ default: m.ForeignSecPanels })),
  { loading: PanelFallback }
);
const MergerReviewQueuePanel = dynamic(
  () =>
    import("./components/MergerReviewQueuePanel").then((m) => ({
      default: m.MergerReviewQueuePanel,
    })),
  { loading: PanelFallback }
);
const IndexListingQueuePanel = dynamic(
  () =>
    import("./components/IndexListingQueuePanel").then((m) => ({
      default: m.IndexListingQueuePanel,
    })),
  { loading: PanelFallback }
);
const IntelligenceTab = dynamic(() => import("./components/IntelligenceTab"), {
  loading: PanelFallback,
});
const DeclareWarPanel = dynamic(
  () =>
    import("./components/military/DeclareWarPanel").then((m) => ({ default: m.DeclareWarPanel })),
  { loading: PanelFallback }
);
const CommandsTab = dynamic(
  () => import("./components/military/CommandsTab").then((m) => ({ default: m.CommandsTab })),
  { loading: PanelFallback }
);
const DoctrineTab = dynamic(
  () => import("./components/military/DoctrineTab").then((m) => ({ default: m.DoctrineTab })),
  { loading: PanelFallback }
);
const StateEnterprisesPanel = dynamic(
  () =>
    import("./components/StateEnterprisesPanel").then((m) => ({
      default: m.StateEnterprisesPanel,
    })),
  { loading: PanelFallback }
);
const GeologicalSurveyPanel = dynamic(
  () =>
    import("./components/GeologicalSurveyPanel").then((m) => ({
      default: m.GeologicalSurveyPanel,
    })),
  { loading: PanelFallback }
);
const DepartmentFinancePanel = dynamic(
  () =>
    import("./components/DepartmentFinancePanel").then((m) => ({
      default: m.DepartmentFinancePanel,
    })),
  { loading: PanelFallback }
);
const TradeEmbargoPanel = dynamic(
  () => import("./components/TradeEmbargoPanel").then((m) => ({ default: m.TradeEmbargoPanel })),
  { loading: PanelFallback }
);
const ForeignOperationsPanel = dynamic(
  () =>
    import("./components/ForeignOperationsPanel").then((m) => ({
      default: m.ForeignOperationsPanel,
    })),
  { loading: PanelFallback }
);
const PeacePanel = dynamic(
  () => import("./components/PeacePanel").then((m) => ({ default: m.PeacePanel })),
  { loading: PanelFallback }
);

export default function CabinetOfficePage() {
  const translateActions = useTranslations("worldOrganizations.cabinetActions");
  const resolveCountryName = useCountryDisplayName();
  const params = useParams();
  const positionId = params.positionId as string;
  const countryCode = (params.code as string).toLowerCase();
  const countryId = countryCode.toUpperCase();
  const currencySymbol = CURRENCY_SYMBOLS[COUNTRY_CURRENCY_MAP[countryId as CountryId]] ?? "$";

  const { data, loading, error, refetch } = useCabinetOffice(countryCode, positionId);
  const mechanics = getCabinetMechanics(countryId, positionId);
  const positionConfig = getCabinetPositions(countryId).find((p) => p.id === positionId);
  const identity = getCabinetIdentity(countryId);

  // Declared above the early returns, like the hash effect below: hooks must run
  // in the same order every render. `enabled` only skips a pointless request;
  // the endpoint re-resolves the seat and is the only authority that matters.
  const { data: mergerQueue, refetch: refetchMergerQueue } = useMergerReviewQueue(
    isCompetitionSeat(countryId, positionId) && data?.canAct === true
  );

  const [activeTab, setActiveTab] = useState<CabinetTabId>("overview");
  const hashApplied = useRef<string | null>(null);
  const flagshipAvailable = Boolean(
    data?.forceSummary ||
    data?.estateSummary ||
    data?.energySummary ||
    data?.infraSummary ||
    data?.monetary
  );
  const allocationsAvailable = Boolean(data?.departmentFinances?.length);

  // Deep-link to a tab via the URL hash, e.g. .../office#commands — how the
  // Commanding General's page links back to their command's structure.
  //
  // A hash rather than a query param on purpose: it is never sent to the server, so
  // there is no hydration mismatch and no useSearchParams Suspense boundary to add.
  //
  // Declared HERE, above the loading/error early returns, because hooks must run in
  // the same order on every render. It resolves the seat's own tab set rather than
  // trusting the hash, or #treasury on a defence office would select a tab whose
  // body never renders and leave a blank panel.
  useEffect(() => {
    const officeKey = `${countryId}:${positionId}`;
    if (!data || !mechanics) return;
    const firstForOffice = hashApplied.current !== officeKey;
    hashApplied.current = officeKey;
    const wanted = window.location.hash.slice(1);
    const available = resolveCabinetTabs({
      countryId,
      positionId,
      mechanics,
      competitionQueueApplies: true,
      cabinetVersion: data.cabinetVersion,
      flagshipAvailable,
      allocationsAvailable,
    });
    setActiveTab((tab) => {
      if (firstForOffice)
        return available.some((entry) => entry.id === wanted)
          ? (wanted as CabinetTabId)
          : "overview";
      return available.some((entry) => entry.id === tab) ? tab : "overview";
    });
  }, [data, countryId, positionId, mechanics, flagshipAvailable, allocationsAvailable]);

  // A #competition hash can select the tab before the queue has answered. If the
  // answer is that the duty does not apply here, fall back rather than leave a
  // blank body implying a feature this seat does not have.
  useEffect(() => {
    if (mergerQueue && mergerQueue.applies === false) {
      setActiveTab((tab) => (tab === "competition" ? "overview" : tab));
    }
  }, [mergerQueue]);

  if (!mechanics || !positionConfig) {
    return <div className="p-8 text-center text-error">Unknown cabinet position</div>;
  }

  // Skeleton only on the first load. A refresh with data already in hand must
  // keep the office mounted or roster state (branch tab, open Manage panel)
  // resets to Ground after every assign.
  if (loading && !data) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-7xl space-y-4 px-4 py-8 sm:px-6">
          <Skeleton className="h-[220px] w-full rounded-2xl" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
          <div className="rounded-xl border border-error/30 bg-error/10 p-6 text-center">
            <h2 className="text-heading font-semibold text-error">{error ?? "Failed to load"}</h2>
          </div>
        </div>
      </div>
    );
  }

  // Fog of war. The server has already withheld every departmental field, so
  // there is nothing below the letterhead left to render: no stat strip, no
  // tabs, and therefore no tab body and none of the panels that fetch on mount.
  // `=== false` so a pre-gate payload mid-deploy keeps today's behaviour.
  if (data.canView === false) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6">
          <CabinetOfficeLayout
            positionName={data.position?.name ?? positionConfig.name}
            department={data.position?.department ?? mechanics.department}
            sealImage={mechanics.sealImage}
            countryId={countryId as CountryId}
            member={data.member}
            bannerImageUrl={data.member?.bannerImageUrl}
            identityGlyph={identity.glyph}
            identitySerif={identity.serif}
            group={getCabinetPositionGroup(countryId, positionId)}
            registry={resolveCountryName(countryId as CountryId)}
            tabs={[]}
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            showActions={false}
            statStrip={null}
          />
          <RestrictedOfficeNotice
            seatName={data.position?.name ?? positionConfig.name}
            allowedTitles={data.restriction?.allowedTitles ?? []}
            // Deliberately no COUNTRY_CONFIGS fallback: the bare `name` drops the
            // definite article ("of United States"), and the notice reads fine
            // without a country at all. The server sends the realm phrase.
            countryName={data.restriction?.countryName ?? ""}
          />
        </div>
      </div>
    );
  }

  const canAct = data.canAct;

  const tabs = resolveCabinetTabs({
    countryId,
    positionId,
    mechanics,
    competitionQueueApplies: mergerQueue?.applies === true,
    cabinetVersion: data.cabinetVersion,
    flagshipAvailable,
    allocationsAvailable,
  });
  const isFinance = isFinanceMinister(countryId, positionId);
  const isForeign = isForeignMinister(positionId);
  const isTrade = TRADE_MINISTER_POSITION_BY_COUNTRY[countryId as CountryId] === positionId;
  const flagshipLabel = tabs.find((t) => t.id === "flagship")?.label ?? "Programs";
  const isDefense = isDefenseMinister(positionId);
  const isIntelligence = isIntelligenceMinister(positionId);
  // The foreign PORTFOLIO, which every country with a foreign ministry has — not
  // `isForeign`, which gates the Foreign Relations tab and is capped at US/UK/JP.
  const holdsForeignPortfolio =
    FOREIGN_AFFAIRS_POSITION_BY_COUNTRY[countryId as CountryId] === positionId;
  const hasForce = isDefense && Boolean(data.forceSummary);
  const regions = data.regionData.map((r) => ({ id: r.regionId, name: r.regionName }));
  const estatePortfolio = resolveEstatePortfolio(countryId, positionId);
  const hasEstates = Boolean(estatePortfolio) && Boolean(data.estateSummary);
  const energyPosition = resolveEnergyPosition(countryId, positionId);
  const hasEnergy = Boolean(energyPosition) && Boolean(data.energySummary);
  const infraPosition = resolveInfraPosition(countryId, positionId);
  const hasInfra = Boolean(infraPosition) && Boolean(data.infraSummary);
  const hasMonetary = resolveFinancePosition(countryId) === positionId && Boolean(data.monetary);

  return (
    // Published once, at the top of the office, so every lever inside it reads the
    // same restrictions off the same payload the server gated on.
    <ActingLockProvider member={data.member}>
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6">
          {data.member?.acting && (
            <ActingOfficeNotice
              turnsRemaining={
                data.member.actingExpiresOnTurn != null
                  ? Math.max(0, data.member.actingExpiresOnTurn - data.currentTurn)
                  : null
              }
            />
          )}
          <CabinetOfficeLayout
            positionName={data.position?.name ?? positionConfig.name}
            department={data.position?.department ?? mechanics.department}
            sealImage={mechanics.sealImage}
            countryId={countryId as CountryId}
            member={data.member}
            bannerImageUrl={data.member?.bannerImageUrl}
            identityGlyph={identity.glyph}
            identitySerif={identity.serif}
            group={getCabinetPositionGroup(countryId, positionId)}
            registry={resolveCountryName(countryId as CountryId)}
            tabs={tabs}
            actionPool={
              data.cabinetVersion === "v2" && data.resetCabinetActions
                ? { remaining: data.resetCabinetActions.charges, capacity: 4 }
                : undefined
            }
            showActions={data.cabinetVersion !== "v2" || Boolean(data.resetCabinetActions)}
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            statStrip={
              hasForce && data.forceSummary ? (
                <CabinetForceStrip
                  forceSummary={data.forceSummary}
                  currencySymbol={currencySymbol}
                  manpowerPool={data.manpower?.pool}
                />
              ) : hasEnergy && data.energySummary ? (
                <CabinetEnergyStrip
                  energySummary={data.energySummary}
                  currencySymbol={currencySymbol}
                />
              ) : hasInfra && data.infraSummary ? (
                <CabinetInfraStrip
                  infraSummary={data.infraSummary}
                  currencySymbol={currencySymbol}
                />
              ) : hasEstates && data.estateSummary ? (
                <div className="divide-y divide-card-border">
                  <CabinetStatStrip
                    metrics={mechanics.nationalMetrics}
                    values={data.nationalMetrics}
                    currencySymbol={currencySymbol}
                  />
                  <CabinetEstateStrip
                    estateSummary={data.estateSummary}
                    currencySymbol={currencySymbol}
                  />
                </div>
              ) : hasMonetary && data.monetary ? (
                <div className="divide-y divide-card-border">
                  <CabinetStatStrip
                    metrics={mechanics.nationalMetrics}
                    values={data.nationalMetrics}
                    currencySymbol={currencySymbol}
                  />
                  <CabinetMonetaryStrip m={data.monetary} />
                </div>
              ) : (
                <CabinetStatStrip
                  metrics={mechanics.nationalMetrics}
                  values={data.nationalMetrics}
                  currencySymbol={currencySymbol}
                />
              )
            }
            bannerOverlay={
              canAct && data.member ? (
                <CabinetBannerUploader
                  countryCode={countryCode}
                  positionId={positionId}
                  onUploaded={refetch}
                />
              ) : null
            }
          />

          <div className="flex flex-col gap-6 lg:flex-row">
            <CabinetPositionRail
              countryCode={countryCode}
              countryId={countryId}
              activePositionId={positionId}
              liveYear={data.liveYear}
            />

            <div className="min-w-0 flex-1 space-y-6">
              {activeTab === "contracts" && (
                <CabinetContractsPanel countryId={countryId} positionId={positionId} />
              )}
              {activeTab === "overview" && (
                <>
                  {(Boolean(mechanics.tierSetting) ||
                    Boolean(mechanics.tierSettings?.length) ||
                    (Boolean(mechanics.allocation) && !isFinance) ||
                    Boolean(mechanics.regionalTarget) ||
                    Boolean(mechanics.advocacy)) && (
                    <section className="space-y-4">
                      <div className="flex items-center gap-3 border-b border-card-border/70 pb-2">
                        <h2 className="dossier-label text-muted">
                          Standing policy &amp; priorities
                        </h2>
                        <span className="h-px flex-1 bg-card-border/50" aria-hidden />
                      </div>
                      <DirectivesPanel
                        countryCode={countryCode}
                        positionId={positionId}
                        mechanics={mechanics}
                        regions={regions}
                        settingsRevision={JSON.stringify(data.currentSettings)}
                      />
                      {mechanics.tierSetting && (
                        <TierSettingPanel
                          config={mechanics.tierSetting}
                          currentValue={
                            data.currentSettings?.tierSetting ?? mechanics.tierSetting.defaultTier
                          }
                          canAct={canAct}
                          countryCode={countryCode}
                          positionId={positionId}
                          onUpdate={refetch}
                        />
                      )}

                      {/* Extra portfolio levers (e.g. HEW education + welfare). */}
                      {mechanics.tierSettings?.map((tierCfg) =>
                        tierCfg.key ? (
                          <TierSettingPanel
                            key={tierCfg.key}
                            config={tierCfg}
                            tierKey={tierCfg.key}
                            currentValue={
                              data.currentSettings?.tierSettings?.[tierCfg.key] ??
                              tierCfg.defaultTier
                            }
                            canAct={canAct}
                            countryCode={countryCode}
                            positionId={positionId}
                            onUpdate={refetch}
                          />
                        ) : null
                      )}

                      {/* Non-finance seats with a discretionary pool surface allocation on Overview
                        (finance ministers get it on the Treasury tab). */}
                      {mechanics.allocation && !isFinance && (
                        <ChancellorFundingPanel
                          regionData={data.regionData}
                          regionalBudgets={data.regionalBudgets}
                          currentAllocations={data.currentSettings?.allocationPercents ?? null}
                          canAct={canAct}
                          countryCode={countryCode}
                          positionId={positionId}
                          onUpdate={refetch}
                        />
                      )}

                      {mechanics.regionalTarget && (
                        <RegionalTargetPanel
                          config={mechanics.regionalTarget}
                          regionData={data.regionData}
                          currentRegionId={data.currentSettings?.targetRegionId ?? null}
                          canAct={canAct}
                          countryCode={countryCode}
                          positionId={positionId}
                          onUpdate={refetch}
                        />
                      )}

                      {mechanics.advocacy && (
                        <AdvocacyTogglePanel
                          config={mechanics.advocacy}
                          active={data.currentSettings?.advocacyActive ?? false}
                          canAct={canAct}
                          countryCode={countryCode}
                          positionId={positionId}
                          onUpdate={refetch}
                        />
                      )}
                    </section>
                  )}

                  {!(
                    Boolean(mechanics.tierSetting) ||
                    Boolean(mechanics.tierSettings?.length) ||
                    (Boolean(mechanics.allocation) && !isFinance) ||
                    Boolean(mechanics.regionalTarget) ||
                    Boolean(mechanics.advocacy)
                  ) && (
                    <DirectivesPanel
                      countryCode={countryCode}
                      positionId={positionId}
                      mechanics={mechanics}
                      regions={regions}
                      settingsRevision={JSON.stringify(data.currentSettings)}
                    />
                  )}

                  <section className="space-y-4">
                    <div className="flex items-center gap-3 border-b border-card-border/70 pb-2">
                      <h2 className="dossier-label text-muted">Active orders &amp; powers</h2>
                      <span className="h-px flex-1 bg-card-border/50" aria-hidden />
                    </div>
                    {data.cabinetVersion === "v2" &&
                      (data.resetCabinetActions ? (
                        <ResetCabinetActionPanel
                          model={data.resetCabinetActions}
                          canAct={canAct}
                          countryCode={countryCode}
                          positionId={positionId}
                          currencySymbol={currencySymbol}
                          onUpdate={refetch}
                        />
                      ) : (
                        <p
                          role="status"
                          className="rounded-xl border border-card-border bg-card p-5 text-muted"
                        >
                          {translateActions("unavailable")}
                        </p>
                      ))}
                    {isTrade && (
                      <>
                        <TradeEmbargoPanel
                          countryId={countryId as CountryId}
                          canAct={canAct}
                          actionsRemaining={
                            data.cabinetVersion === "v2" && data.resetCabinetActions
                              ? data.resetCabinetActions.charges
                              : (data.member?.ministerialActions ?? 0)
                          }
                        />
                        <ForeignOperationsPanel
                          countryId={countryId as CountryId}
                          canAct={canAct}
                          onUpdate={refetch}
                        />
                      </>
                    )}

                    {mechanics.emergency && (
                      <EmergencyMechanicPanel
                        config={mechanics.emergency}
                        regionData={data.regionData}
                        actionsRemaining={
                          data.cabinetVersion === "v2" && data.resetCabinetActions
                            ? data.resetCabinetActions.charges
                            : (data.member?.ministerialActions ?? 0)
                        }
                        canAct={canAct}
                        countryCode={countryCode}
                        positionId={positionId}
                        cabinetVersion={data.cabinetVersion}
                        onUpdate={refetch}
                      />
                    )}

                    {data.cabinetVersion !== "v2" && (
                      <MinisterialOrderPanel
                        orders={data.orders}
                        activeOrders={data.activeOrders}
                        actionsRemaining={data.member?.ministerialActions ?? 0}
                        canAct={canAct}
                        countryCode={countryCode}
                        positionId={positionId}
                        singleRegionFocus={mechanics.singleRegionFocus ?? null}
                        regionData={data.regionData}
                        topUp={data.ministerialTopUp ?? null}
                        onUpdate={refetch}
                      />
                    )}
                  </section>

                  {!mechanics.singleRegionFocus && mechanics.regionalMetrics.length > 0 && (
                    <section className="space-y-3">
                      <div className="flex items-center gap-3 border-b border-card-border/70 pb-2">
                        <h2 className="dossier-label text-muted">Regional breakdown</h2>
                        <span className="h-px flex-1 bg-card-border/50" aria-hidden />
                      </div>
                      <RegionalBreakdownTable
                        metrics={mechanics.regionalMetrics}
                        regionData={data.regionData}
                        currencySymbol={currencySymbol}
                      />
                    </section>
                  )}
                </>
              )}

              {activeTab === "allocations" && data.departmentFinances && (
                <div className="space-y-4">
                  <p className="rounded-lg border border-card-border bg-card p-4 text-body text-muted">
                    {translateActions("allocationsNotice")}
                  </p>
                  {data.departmentFinances.map((department) => (
                    <DepartmentFinancePanel
                      key={department.departmentId}
                      department={department}
                      currencySymbol={currencySymbol}
                      canAct={canAct}
                      countryCode={countryCode}
                      positionId={positionId}
                      currentTurn={data.currentTurn}
                      onUpdate={refetch}
                    />
                  ))}
                </div>
              )}

              {activeTab === "actions" &&
                data.cabinetVersion === "v2" &&
                (data.resetCabinetActions ? (
                  <ResetCabinetActionPanel
                    model={data.resetCabinetActions}
                    canAct={canAct}
                    countryCode={countryCode}
                    positionId={positionId}
                    currencySymbol={currencySymbol}
                    onUpdate={refetch}
                  />
                ) : (
                  <p
                    role="status"
                    className="rounded-xl border border-card-border bg-card p-5 text-muted"
                  >
                    {translateActions("unavailable")}
                  </p>
                ))}

              {activeTab === "treasury" && isFinance && (
                <>
                  {mechanics.allocation && (
                    <ChancellorFundingPanel
                      regionData={data.regionData}
                      regionalBudgets={data.regionalBudgets}
                      currentAllocations={data.currentSettings?.allocationPercents ?? null}
                      canAct={canAct}
                      countryCode={countryCode}
                      positionId={positionId}
                      onUpdate={refetch}
                    />
                  )}
                  <StateEnterprisesPanel countryCode={countryCode} canAct={canAct} />
                  {data.prospectingEnabled && (
                    <GeologicalSurveyPanel
                      countryId={countryId}
                      canAct={canAct}
                      stateOptions={regions}
                    />
                  )}
                </>
              )}

              {activeTab === "overview" && holdsForeignPortfolio && (
                <div className="mb-4">
                  <PeacePanel
                    countryCode={countryCode}
                    countryId={countryId as CountryId}
                    canAct={canAct}
                  />
                </div>
              )}

              {activeTab === "foreign" && isForeign && (
                <ForeignSecPanels
                  currentSettings={data.currentSettings}
                  targetCountries={data.targetCountries}
                  canAct={canAct}
                  countryCode={countryCode}
                  positionId={positionId}
                  onUpdate={refetch}
                />
              )}

              {activeTab === "flagship" && (
                <FlagshipRouter
                  countryCode={countryCode}
                  countryId={countryId}
                  positionId={positionId}
                  canAct={canAct}
                  currencySymbol={currencySymbol}
                  regions={regions}
                  targetCountries={data.targetCountries}
                  onUpdate={refetch}
                  liveYear={data.liveYear}
                  hasForce={hasForce}
                  force={
                    hasForce && data.forceSummary && data.units
                      ? {
                          units: data.units,
                          forceSummary: data.forceSummary,
                          manpower: data.manpower,
                          commanders: data.commanders ?? [],
                          arsenal: data.arsenal,
                          contracts: data.contracts,
                          board: data.board,
                          boardActivity: data.boardActivity,
                          contractors: data.contractors,
                          suppliers: data.suppliers,
                          lotPricePerLot: data.lotPricePerLot,
                        }
                      : null
                  }
                  estates={
                    hasEstates && estatePortfolio && data.estateSummary && data.estates
                      ? {
                          portfolioKey: estatePortfolio,
                          estates: data.estates,
                          estateSummary: data.estateSummary,
                          ministerialActions:
                            data.cabinetVersion === "v2" && data.resetCabinetActions
                              ? data.resetCabinetActions.charges
                              : data.member?.ministerialActions,
                          cabinetVersion: data.cabinetVersion,
                        }
                      : null
                  }
                  energy={
                    hasEnergy && data.energySummary && data.plants
                      ? { plants: data.plants, energySummary: data.energySummary }
                      : null
                  }
                  infra={
                    hasInfra && data.infraSummary && data.projects
                      ? { projects: data.projects, infraSummary: data.infraSummary }
                      : null
                  }
                  monetary={
                    hasMonetary && data.monetary
                      ? {
                          monetary: data.monetary,
                          debtPrincipal: data.debtPrincipal ?? 0,
                          sovereignBondsOutstanding: data.sovereignBondsOutstanding ?? 0,
                          sovereignBondProfile: data.sovereignBondProfile ?? null,
                          sovereignBondMaturities: data.sovereignBondMaturities,
                          currentTurn: data.currentTurn ?? 1,
                        }
                      : null
                  }
                  placeholderLabel={flagshipLabel}
                />
              )}

              {activeTab === "competition" && (
                <>
                  <MergerReviewQueuePanel
                    data={mergerQueue}
                    canAct={canAct}
                    onDecided={refetchMergerQueue}
                  />
                  <IndexListingQueuePanel canAct={canAct} />
                </>
              )}

              {activeTab === "intelligence" && isIntelligence && (
                <IntelligenceTab
                  countryId={countryId as CountryId}
                  positionId={positionId}
                  currencySymbol={currencySymbol}
                  canAct={canAct}
                />
              )}

              {activeTab === "commands" && isDefense && (
                <div className="mb-4">
                  <DeclareWarPanel
                    countryCode={countryCode}
                    countryId={countryId as CountryId}
                    canAct={canAct}
                  />
                </div>
              )}

              {activeTab === "commands" && isDefense && (
                <CommandsTab
                  canAct={canAct}
                  commands={data.commands ?? []}
                  units={(data.units ?? []) as unknown as MilitaryUnit[]}
                  commanders={data.commanders ?? []}
                  conflictAssignments={data.conflictAssignments ?? []}
                  conflicts={data.conflicts ?? []}
                  corps={data.corps ?? []}
                  commissionCandidates={data.commissionCandidates ?? []}
                  regionThreats={data.regionThreats ?? {}}
                  countryCode={countryCode}
                  positionId={positionId}
                />
              )}

              {activeTab === "doctrine" && isDefense && (
                <DoctrineTab
                  currentEra={data.doctrineEra}
                  doctrine={data.doctrine ?? { adopted: {}, points: 0 }}
                  countryCode={countryCode}
                  positionId={positionId}
                  onAdopt={refetch}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </ActingLockProvider>
  );
}

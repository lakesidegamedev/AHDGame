"use client";

import { ShareGamePage } from "@/components/ShareGamePage";
import { SbaOfferCard } from "@/components/banking/SbaOfferCard";
import { resolveCreditStanding } from "@/lib/corporations/creditStanding";
import type { ReactNode } from "react";
import type { CorporationDetailPageViewContext } from "./page";

import Link from "next/link";
import dynamic from "next/dynamic";

import BackButton from "@/components/BackButton";

import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporationsClient";
import { CorporationMasthead } from "@/components/corporation/CorporationMasthead";
import { CorporateOfficersPanel } from "@/components/corporation/CorporateOfficersPanel";
import { EditorialStancePanel } from "@/components/corporation/EditorialStancePanel";
import AdminViewLabel from "@/components/corporation/AdminViewLabel";

import { CorpNoticesPanel } from "@/components/corporation/CorpNoticesPanel";
import { CorpLedgerProvider } from "@/components/corporation/ledger/LedgerContext";

import { getLegalStructureForCorp } from "@/lib/corporations/legalStructure";

import { SuperTabNav } from "@/components/nav/SuperTabNav";
import { isCeoTabId } from "@/components/corporation/CorporationPageTypes";
import {
  CORP_LEGACY_TAB_MAP,
  corpTabIdFor,
  isCeoOfficeBlocked,
} from "@/components/corporation/CorporationTabGroups";

import { corpIncomeBasis } from "@/components/corporation/financials/financialsModel";
import {
  SectorsTab,
  SharesTab,
  CreditRatingTab,
  BondsTab,
  ChartsTab,
  SnapshotTab,
  CeoOfficeTab,
  OverviewTab,
  TechTab,
  CommoditiesTab,
  SupplyChainTab,
  DealsTab,
  CorporationContractsTab,
  DefenceContractsTab,
  SupplyAgreementsSection,
  DefaultedBondCrisisModal,
  TabFallback,
} from "@/components/corporation/CorporationPageTabs";

const PanelFallback = () => (
  <div className="h-28 animate-pulse rounded-lg bg-card" aria-hidden="true" />
);

const ParentDirectionNote = dynamic(
  () => import("@/components/corporation/ParentDirectionNote").then((m) => m.ParentDirectionNote),
  { ssr: false, loading: PanelFallback }
);

const HostileTakeoverCard = dynamic(
  () => import("@/components/corporation/HostileTakeoverCard").then((m) => m.HostileTakeoverCard),
  { ssr: false, loading: PanelFallback }
);

const PrivatizationVotePanel = dynamic(
  () =>
    import("@/components/corporation/PrivatizationVotePanel").then((m) => m.PrivatizationVotePanel),
  { ssr: false, loading: PanelFallback }
);

const ManagePrivateShareholdersPanel = dynamic(
  () =>
    import("@/components/corporation/ManagePrivateShareholdersPanel").then(
      (m) => m.ManagePrivateShareholdersPanel
    ),
  { ssr: false, loading: PanelFallback }
);

const CorporateBankLoansPanel = dynamic(
  () =>
    import("@/components/corporation/bonds/CorporateBankLoansPanel").then(
      (m) => m.CorporateBankLoansPanel
    ),
  { ssr: false, loading: PanelFallback }
);

const InternalSupplyPanel = dynamic(() => import("@/components/corporation/InternalSupplyPanel"), {
  ssr: false,
  loading: PanelFallback,
});

const TradeBlocksSection = dynamic(
  () => import("@/components/corporation/TradeBlocksSection").then((m) => m.TradeBlocksSection),
  { ssr: false, loading: PanelFallback }
);

const SubsidiarySectorTransferOffer = dynamic(
  () => import("@/components/corporation/SubsidiarySectorTransferOffer"),
  { ssr: false }
);

const SubsidiaryManagementCard = dynamic(
  () =>
    import("@/components/corporation/SubsidiaryManagementCard").then(
      (module) => module.SubsidiaryManagementCard
    ),
  { loading: TabFallback }
);
const IndexCommitteePanel = dynamic(() => import("@/components/corporation/IndexCommitteePanel"), {
  loading: TabFallback,
});

const BoardTab = dynamic(() => import("@/components/corporation/BoardTab"), {
  loading: TabFallback,
});

export function renderCorporationDetailPageView(
  context: CorporationDetailPageViewContext
): ReactNode {
  const {
    AdvertisingAgreementsPanel,
    BankConsoleTab,
    FinancialsTab,
    LegacyProductProjects,
    PrivateSalePanel,
    ProductStudio,
    SponsoredFundPanel,
    abandoningSectorId,
    activeTab,
    balanceSheet,
    bondDefaultModalOpen,
    bondInfo,
    bondInfoFailed,
    canTrade,
    cancelTransitionSectorId,
    ceo,
    ceoIsInactive,
    corpIsPrivate,
    corporation,
    defenceContracts,
    enableModView,
    error,
    exchange,
    exchangeLabel,
    fetchBondInfo,
    fetchCorporation,
    fetchViewerContext,
    financialFogOfWar,
    financials,
    growthUpdatingSectorId,
    handleAbandonSector,
    handleAcceptCeo,
    handleCancelTransition,
    handleDeclineCeo,
    handleGrowthChange,
    handleSectorMothball,
    handleSectorStrategyChange,
    id,
    isAdmin,
    isCeo,
    isDefenceCorp,
    isExtractionCorp,
    isModerator,
    isPendingCeo,
    modViewEnabled,
    modViewLoading,
    mothballingSectorIds,
    myAutoConvertEnabled,
    myCashOnHand,
    myCharacterId,
    myCorporation,
    myCurrencyBalances,
    myHomeCurrency,
    nationalizationStatus,
    navTabs,
    navbarRootRef,
    openTrade,
    openVotes,
    pathname,
    periodView,
    router,
    searchParams,
    sectors,
    sectorsMessage,
    setBondDefaultModalOpen,
    setMyAutoConvertEnabled,
    setPeriodView,
    setTab,
    showSupplyAgreements,
    showToast,
    strategyUpdatingSectorId,
    visibleTabs,
  } = context;

  return (
    <div className="min-h-screen bg-background pb-16" data-replay-block>
      <CorpLedgerProvider>
        {/* overflow-x-clip, not hidden: hidden makes a scroll container and stops the
          sticky tab bar from sticking. */}
        <main
          ref={navbarRootRef}
          className="mx-auto max-w-7xl space-y-6 overflow-x-clip px-4 py-6 sm:px-6"
        >
          {/* Breadcrumb */}
          <nav
            className="flex flex-wrap items-center gap-1.5 text-body-sm text-muted"
            aria-label="Breadcrumb"
          >
            {corporation.isPrivate ? (
              <span>Private corporation</span>
            ) : (
              <>
                <Link
                  href={`/stockmarket/${exchange}?tab=stocks`}
                  className="hover:text-foreground transition-colors"
                >
                  {exchangeLabel}
                </Link>
                <span aria-hidden>/</span>
                <Link
                  href={`/stockmarket/${exchange}?tab=stocks`}
                  className="hover:text-foreground transition-colors"
                >
                  Corporations
                </Link>
              </>
            )}
            <span aria-hidden>/</span>
            <span className="text-foreground font-medium truncate">{corporation.name}</span>
            {!corporation.isPrivate && (
              <div className="ml-auto">
                <ShareGamePage
                  href={`/corporation/${corporation.sequentialId ?? corporation._id}`}
                />
              </div>
            )}
          </nav>

          <CorporationMasthead
            corporation={corporation}
            ceo={ceo}
            isCeo={isCeo}
            corpId={id}
            exchangeLabel={exchangeLabel}
            bookValuePerShare={
              balanceSheet && corporation.totalShares > 0
                ? balanceSheet.equity.bookValue / corporation.totalShares
                : null
            }
            creditRating={
              resolveCreditStanding(corporation, bondInfo?.creditRating).rating ?? undefined
            }
            // Retained income after dividends, from the shared basis. Realized figures are already net of payout, so netting `dividendDistribution` again shows a loss on a profitable corp.
            retainedDaily={financials != null ? corpIncomeBasis(financials).retained : null}
            revenueGrowth={
              financials != null
                ? {
                    pct: financials.currentGrowthRate,
                    realized: financials.growthRateIsRealized === true,
                  }
                : null
            }
            netIncomeDaily={financials != null ? corpIncomeBasis(financials).netIncome : null}
            effectiveDividendRate={
              financials?.dividendPolicyRate ?? financials?.effectiveDividendRate ?? null
            }
            periodView={periodView}
            financialFogOfWar={financialFogOfWar}
            ceoIsInactive={ceoIsInactive}
            onRefresh={fetchCorporation}
            onTrade={canTrade ? openTrade : undefined}
            showBanner
            hideNotices
          />

          <CorpNoticesPanel
            corpId={id}
            corporation={corporation}
            ceo={ceo}
            financials={financials}
            bondInfo={bondInfo}
            nationalizationStatus={nationalizationStatus}
            financialFogOfWar={financialFogOfWar}
            activeTab={activeTab}
            isCeo={isCeo}
            isPendingCeo={isPendingCeo}
            ceoIsInactive={ceoIsInactive}
            isDefenceCorp={isDefenceCorp}
            isModerator={isModerator}
            isAdmin={isAdmin}
            modViewEnabled={modViewEnabled}
            modViewLoading={modViewLoading}
            bondDefaultModalOpen={bondDefaultModalOpen}
            ceoOfficeBlocked={!!myCharacterId && isCeoOfficeBlocked(searchParams.get("tab"), isCeo)}
            myCharacterId={myCharacterId}
            myCorporationId={myCorporation?.id ?? null}
            onTabChange={setTab}
            onOpenBondDefault={() => setBondDefaultModalOpen(true)}
            onAcceptCeo={handleAcceptCeo}
            onDeclineCeo={handleDeclineCeo}
            onEnableModView={enableModView}
          />

          {corporation.canDirectAsParent && corporation.parentCorporation && (
            <ParentDirectionNote
              corporation={corporation}
              corpId={id}
              parent={corporation.parentCorporation}
              onRefresh={fetchCorporation}
            />
          )}

          {corporation.isPrivate &&
            corporation.countryId &&
            (() => {
              // Surface the private-share invitation flow for close-corp legal
              // structures (e.g. S-Corp, capped at 100). Hidden for CEO-only
              // private structures and for public corps.
              const legalStructure = getLegalStructureForCorp({
                countryId:
                  corporation.countryId as import("@/lib/constants/countriesCore").CountryId,
                legalStructure: corporation.legalStructure as
                  import("@/lib/constants/legalStructures").LegalStructureId | undefined,
                isPrivate: corporation.isPrivate === true,
              });
              const cap = legalStructure.maxShareholders ?? 1;
              if (cap <= 1) return null;
              const currentCount = (corporation.shareholders ?? []).filter(
                (sh) => (sh.shares ?? 0) > 0
              ).length;
              return (
                <ManagePrivateShareholdersPanel
                  corporationId={corporation._id}
                  corporationName={corporation.name}
                  isCeo={isCeo}
                  maxShareholders={cap}
                  currentShareholderCount={currentCount}
                  viewerCharacterId={myCharacterId}
                  onChange={() => fetchCorporation()}
                />
              );
            })()}

          {/* Private-sale listings, buyer view. The shares tab is hidden from
            non-CEO viewers of a private corp (tab guards above), so without
            this panel a prospective buyer could never see open listings or
            submit an offer and the seller would never get one. CEO-only
            controls stay on the shares tab; the panel's seller actions are
            scoped to the viewer's own listings server-side (isMySelling). */}
          {corporation.isPrivate && !isCeo && myCharacterId && (
            <section className="space-y-1">
              <div className="flex flex-wrap items-baseline gap-x-2 border-b border-card-border pb-1.5">
                <h2 className="text-body font-semibold text-foreground">Private sale</h2>
                <p className="text-body-sm text-muted">
                  Open listings from current owners. An offer escrows the funds until the seller
                  accepts.
                </p>
              </div>
              <PrivateSalePanel
                corporation={corporation}
                myCharacterId={myCharacterId}
                myCorporation={myCorporation}
                corpId={id}
                myShares={
                  corporation.shareholders.find((sh) => sh.characterId === myCharacterId)?.shares ??
                  0
                }
                onToast={showToast}
                forceOpen
              />
            </section>
          )}

          {corporation.openPrivatizationVoteId && (
            <PrivatizationVotePanel
              corporationId={corporation._id}
              voteId={corporation.openPrivatizationVoteId}
              isCeo={isCeo}
              viewerCharacterId={myCharacterId}
              viewerHoldsShares={
                !!myCharacterId &&
                corporation.shareholders.some(
                  (s) => s.characterId === myCharacterId && s.shares > 0
                )
              }
              currentTurn={corporation.currentTurn ?? 0}
              onResolved={() => fetchCorporation()}
            />
          )}

          {corporation.hostileTakeoverEligibility && (
            <HostileTakeoverCard
              corporation={corporation}
              parentCorporationId={corporation.hostileTakeoverEligibility.parentCorporationId}
              ownershipPct={corporation.hostileTakeoverEligibility.ownershipPct}
              outstandingBonds={corporation.hostileTakeoverEligibility.outstandingBonds}
              outstandingBondDebt={corporation.hostileTakeoverEligibility.outstandingBondDebt}
              parentLiquidCapital={corporation.hostileTakeoverEligibility.parentLiquidCapital}
              parentLiquidCurrencyCode={
                corporation.hostileTakeoverEligibility.parentLiquidCurrencyCode
              }
              mergeBlockedByPendingGroupTransition={
                corporation.hostileTakeoverEligibility.mergeBlockedByPendingGroupTransition === true
              }
              onMerged={() => {
                const pid = corporation.hostileTakeoverEligibility?.parentCorporationId;
                if (pid) {
                  router.push(`/corporation/${pid}`);
                } else {
                  fetchCorporation();
                }
              }}
              onBondPayoff={() => {
                fetchCorporation();
              }}
            />
          )}

          {error && (
            <p role="alert" className="text-body text-error">
              {error}
            </p>
          )}

          {/* Grouped two-level tabs use the same navigation as the state and region pages.
            Twelve-plus top-level tabs used to overflow into a sideways-scrolling
            row; they are now five groups, each with its own sub-tab row. */}
          <SuperTabNav
            tabs={navTabs}
            legacyMap={CORP_LEGACY_TAB_MAP}
            defaultSuperId="overview"
            variant="folder"
            sticky
            renderContent={(superId, subId) => {
              if (superId === "bank") {
                return (
                  <BankConsoleTab
                    corporationId={id}
                    isCeo={isCeo || !!corporation.canDirectAsParent}
                    liquidCurrencyCode={corporation.liquidCurrencyCode}
                    countryId={corporation.countryId}
                  />
                );
              }
              const tab = corpTabIdFor(visibleTabs, superId, subId) ?? "overview";
              return (
                <div className="space-y-8">
                  {tab === "overview" && (
                    <>
                      {isCeo && bondInfo?.isCeo && bondInfo.sbaLine && (
                        <SbaOfferCard
                          companyId={corporation._id}
                          pathId={id}
                          name={corporation.name}
                          quote={bondInfo.sbaLine}
                        />
                      )}
                      <OverviewTab
                        corporation={corporation}
                        financials={financials}
                        balanceSheet={balanceSheet}
                        bondInfo={bondInfo}
                        bondInfoFailed={bondInfoFailed}
                        onRetryBondInfo={() => void fetchBondInfo({ force: true })}
                        sectors={sectors}
                        corpId={id}
                        periodView={periodView}
                        onPeriodViewChange={setPeriodView}
                        onTabChange={setTab}
                        financialFogOfWar={financialFogOfWar}
                        isCeo={isCeo}
                        myCharacterId={myCharacterId}
                        openVotes={openVotes}
                        onTrade={canTrade ? openTrade : undefined}
                      />
                      {corporation.mediaEditorialEnabled === true &&
                        sectors.some((sector) => sector.sectorType === "media") && (
                          <EditorialStancePanel
                            corporationId={id}
                            stance={corporation.editorialStance}
                            isCeo={corporation.canEditEditorialStance === true}
                            onSaved={() => void fetchCorporation()}
                          />
                        )}
                    </>
                  )}

                  {tab === "financials" && financials && (
                    <AdminViewLabel show={corporation.adminView} />
                  )}
                  {tab === "financials" && financials && (
                    <FinancialsTab
                      corporation={corporation}
                      financials={financials}
                      balanceSheet={balanceSheet}
                      bondInfo={bondInfo}
                      corpId={id}
                      periodView={periodView}
                      onPeriodViewChange={setPeriodView}
                      sectors={sectors}
                      financialFogOfWar={financialFogOfWar}
                    />
                  )}

                  {tab === "sectors" && (
                    <div className="space-y-6">
                      <SectorsTab
                        leadPanels={
                          <>
                            {isCeo && (
                              <LegacyProductProjects
                                corporationId={id}
                                currencyCode={corporation.liquidCurrencyCode}
                              />
                            )}
                            <ProductStudio corporationId={id} onUpdate={fetchCorporation} />
                            {isCeo && corporation.mediaOperatingModelsEnabled === true && (
                              <AdvertisingAgreementsPanel
                                corpId={id}
                                ownsMediaSector={sectors.some(
                                  (sector) => sector.sectorType === "media"
                                )}
                              />
                            )}
                          </>
                        }
                        sectors={sectors}
                        isCeo={isCeo}
                        corpId={id}
                        corporationType={corporation.type}
                        corporationSecondaryType={corporation.secondaryType}
                        liquidCapital={corporation.liquidCapital}
                        liquidCurrencyCode={corporation.liquidCurrencyCode}
                        countryId={corporation.countryId}
                        logisticsStrength={corporation.logisticsStrength}
                        onAbandonSector={handleAbandonSector}
                        abandoningSectorId={abandoningSectorId}
                        onMothballSector={handleSectorMothball}
                        mothballingSectorIds={mothballingSectorIds}
                        sectorsMessage={sectorsMessage}
                        onStrategyChange={handleSectorStrategyChange}
                        canChangeStrategy={isCeo || !!corporation.canDirectAsParent}
                        strategyUpdatingSectorId={strategyUpdatingSectorId}
                        onCancelTransition={handleCancelTransition}
                        cancelTransitionSectorId={cancelTransitionSectorId}
                        onGrowthChange={handleGrowthChange}
                        growthUpdatingSectorId={growthUpdatingSectorId}
                        currentTurn={corporation?.currentTurn ?? 0}
                        periodView={periodView}
                        onPeriodViewChange={setPeriodView}
                        plantsMode={corporation.plantsMode === true}
                        mediaOperatingModelsEnabled={
                          corporation.mediaOperatingModelsEnabled === true
                        }
                        canSplitRivalPlants={
                          !!myCharacterId && !isCeo && corporation.isStateOwned !== true
                        }
                        expandOnMount={searchParams.get("expand") === "1"}
                        expandSectorType={OPERATING_SECTOR_TYPES.find(
                          (t) => t === searchParams.get("sectorType")
                        )}
                        expandStateId={searchParams.get("state") ?? undefined}
                        onExpandDeepLinkConsumed={() => {
                          const p = new URLSearchParams(searchParams.toString());
                          p.delete("expand");
                          p.delete("state");
                          p.delete("sectorType");
                          const qs = p.toString();
                          router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
                        }}
                      />
                    </div>
                  )}

                  {tab === "supply-chain" && (
                    <SupplyChainTab corpId={id} modViewEnabled={modViewEnabled} />
                  )}

                  {tab === "commodities" && (
                    <div className="space-y-6">
                      {isCeo && (
                        <InternalSupplyPanel
                          key={id}
                          corpId={id}
                          section="flows"
                          onOpenPolicy={() => setTab("ceo-policies")}
                        />
                      )}
                      <CommoditiesTab corpId={id} isCeo={isCeo} modViewEnabled={modViewEnabled} />
                      {isCeo && <TradeBlocksSection corpId={corporation._id} />}
                      {showSupplyAgreements && (
                        <SupplyAgreementsSection
                          corpId={corporation._id}
                          countryId={corporation.countryId}
                        />
                      )}
                    </div>
                  )}

                  {/* Render-time guard, not just the tab-reset effect above: a ?tab=shares
            deep link on a private corp mounts SharesTab on the FIRST render with
            the redacted payload (totalShares etc. stripped for non-CEO viewers)
            and crashes before the effect can fall back. */}
                  {tab === "shares" &&
                    !(corpIsPrivate && !isCeo && !corporation.viewerIsShareholder) && (
                      <SharesTab
                        corporation={corporation}
                        myCharacterId={myCharacterId}
                        myCashOnHand={myCashOnHand}
                        myCurrencyBalances={myCurrencyBalances}
                        myHomeCurrency={myHomeCurrency}
                        autoConvertEnabled={myAutoConvertEnabled}
                        onAutoConvertChange={setMyAutoConvertEnabled}
                        isCeo={isCeo}
                        myCorporation={myCorporation}
                        corpId={id}
                        onRefresh={() => {
                          void fetchCorporation();
                          void fetchViewerContext();
                        }}
                      />
                    )}

                  {tab === "credit" &&
                    (() => {
                      const creditPanel = (
                        <CreditRatingTab
                          bondInfo={bondInfo}
                          bondLoading={!bondInfo && !bondInfoFailed && tab === "credit"}
                          corporation={corporation}
                          corpId={id}
                          modViewEnabled={modViewEnabled}
                          bondsAbove={isCeo}
                        />
                      );
                      const bondsPanel = financials ? (
                        <div id="corp-bonds" className="scroll-mt-24">
                          <BondsTab
                            bondInfo={bondInfo}
                            bondLoading={!bondInfo && !bondInfoFailed && tab === "credit"}
                            corpId={id}
                            corporation={corporation}
                            financials={financials}
                            onRefresh={() => {
                              void fetchBondInfo({ force: true });
                              void fetchCorporation();
                            }}
                          />
                        </div>
                      ) : null;

                      const bankLoansPanel = (
                        <div id="corp-bank-loans" className="scroll-mt-24">
                          <CorporateBankLoansPanel
                            corporationId={corporation._id}
                            bondInfo={bondInfo}
                            bondLoading={!bondInfo && !bondInfoFailed && tab === "credit"}
                            liquidCapital={corporation.liquidCapital}
                            liquidCurrencyCode={corporation.liquidCurrencyCode}
                            onRefresh={() => {
                              void fetchBondInfo({ force: true });
                              void fetchCorporation();
                            }}
                          />
                        </div>
                      );

                      const panels = (
                        isCeo
                          ? bondInfo?.sbaLine
                            ? [bankLoansPanel, bondsPanel, creditPanel]
                            : [bondsPanel, bankLoansPanel, creditPanel]
                          : [creditPanel, bankLoansPanel, bondsPanel]
                      ).filter(Boolean);

                      return (
                        <div className="space-y-8">
                          {panels.map((panel, i) => (
                            <div key={i}>{panel}</div>
                          ))}
                        </div>
                      );
                    })()}

                  {tab === "charts" && (
                    <ChartsTab
                      corpId={id}
                      modViewEnabled={modViewEnabled}
                      ownerView={
                        isCeo || modViewEnabled || !!corporation.viewerIsControllingParentCeo
                      }
                    />
                  )}

                  {tab === "snapshot" && (
                    <SnapshotTab corpId={id} modViewEnabled={modViewEnabled} />
                  )}

                  {tab === "tech" && corporation.techTreesEnabled && (
                    <TechTab corporationId={id} isCeo={isCeo} />
                  )}

                  {tab === "contracts" && isExtractionCorp && (
                    <CorporationContractsTab
                      corpId={id}
                      isCeo={isCeo}
                      countryId={corporation.countryId}
                    />
                  )}

                  {tab === "defence" && isDefenceCorp && (
                    <DefenceContractsTab
                      countryId={corporation.countryId}
                      corpId={id}
                      defence={defenceContracts ?? undefined}
                      isCeo={isCeo}
                      onUpdate={fetchCorporation}
                    />
                  )}

                  {tab === "deals" && corporation.canManageAcquisitions && (
                    <DealsTab
                      corpId={id}
                      isCeo={isCeo}
                      liquidCapital={corporation.liquidCapital}
                      liquidCurrencyCode={corporation.liquidCurrencyCode}
                      countryId={corporation.countryId}
                    />
                  )}

                  {tab === "structure" && (
                    <div className="space-y-6">
                      {isCeo && corporation.isFormalizedSubsidiary && (
                        <SubsidiarySectorTransferOffer corpId={id} />
                      )}
                      <SubsidiaryManagementCard
                        corporation={corporation}
                        sectors={sectors}
                        onChanged={() => fetchCorporation()}
                      />
                    </div>
                  )}

                  {tab === "board" && (
                    <div className="space-y-6">
                      {corporation.showCorporateOfficers && (
                        <CorporateOfficersPanel corporationId={id} />
                      )}
                      <BoardTab
                        corporation={corporation}
                        corpId={id}
                        isCeo={isCeo}
                        myCharacterId={myCharacterId}
                        onRefresh={fetchCorporation}
                        initialSubTab={
                          searchParams.get("board") === "director"
                            ? "director"
                            : searchParams.get("board") === "seats"
                              ? "seats"
                              : undefined
                        }
                      />
                    </div>
                  )}

                  {isCeoTabId(tab) && isCeo && financials && (
                    <CeoOfficeTab
                      key={id}
                      activeSection={tab}
                      corporation={corporation}
                      financials={financials}
                      sectors={sectors}
                      corpId={id}
                      currentTurn={corporation.currentTurn ?? 0}
                      onRefresh={fetchCorporation}
                      myCashOnHand={myCashOnHand}
                      myCurrencyBalances={myCurrencyBalances}
                      onTabChange={setTab}
                      myCharacterId={myCharacterId}
                      onOpenBoard={(sub) => {
                        const p = new URLSearchParams(searchParams.toString());
                        p.set("tab", "governance");
                        p.delete("sub");
                        p.set("board", sub);
                        router.replace(`${pathname}?${p.toString()}`, { scroll: false });
                      }}
                      privateShareholderActions={
                        corporation.isPrivate && corporation.countryId
                          ? (() => {
                              const legalStructure = getLegalStructureForCorp({
                                countryId:
                                  corporation.countryId as import("@/lib/constants/countriesCore").CountryId,
                                legalStructure: corporation.legalStructure as
                                  | import("@/lib/constants/legalStructures").LegalStructureId
                                  | undefined,
                                isPrivate: true,
                              });
                              const cap = legalStructure.maxShareholders ?? 1;
                              if (cap <= 1) return undefined;
                              const currentCount = (corporation.shareholders ?? []).filter(
                                (sh) => (sh.shares ?? 0) > 0
                              ).length;
                              return (
                                <ManagePrivateShareholdersPanel
                                  corporationId={corporation._id}
                                  corporationName={corporation.name}
                                  isCeo={isCeo}
                                  maxShareholders={cap}
                                  currentShareholderCount={currentCount}
                                  viewerCharacterId={myCharacterId}
                                  onChange={() => fetchCorporation()}
                                />
                              );
                            })()
                          : undefined
                      }
                      treasuryExtras={
                        <>
                          <IndexCommitteePanel
                            corpId={id}
                            liquidCurrencyCode={corporation.liquidCurrencyCode}
                            countryId={corporation.countryId}
                          />
                          <SponsoredFundPanel
                            corpId={id}
                            liquidCurrencyCode={corporation.liquidCurrencyCode}
                            countryId={corporation.countryId}
                          />
                        </>
                      }
                    />
                  )}
                </div>
              );
            }}
          />

          <BackButton />

          {isCeo && !corporation.countryOwnerId && (
            <DefaultedBondCrisisModal
              corpId={id}
              open={bondDefaultModalOpen}
              onClose={() => setBondDefaultModalOpen(false)}
              onResolved={() => {
                void fetchBondInfo({ force: true });
                void fetchCorporation();
              }}
            />
          )}
        </main>
      </CorpLedgerProvider>
    </div>
  );
}

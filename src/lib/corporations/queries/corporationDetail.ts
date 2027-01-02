import { loadMethodOpeningYears } from "@/lib/corporations/techTree/diffusion";
import { getStrategyAvailability } from "@/lib/constants/techTree/strategyAvailability";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { loadSectorCrisisEffects } from "@/lib/crises/queries/sectorCrisisEffects";
import { IMF_INSTITUTION_PLAYER_DESCRIPTION } from "@/lib/imf/constants";
import { insiderConcentrationPenaltyApplies } from "@/lib/corporations/ceoOwnership";
import { viewerRunsCorporation } from "@/lib/corporations/ceoActor";
import { displayedMarketDepth } from "@/lib/equities/displayedDepth";
import type { Db } from "mongodb";
import { loadPoolSellPacing } from "@/lib/equities/blockPacing";
import type { Corporation } from "@/lib/db/types/corporation";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import {
  indexFundOwnershipFraction,
  qualifiesForIndexInclusionBenefit,
} from "@/lib/corporations/indexOwnership";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { getEraFounderShares } from "@/lib/constants/sectorSeedEra";
import { caretakerReappointCooldownRemaining } from "@/lib/corporations/caretakerCeo";
import {
  OPERATING_SECTOR_TYPE_LABELS,
  SHARE_STRUCTURE_COOLDOWN_TURNS,
  SHARE_CONSOLIDATION_MIN_TOTAL_SHARES,
  CEO_INITIAL_SHARES,
} from "@/lib/constants/corporations";
import {
  corporationWithReservedHoldings,
  loadReservedPositionsPlacedBy,
  reservedCorporatePositions,
} from "@/lib/corporations/reservedCorporateHoldings";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import {
  loadValuationFxRates,
  resolveCorpLiquidCurrencyCode,
  withAuthoredEraRates,
} from "@/lib/currency/corporationCapital";
import { loadSovereignCouponIssuerArrears } from "@/lib/banking/sovereignCouponIssuerArrears";
import type { CountryId } from "@/lib/constants/countries";
import { getTurnReferenceData } from "@/lib/corporations/turnReferenceData";
import { roundMarketingStrength } from "@/lib/utils/formatters";
import { loadEquityQuote } from "@/lib/equities/marketPool";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { buildSectorCurrencyRestatement } from "./corporationDetail/currencyRestatement";
import { computeRevenueRealizationRatio } from "./corporationDetail/realizationRatio";
import { buildBrandLoyaltyFields } from "./corporationDetail/brandLoyalty";
import { loadCeoViewFlags } from "./corporationDetail/ceoView";
import { loadReferenceSectors } from "./corporationDetail/referenceSectors";
import { loadStateViewContext } from "./corporationDetail/stateViewContext";
import { loadMarketViewContext } from "./corporationDetail/marketViewContext";
import { buildSectorDetails, loadSectorModeFlags } from "./corporationDetail/sectorRows";
import { loadPortfolioHoldings } from "./corporationDetail/portfolioHoldings";
import { loadCompanyControls } from "./corporationDetail/companyControls";
import { computeIncomeStatement } from "./corporationDetail/incomeStatement";
import { loadSubsidiaryContext } from "./corporationDetail/subsidiaryContext";
import { buildFinancials } from "./corporationDetail/financials";
import { withoutOwnedTechAdvisory } from "@/lib/corporations/autopilot";
import { operatorMay, resolveOperatorPermissions } from "@/lib/corporations/rules/operatorPolicy";
import { getTreeForType } from "@/lib/techTree/rules/selectors";
import {
  lastQualityChangeFromHistory,
  qualityPillarsView,
  type QualityHistoryRow,
} from "@/lib/corporations/rules/qualityChange";
import {
  lastTurnStrengthChange,
  type StrengthHistoryRow,
} from "@/lib/corporations/rules/strengthRealizedChange";
import {
  loadLicenceActions,
  scoreCorporateEthics,
  viewLicenceActions,
} from "@/lib/corporations/corporateEthics";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { loadLastTurnReconciliation } from "./corporationDetail/lastTurnReconciliation";
import { loadArrearsView } from "./corporationDetail/arrears";
import { buildShareholderList, loadShareholderContext } from "./corporationDetail/shareholders";
import { buildPhysicalPnl } from "./corporationDetail/physicalPnl";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { unplacedIpoShares } from "@/lib/corporations/rules/dividendShares";
import { nextBoardElectionTurn } from "@/lib/corporations/board/electionSchedule";
import {
  techTransferMinimumAnchor,
  transferableTechNodesForTypes,
} from "@/lib/corporations/subsidiaries/techTransfer";
import { decadeLabel } from "@/lib/techTree/rules/selectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { shareOrdersCollection } from "@/lib/db/repositories/shareOrders";
import { shareListingsCollection } from "@/lib/db/repositories/shareListings";

/** Names of the technologies the corporation already owns, for stale-advisory filtering. */
function ownedTechNames(
  corporation: Pick<Corporation, "type" | "unlockedTechNodeIds">
): Set<string> {
  const owned = new Set(corporation.unlockedTechNodeIds ?? []);
  return new Set(
    getTreeForType(corporation.type as OperatingSectorType)
      .filter((node) => owned.has(node.id))
      .map((node) => node.name)
  );
}

/** The levers autopilot works itself, after the owner's own limits on it. */
function autopilotRuns(corporation: Pick<Corporation, "operatorPolicy">) {
  const permissions = resolveOperatorPermissions(
    { autopilot: true, caretaker: false, ownedByParent: false },
    corporation.operatorPolicy
  );
  return {
    pricing: operatorMay(permissions, "pricing"),
    budgets: operatorMay(permissions, "budgets"),
    dividends: operatorMay(permissions, "dividends"),
  };
}

export async function loadCorporationDetailView(args: {
  db: Db;
  corporation: Corporation;
  currentTurn: number;
  viewerUserId?: string | null;
  viewerCharacterId?: string | null;
}) {
  const { db, corporation, currentTurn, viewerUserId, viewerCharacterId } = args;

  const viewerOwnsCorporation = viewerRunsCorporation(corporation, viewerUserId, viewerCharacterId);
  const showPrivateFinancials = viewerOwnsCorporation && corporation.ceoVacant !== true;
  const [
    { refData, sectors, blendPresenceKeys, ftaCoverage },
    openListingsForInvariant,
    openSellOrdersForInvariant,
    transitionFirstFundedTurn,
    equityQuote,
    sellPacing,
    qualityHistory,
    strengthHistory,
    underwritingPolicy,
    treasuryCashLedgerConfig,
  ] = await Promise.all([
    loadReferenceSectors(db, corporation, getTurnReferenceData(db, currentTurn), currentTurn),
    shareListingsCollection(db).find({ corporationId: corporation._id, status: "open" }).toArray(),
    shareOrdersCollection(db)
      .find({
        corporationId: corporation._id,
        type: "sell",
        status: "open",
        $or: [{ placerCorporationId: { $exists: true } }, { sharesDebitedAtCreation: true }],
      })
      .toArray(),
    gameStateCollection(db)
      .findOne({ _id: "current" }, { projection: { worldEpochId: 1, producerOpening: 1 } })
      .then((g) =>
        g?.producerOpening && g.producerOpening.worldEpoch === g.worldEpochId
          ? g.producerOpening.turn + 1
          : undefined
      ),
    loadEquityQuote(db, corporation),
    loadPoolSellPacing(db, corporation._id),
    corporation.averageQuality != null
      ? corporationHistoryCollection<QualityHistoryRow>(db)
          .find(
            { corporationId: corporation._id, averageQuality: { $exists: true } },
            {
              sort: { turn: -1 },
              limit: 12,
              projection: { turn: 1, averageQuality: 1, qualityPillars: 1 },
            }
          )
          .toArray()
      : [],
    corporationHistoryCollection<StrengthHistoryRow>(db)
      .find(
        { corporationId: corporation._id },
        {
          sort: { turn: -1 },
          limit: 2,
          projection: { turn: 1, marketingStrength: 1, logisticsStrength: 1, rdScore: 1 },
        }
      )
      .toArray(),
    corporation.bankCharter || viewerOwnsCorporation ? loadBankingPolicy(db) : null,
    gameConfigCollection<{ _id: string; treasuryCashLedgerEnabled?: boolean }>(db).findOne(
      { _id: "default" },
      { projection: { treasuryCashLedgerEnabled: 1 } }
    ),
  ]);
  const reservedHoldings = reservedCorporatePositions(
    openSellOrdersForInvariant,
    openListingsForInvariant,
    corporation._id
  );
  const corporationForControl = corporationWithReservedHoldings(corporation, reservedHoldings);

  const {
    commodityPrices,
    allStates,
    allTariffs,
    activeFtaPairs,
    activeSubsidies,
    exchangeRateDocs,
    stateBudgetsForTax,
  } = refData;

  const [
    shareholderCtx,
    stateCtx,
    sharedValuationFx,
    sharedReservedPlaced,
    { plantsMode, commandEconomyEnabled, realizedGrowthRate, ownTruckTeuByState },
    crisisEffectsFor,
    lastTurnReconciliation,
  ] = await Promise.all([
    loadShareholderContext(db, corporationForControl),
    loadStateViewContext(db, corporation, sectors, allStates),
    loadValuationFxRates(db),
    loadReservedPositionsPlacedBy(db, corporation._id),
    loadSectorModeFlags(db, corporation),
    loadSectorCrisisEffects(db, currentTurn),
    showPrivateFinancials ? loadLastTurnReconciliation(db, corporation) : undefined,
  ]);
  const subsidiary = await loadSubsidiaryContext(
    db,
    corporationForControl,
    corporation,
    viewerUserId,
    currentTurn,
    viewerCharacterId,
    { valuationFxByCurrency: sharedValuationFx, reservedPlaced: sharedReservedPlaced }
  );
  const { isImperialCeo, isNppCeo, ceo, corpBorderMap } = shareholderCtx;
  const { states, stateNameMap, stateCountryMap, uniqueStateIds, federalBudgets, gameState } =
    stateCtx;

  const methodYear =
    gameState?.currentYear ??
    STARTING_YEAR + Math.floor((Math.max(1, currentTurn) - 1) / TURNS_PER_YEAR);
  const spinOffCandidateTypes = [
    ...new Set([
      corporation.type as OperatingSectorType,
      ...sectors.map((s) => s.sectorType as OperatingSectorType),
    ]),
  ];
  const transferableTech = subsidiary.canSpinOff
    ? transferableTechNodesForTypes(corporation, spinOffCandidateTypes, methodYear).map((node) => ({
        id: node.id,
        name: node.name,
        decadeId: node.decadeId,
        decadeLabel: decadeLabel(node.decadeId),
        lane: node.lane,
        ...(node.sectorType ? { sectorType: node.sectorType } : {}),
        minimumAnchor: techTransferMinimumAnchor([node]),
      }))
    : [];

  // Live rates plus the engine's authored fallback: cross-border sector money
  // is stored in the host's era currency (FRF, ITL, ...), which has no live row.
  const fxByCurrency = withAuthoredEraRates(
    new Map<CurrencyCode, number>(
      exchangeRateDocs.map((r) => [r.currencyCode as CurrencyCode, r.rate])
    ),
    gameState?.preset ?? DEFAULT_SEED_PRESET
  );
  if (!fxByCurrency.has("USD")) fxByCurrency.set("USD", 1.0);

  // Every per-sector figure on this page is shown in the corp's home currency,
  // but sector economic fields are stored in each sector's HOST-state currency.
  // Restate host -> ₳ -> corp so the sector rows, totals, profit, and workers all
  // stay single-currency. Identity for domestic sectors (host == corp).
  const restatement = buildSectorCurrencyRestatement(corporation, fxByCurrency);
  const sectorFieldToCorpCcy = restatement.toCorpCurrency;

  const [
    { ceoShareWindow, ceoIsInactive },
    methodOpenings,
    marketCtx,
    revenueRealizationRatio,
    portfolio,
  ] = await Promise.all([
    loadCeoViewFlags(db, corporation, viewerUserId, isImperialCeo, currentTurn, viewerCharacterId),
    loadMethodOpeningYears(
      db,
      gameState?.preset,
      sectors
        .map((sector) => sector.countryId)
        .filter((countryId): countryId is NonNullable<typeof countryId> => !!countryId),
      corporation.ceoType === "npp" ? "npp" : "player"
    ),
    loadMarketViewContext(db, {
      corporation,
      sectors,
      states,
      stateCountryMap,
      uniqueStateIds,
      fxByCurrency,
      gameState,
      commodityPrices,
    }),
    computeRevenueRealizationRatio(db, corporation, sectors, sectorFieldToCorpCcy),
    loadPortfolioHoldings(db, corporation, currentTurn, fxByCurrency, {
      valuationFxByCurrency: sharedValuationFx,
      reservedPlaced: sharedReservedPlaced,
    }),
  ]);

  const { sectorDetails, totals, wageBillAnchorPerTurnBySectorId, physicalRollups } =
    buildSectorDetails({
      corporation,
      sectors,
      currentTurn,
      worldBuildSettledTurn: gameState?.buildDeliverySettledTurn,
      transitionFirstFundedTurn,
      plantsMode,
      commandEconomyEnabled,
      ownTruckTeuByState,
      revenueRealizationRatio,
      restatement,
      tariffs: { allTariffs, activeFtaPairs, activeSubsidies },
      tariffLookups: { blendPresenceKeys, ftaCoverage },
      stateCtx,
      marketCtx,
      // Same test the CEO-only routes apply (requireCeo).
      viewerIsCeo: viewerOwnsCorporation,
    });

  const crisisEffectsBySector = new Map(
    sectors.map((sector) => [
      sector._id.toString(),
      crisisEffectsFor(
        sector,
        sector.countryId ?? stateCountryMap.get(sector.stateId) ?? corporation.countryId
      ),
    ])
  );

  const [income, arrears, sovereignCouponArrears, licenceRecords, controls] = await Promise.all([
    computeIncomeStatement({
      db,
      corporation,
      currentTurn,
      totals,
      wageBillAnchorPerTurnBySectorId,
      restatement,
      fxByCurrency,
      federalBudgets,
      stateBudgetsForTax,
      sectors,
      sectorDetails,
      portfolio,
      bankingPolicyPromise: Promise.resolve(underwritingPolicy),
      gameState,
      treasuryCashLedgerEnabled: treasuryCashLedgerConfig?.treasuryCashLedgerEnabled === true,
    }),
    showPrivateFinancials
      ? loadArrearsView({
          db,
          corporation,
          viewerUserId,
          viewerCharacterId,
          rates: fxByCurrency,
          turn: portfolio.latestCorpIncomeRow?.turn ?? currentTurn,
        })
      : undefined,
    loadSovereignCouponIssuerArrears({
      db,
      corporationId: corporation._id.toString(),
      currentTurn,
      displayCurrency: (resolveCorpLiquidCurrencyCode(corporation) ?? "USD") as CurrencyCode,
      rates: fxByCurrency,
    }),
    loadLicenceActions(db, corporation, currentTurn),
    viewerOwnsCorporation && plantsMode
      ? loadCompanyControls(db, {
          corporation,
          sectors,
          currentTurn,
          restatement,
          balances: marketCtx.globalBalances,
        })
      : undefined,
  ]);

  const financials = {
    ...buildFinancials({
      corporation,
      sectors,
      income,
      totals,
      portfolio,
      activeFloorPct: subsidiary.activeFloorPct,
      realizedGrowthRate,
    }),
    ...(sovereignCouponArrears.length > 0 ? { sovereignCouponArrears } : {}),
  };

  const { shareholders, shareOwnership } = buildShareholderList({
    viewerUserId:
      gameState?.stockHoldingTaxStartTurn !== undefined &&
      currentTurn >= gameState.stockHoldingTaxStartTurn
        ? viewerUserId
        : undefined,
    currentTurn,
    corporationForControl,
    corporation,
    shareholderCtx,
    openListingsForInvariant,
    openSellOrdersForInvariant,
    totalShares: income.totalShares,
  });

  // Brand loyalty (Package A): the RAW 0–100 number and the corp's price-identity
  // norm are owner-only intel. Everyone else gets the hidden 5-label scale, never
  // the number. Absent ⇒ feature disabled for this corp; omit entirely so the UI
  // hides the indicator rather than showing a misleading 0.
  const brandLoyaltyFields = buildBrandLoyaltyFields(corporation, viewerUserId, viewerCharacterId);

  // Corp-level physical P&L rollup (plants only). One object rather than eight
  // loose keys so a client can test `physical != null` as its plants switch and
  // cannot end up half-reading it.
  const physical = buildPhysicalPnl(plantsMode, physicalRollups, sectorDetails.length);

  return {
    corporation: {
      ...brandLoyaltyFields,
      /** True when this world runs `marketSystemMode >= "plants"`. */
      plantsMode,
      labourEnabled: true,
      /** Corp-wide physical rollups; null outside plants. */
      physical,
      averageQuality:
        corporation.averageQuality != null
          ? Math.round(corporation.averageQuality * 10) / 10
          : undefined,
      averageQualityPillars:
        corporation.averageQuality != null ? qualityPillarsView(qualityHistory) : undefined,
      averageQualityChange:
        corporation.averageQuality != null
          ? lastQualityChangeFromHistory(corporation.averageQuality, qualityHistory)
          : undefined,
      ceoShareWindow,
      _id: corporation._id.toString(),
      sequentialId: corporation.sequentialId,
      name: corporation.name,
      tickerSymbol: corporation.tickerSymbol ?? undefined,
      description: corporation.imfInstitution
        ? IMF_INSTITUTION_PLAYER_DESCRIPTION
        : corporation.description,
      type: corporation.type,
      countryId: corporation.countryId,
      secondaryType: corporation.secondaryType ?? null,
      typeSwitchCooldownUntilTurn: corporation.typeSwitchCooldownUntilTurn ?? null,
      typeSwitchTurn: corporation.typeSwitchTurn ?? null,
      currentTurn,
      ...(viewerOwnsCorporation
        ? {
            primaryUnderwritingEnabled: underwritingPolicy?.primaryUnderwriting === true,
            primaryUnderwritingMandate: corporation.primaryUnderwritingMandate
              ? {
                  bankCorporationId:
                    corporation.primaryUnderwritingMandate.bankCorporationId.toHexString(),
                  charteredTurn: corporation.primaryUnderwritingMandate.charteredTurn,
                  currencyCode: corporation.primaryUnderwritingMandate.currencyCode,
                  feeRate: corporation.primaryUnderwritingMandate.feeRate,
                }
              : null,
          }
        : {}),
      typeLabel: OPERATING_SECTOR_TYPE_LABELS[corporation.type],
      headquartersState: corporation.headquartersState,
      federationPendingHeadquartersId: corporation.federationPendingHeadquartersId,
      headquartersStateName:
        stateNameMap.get(corporation.headquartersState) ?? corporation.headquartersState,
      liquidCapital: Math.round(corporation.liquidCapital),
      liquidCurrencyCode:
        corporation.liquidCurrencyCode ??
        COUNTRY_CURRENCY_MAP[corporation.countryId as CountryId] ??
        "USD",
      recentNetIncome: Math.round(income.income),
      marketingBudget: corporation.marketingBudget,
      ceoSalary: income.ceoSalary,
      brandColor: corporation.brandColor,
      marketingStrength: roundMarketingStrength(corporation.marketingStrength),
      // Size cost on the whole control group, in margin points, as applied last turn.
      managementOverheadPp: Math.round((corporation.managementOverheadPp ?? 0) * 100) / 100,
      ...(corporation.sprawlSlots !== undefined ? { sprawlSlots: corporation.sprawlSlots } : {}),
      researchClimateFactor: corporation.researchClimateFactor ?? 1,
      // Industries counted for the single-industry credit: cold-stowed sites do not count.
      activeIndustryCount: new Set(
        sectors.filter((s) => s.mothballed !== true).map((s) => s.sectorType)
      ).size,
      marketingStrengthGrowth: Math.round(income.marketingStrengthGrowth * 1000) / 1000,
      marketingDecayRate: income.marketingDecayRate,
      logisticsBudget: income.logisticsBudget,
      logisticsStrength: income.currentLogisticsStrength,
      logisticsStrengthNetChange: Math.round(income.logisticsStrengthNetChange * 1000) / 1000,
      rdBudget: corporation.rdBudget ?? 0,
      rdScore: Math.round(income.currentRdScore * 1000) / 1000,
      rdScoreNetChange: Math.round(income.rdScoreNetChange * 1000) / 1000,
      lastTurnStrengthChange: lastTurnStrengthChange(strengthHistory) ?? undefined,
      rdDevelopmentProjects: income.rdDevelopmentProjects,
      marketCapitalization: Math.round(income.marketCapitalization),
      logoUrl: corporation.logoUrl,
      headerImageUrl: corporation.headerImageUrl,
      sharePrice: income.currentSharePrice,
      equityMarketPoolActive: equityQuote.active,
      marketBidPrice: equityQuote.bidPriceLocal,
      marketAskPrice: equityQuote.askPriceLocal,
      // Bid depth is the smaller of the pool's cash and this turn's block-pacing
      // allowance for the company, so the trade modal never offers a market
      // sell the server will refuse.
      marketDepthShares: displayedMarketDepth(
        equityQuote.active && equityQuote.bidPriceLocal > 0
          ? Math.min(
              equityQuote.bidDepthShares,
              Math.floor(sellPacing.remainingLocal / equityQuote.bidPriceLocal)
            )
          : equityQuote.bidDepthShares,
        income.totalShares
      ),
      totalShares: income.totalShares,
      publicFloat: corporation.publicFloat ?? 0,
      pendingIpoShares: unplacedIpoShares(corporation),
      pendingShareIssuanceShares:
        corporation.pendingShareIssuance &&
        corporation.pendingShareIssuance.remainingShares > 0 &&
        corporation.pendingShareIssuance.source !== "ipo"
          ? corporation.pendingShareIssuance.remainingShares
          : 0,
      shareholders,
      shareOwnership,
      superShareMultiplier: corporation.superShareMultiplier ?? undefined,
      superSharesAdoptedAtTurn: corporation.superSharesAdoptedAtTurn ?? undefined,
      dividendRate: corporation.dividendRate ?? 0,
      nextBoardElectionTurn: nextBoardElectionTurn(corporation.boardOfDirectors),
      lastDividendChange: corporation.lastDividendChange ?? null,
      lastShareIssuance: corporation.lastShareIssuance ?? null,
      shareBuybackMode: corporation.shareBuybackMode ?? "instant",
      shareEscrowBalance: corporation.shareEscrowBalance ?? 0,
      escrowFundingPerTurn: corporation.escrowFundingPerTurn ?? 0,
      ...(showPrivateFinancials && {
        operatingReserveBalance: corporation.operatingReserveBalance ?? 0,
        operatingReserveFundingPerTurn: corporation.operatingReserveFundingPerTurn ?? 0,
      }),
      lastEscrowWithdrawalTurn: corporation.lastEscrowWithdrawalTurn ?? undefined,
      lastShareholderAddressAt: corporation.lastShareholderAddressAt ?? null,
      legalStructure: corporation.legalStructure ?? undefined,
      legalStructureLabel: income.corpLegalStructure.shortName,
      legalStructureTaxLabel: income.legalStructureTax,
      passThroughTaxPhase: income.passThroughPhase,
      passThroughTaxStartTurn:
        income.corpLegalStructure.taxTreatment === "pass_through"
          ? gameState?.passThroughOwnerTaxStartTurn
          : undefined,
      passThroughOwnerTax: income.passThroughOwnerTaxLocal,
      legalStructureChangeCooldownUntilTurn:
        corporation.legalStructureChangeCooldownUntilTurn ?? null,
      lastShareStructureTurn: corporation.lastShareStructureTurn ?? null,
      // Era-scaled share-structure references. The reverse-split floor and the
      // "founding size" shortcut are both share COUNTS, so they deflate with
      // the era exactly like the mint sites do — otherwise a 1953 corp (whose
      // founding base is ~143k shares) sits permanently below a modern 1M
      // floor and can never reverse-split.
      shareConsolidationMinTotalShares: getEraFounderShares(
        SHARE_CONSOLIDATION_MIN_TOTAL_SHARES,
        resolvePresetIdFromGameState(gameState)
      ),
      foundingTotalShares: getEraFounderShares(
        CEO_INITIAL_SHARES,
        resolvePresetIdFromGameState(gameState)
      ),
      shareStructureCooldownTurnsRemaining:
        corporation.lastShareStructureTurn != null
          ? Math.max(
              0,
              corporation.lastShareStructureTurn + SHARE_STRUCTURE_COOLDOWN_TURNS - currentTurn
            )
          : 0,
      ceoVacant: corporation.ceoVacant ?? false,
      ceoInterim: corporation.ceoInterim === true,
      ceoCharacterId:
        corporation.ceoType === "character" && corporation.ceoId
          ? corporation.ceoId.toString()
          : null,
      // Underlying owner while a caretaker NPP runs the corp. Lets the front end
      // keep the CEO Office tab (and the "Resume Control" button) reachable for
      // the appointing owner even though the resolved `ceo` is now the NPP.
      caretakerUnderlyingCharacterId:
        corporation.caretakerCeo?.underlyingCharacterId?.toString() ?? null,
      caretakerMandate: corporation.caretakerCeo?.mandate ?? "active",
      // Owner-only: advisories describe the corp's private finances.
      autopilot:
        viewerOwnsCorporation && corporation.autopilot
          ? {
              enabledTurn: corporation.autopilot.enabledTurn,
              runs: autopilotRuns(corporation),
              assistant: corporation.autopilotAssistant ?? null,
              proposals: corporation.autopilot.proposals ?? {},
              budgetChanges: corporation.autopilot.budgetChanges ?? {},
              advisories: withoutOwnedTechAdvisory(
                corporation.autopilot.advisories ?? [],
                ownedTechNames(corporation)
              ),
            }
          : null,
      // Turns left on the post-reclaim cooldown before a new caretaker may be installed.
      caretakerReappointCooldownTurnsRemaining: caretakerReappointCooldownRemaining(
        corporation,
        currentTurn
      ),
      pendingCeoCharacterId: corporation.pendingCeoCharacterId?.toString() ?? null,
      lastRenameTurn: corporation.lastRenameTurn ?? null,
      countryOwnerId: corporation.countryOwnerId ?? null,
      /** Owned by a country through either field; gates rival actions such as a plant split. */
      isStateOwned: isStateOwned(corporation),
      isNationalized: corporation.isNationalized ?? false,
      isPrivate: corporation.isPrivate ?? false,
      lastIpoTurn: corporation.lastIpoTurn ?? undefined,
      lastPrivatizationTurn: corporation.lastPrivatizationTurn ?? undefined,
      createdAt: corporation.createdAt,
      // Persisted, announced credit rating from the last turn's snapshot. Used as
      // the display LABEL so the page matches the credit-rating-change notification
      // (which is fired from this same persisted snapshot). The live /bonds recompute
      // double-smooths (feeds the already-smoothed composite back through the 0.75/0.25
      // blend), so it can diverge from the announced value — issuance pricing still
      // uses that live recompute, but the shown rating should be the announced one.
      creditRatingSnapshot: corporation.creditRatingSnapshot ?? undefined,
      creditCompositeSnapshot: corporation.creditCompositeSnapshot ?? undefined,
      // Index-fund ownership and whether it has reached the
      // level that earns the credit notch and the price premium. Surfaced so
      // inclusion is a visible, chaseable goal rather than an invisible buff.
      indexOwnershipPercent: Math.round(indexFundOwnershipFraction(corporation) * 1000) / 10,
      indexInclusionActive:
        (corporation.isPrivate ?? false)
          ? false
          : qualifiesForIndexInclusionBenefit(indexFundOwnershipFraction(corporation)),
      // The mirror notch: a public company whose CEO holds over 65% loses one.
      insiderConcentrationActive: insiderConcentrationPenaltyApplies(corporation),
      parentCorporation: subsidiary.parentCorporationPayload,
      listingParentApproval: subsidiary.listingParentApproval,
      subsidiaries: subsidiary.subsidiariesPayload,
      conduct: scoreCorporateEthics(corporation, licenceRecords),
      licenceActions: viewLicenceActions(licenceRecords, gameState?.preset),
      hostileTakeoverEligibility: subsidiary.hostileTakeoverEligibility,
      isFormalizedSubsidiary: subsidiary.isFormalizedSub,
      canFormalizeAsSubsidiary: subsidiary.canFormalizeAsSubsidiary,
      canManageAsParent: subsidiary.canManageAsParent,
      canDirectAsParent: subsidiary.canDirectAsParent,
      canSpinOff: subsidiary.canSpinOff,
      groupStrengthTransfer: subsidiary.groupStrengthTransfer,
      spinOffCooldownTurnsRemaining: subsidiary.spinOffCooldownTurnsRemaining,
      ...(subsidiary.canSpinOff ? { transferableTech } : {}),
      parentDividendFloorPct: subsidiary.activeFloorPct > 0 ? subsidiary.activeFloorPct : undefined,
    },
    ceo:
      ceo && !corporation.ceoVacant
        ? {
            characterId: corporation.ceoId.toString(),
            name: ceo.name,
            avatarUrl: ceo.avatarUrl,
            sequentialId: ceo.sequentialId,
            isImperial: isImperialCeo,
            isNpp: isNppCeo,
            // Canonical profile route per CEO kind. NPP CEOs resolve to the
            // politician NPP profile (not /character/, which 404s for an NPP id).
            profilePath: isImperialCeo
              ? `/imperial/${ceo.sequentialId}`
              : isNppCeo
                ? `/politicians/npp/${ceo.sequentialId}`
                : `/character/${ceo.sequentialId}`,
            borderKey: ceo.userId
              ? (corpBorderMap.get(ceo.userId.toString())?.borderKey ?? null)
              : null,
            tintColor: ceo.userId
              ? (corpBorderMap.get(ceo.userId.toString())?.tintColor ?? null)
              : null,
          }
        : null,
    ceoIsInactive,
    financials: {
      ...financials,
      ...(showPrivateFinancials ? { arrears, lastTurnReconciliation } : {}),
    },
    sectors: sectorDetails.map((sd) => {
      const tax = income.perSectorTax.get(sd._id.toString());
      const openings = sd.countryId ? methodOpenings.get(sd.countryId) : undefined;
      const methodLocks = (SECTOR_STRATEGIES[sd.sectorType] ?? []).flatMap<
        readonly [
          string,
          { reason: "era" | "sunset" | "tech" } | { reason: "diffusion"; opensYear: number },
        ]
      >((method) => {
        const { reason } = getStrategyAvailability(corporation, method, methodYear, true);
        if (
          reason === "era" ||
          reason === "sunset" ||
          (reason === "tech" && (viewerOwnsCorporation || subsidiary.canDirectAsParent))
        ) {
          return [[method.id, { reason }] as const];
        }
        const opensYear = openings?.[method.id];
        return opensYear != null && opensYear > methodYear
          ? [[method.id, { reason: "diffusion", opensYear }] as const]
          : [];
      });
      return {
        ...sd,
        ...(methodLocks.length ? { methodLocks: Object.fromEntries(methodLocks) } : {}),
        crisisEffects: crisisEffectsBySector.get(sd._id.toString()),
        federalTaxPaid: sd.recordedTax?.federalTax,
        taxAssessmentTurn: sd.recordedTax?.turn,
        federalTaxForecast: tax?.federalTaxPaid,
        stateTaxPaid: sd.recordedTax?.stateTax,
        stateTaxForecast: tax?.stateTaxPaid,
        federalTaxRate: sd.recordedTax?.federalRate ?? tax?.federalTaxRate ?? 0,
        stateTaxRate: sd.recordedTax?.stateRate ?? tax?.stateTaxRate ?? 0,
      };
    }),
    balanceSheet: income.balanceSheet,
    ...(controls ? { controls } : {}),
  };
}

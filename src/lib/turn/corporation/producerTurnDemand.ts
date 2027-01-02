import { buildElectricityNetwork } from "@/lib/electricityNetwork/rules/network";
/** Funded-market demand construction shared by the producer shadow and the live funded market. */
import {
  markPublicFairShare,
  publicFairShareOn,
} from "@/lib/market/producerMarket/publicFairShareRules";
import {
  HOUSEHOLD_SHARED_COMMODITIES,
  markHomeCountryFirst,
  publicHomeFirstOn,
} from "@/lib/market/producerMarket/publicHomeFirstRules";
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { getInflationTarget } from "@/lib/budget/inflation";
import type { CommodityType } from "@/lib/constants/commodities";
import { COMMODITY_TYPES } from "@/lib/constants/commodities";
import { eraScaledBasePrices } from "@/lib/constants/commodities";
import { TURNS_PER_DAY, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";
import { HOUSEHOLD_OPENING_TURNS } from "@/lib/market/producerMarket/householdOpeningRules";
import { heldShares, incomeFloorShares } from "@/lib/market/producerMarket/householdSourceRules";
import { resolveSupplyPolicies } from "@/lib/market/internalSupply/rules";
import {
  EXPANDED_HOUSEHOLD_TRANSFER_CATEGORIES,
  householdTransferFunding,
  publicBuyerFunding,
} from "@/lib/market/producerMarket/publicBuyerRules";
import {
  carryLineKey,
  publicOrderId,
  withCarriedLines,
  type LineCarry,
} from "@/lib/market/producerMarket/publicCarryRules";
import { releaseCarriedLines } from "@/lib/market/rules/publicCarryRelease";
import { flooredPlantShare } from "@/lib/market/producerMarket/demandFloorRules";
import type { BuildingSector } from "@/lib/market/producerMarket/capitalSpendRules";
import { buildTurnInvestmentFunding, toMaterialCapexSectorInput } from "./materialCapexTurn";
import {
  CONSUMER_ECONOMY_BASKET,
  consumerEconomyShare,
} from "@/lib/market/producerMarket/consumerEconomyRules";
import { resolveProducerTurnDemandBaskets } from "./producerDemandBaskets";
import {
  buildConsumerEconomyOverlay,
  mergePublicFundingLines,
  type MarketPoolSnapshot,
} from "./consumerEconomyDemand";
import {
  applyConsumerEconomyHouseholdFlows,
  blendConsumerWideEconomyOrders,
  buildHouseholdDemandCurveInput,
  buildStandardHouseholdSpecs,
} from "./consumerEconomyTurnHelpers";
import {
  buildStatePublicBuyerOrders,
  loadPublicTransitOverlay,
  type PublicTransitReads,
} from "./publicTransitDemand";
import { applyStimulusWalletCreditsToDemand } from "@/lib/stimulusChecks/producerTurnIntegration";
import { marketingBuyerLines } from "@/lib/market/producerMarket/marketingBuyerRules";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import {
  FUNDED_BUYER_PRICE_HEADROOM,
  withHouseholdBidCeiling,
} from "@/lib/market/producerMarket/householdRules";
import { publicOrders, type ShadowProducer } from "@/lib/market/producerMarket/shadowRules";
import {
  legacyPnlBySectorId,
  parseBookLocation,
  plantEconomyShare,
  shadowBook,
  type ShadowAccountRole,
  type ShadowCarryState,
} from "@/lib/market/producerMarket/shadowCarryRules";
import { type ProfitOwnerKind } from "@/lib/market/producerMarket/profitDistributionRules";
import { type MarketAccount } from "@/lib/market/producerMarket/rules";
import type { ProductionPlan } from "@/lib/market/producerMarket/production";
import { fundedFreightDispatchMultiplier } from "@/lib/market/producerMarket/fundedFreightDispatchRules";
import { applyOversupplyCut } from "./producerOversupplyCut";
import { createSectorPayrollRates } from "./sectorLabour";
export { applyOversupplyCut } from "./producerOversupplyCut";
import { gdpToAnchor } from "@/lib/currency/gdpAnchorRate";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { isPlannedEconomy } from "@/lib/economy/rules/commandEconomy";
import { shadowOpeningSector } from "./producerShadowOpening";
import {
  createProducerPhysicalScratch,
  prepareProducerPhysicalSector,
  type ProducerPhysicalEnv,
} from "./producerPhysicalPreparation";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import type { CorporationLookups } from "./types";
import { getCachedLookupStates } from "./buildLookups";
import { createRouteEligibility } from "@/lib/market/producerMarket/routeRules";
import { importTariffTable, type ImportTariffTable } from "@/lib/market/producerMarket/tariffRules";
import {
  backgroundOrderEligibility,
  backgroundTradeLines,
  type BackgroundEconomy,
} from "@/lib/market/producerMarket/backgroundTradeRules";
import {
  newHouseholdIncome,
  newHouseholdIncomeOn,
} from "@/lib/market/producerMarket/newHouseholdIncomeRules";
import type { SpendingPowerPlant } from "@/lib/market/producerMarket/householdSpendingPowerRules";
import { clampWageLevel } from "@/lib/labour/laborCost";
import { producerWalletId, type ProducerWalletScope } from "./producerWallets";
import { getSectorTurnSharedCache, sectorIdHex } from "./sectorTurnSharedCache";
import { createSectorTechEffectsResolver } from "./sectorTurn/sectorTechEffects";
import { isolatedShadowEnv } from "./producerShadowEnv";
import { buildWorldRouteOffers } from "./producerWorldRouting";
export { isolatedShadowEnv } from "./producerShadowEnv";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { laneKeyOf } from "@/lib/market/producerMarket/laneKey";
import { statesCollection } from "@/lib/db/repositories/states";
import { siteOverheadPerTurn } from "@/lib/market/producerMarket/companyServicesBuyerRules";
import { loadProjectPayments } from "./projectPayments";
import {
  wideEconomyBaseline as buildWideEconomyBaseline,
  wideEconomyOrders as buildWideEconomyOrders,
  wideEconomyOffers as buildWideEconomyOffers,
  wideEconomyWeights as buildWideEconomyWeights,
  wideEconomyShortageBoost as buildWideEconomyShortageBoost,
  wideEconomyBoostOffers as buildWideEconomyBoostOffers,
  wideEconomyBoostedOrders,
  wideEconomySurplusBoost,
  type WideEconomyBaseline,
  type WideEconomyMarketRow,
} from "@/lib/market/producerMarket/wideEconomyRules";
import { resolvePriceIndex, toRealOutput } from "@/lib/metricEngine/rules/priceLevel";
import {
  demandScaleRampActive,
  scaleWideEconomyOrdersByCountry,
} from "@/lib/market/producerMarket/rules/demandScaleRamp";
import {
  applyHouseholdSpendingPowerAndRamp,
  evaluateDemandScaleRampForTurn,
  rampDemandResultFields,
  reconcileRampHouseholdsWithConfirmedTransfers,
  resolveRampPlantShare,
  type ConservedSpendingPowerReconciliation,
  type DemandScaleRampTurnContext,
} from "./demandScaleRampTurn";

/**
 * Funded-market demand for one producer turn: every plant prepared from its
 * carried stock and receipt, household wallets, public buyers on the plant
 * economy's share of their budget, corporate marketing orders, trade-route
 * eligibility and the opening account balances. Shared by the telemetry shadow
 * and the live funded market so both settle the same demand.
 */
const PRICE_HEADROOM = 1.25;

export async function buildProducerTurnDemand(
  db: Db,
  input: {
    turn: number;
    worldEpoch: string;
    lookups: CorporationLookups;
    env: ProducerPhysicalEnv;
    sectorOps: readonly unknown[];
    carry: ShadowCarryState | null;
    /** Public buyer account per country; the shadow uses `public:<country>`. */
    publicAccountId?: (countryId: string) => string;
    /** State public buyer account per state; the shadow uses `public:<country>:<state>`. */
    statePublicAccountId?: (countryId: string, stateId: string) => string;
    /** Construction buyer account per country; the shadow uses `investment:<country>`. */
    investmentAccountId?: (countryId: string) => string;
    /** Wider-economy buyer account per country; the shadow uses `wide:<country>`. */
    wideEconomyAccountId?: (countryId: string) => string;
    /** Recent real shortage per lane, newest first (wideEconomyShortageBoost). */
    wideEconomyShortageHistory?: readonly Readonly<Record<string, number>>[];
    /** Recent unsold share of new plant output per lane, newest first (wideEconomySurplusBoost). */
    wideEconomySurplusHistory?: readonly Readonly<Record<string, number>>[];
    /** The world's stored wider-economy baseline, when one exists. */
    wideEconomyBaseline?: WideEconomyBaseline | null;
    /** Recent settled turns to build the baseline from when none is stored yet. */
    wideEconomyBaselineTurns?: readonly (readonly WideEconomyMarketRow[])[];
    /** Last turn's unspent public funding kept per budget line, by country (funded turn only). */
    publicCarryIn?: ReadonlyMap<string, LineCarry>;
    publicTransitReads?: PublicTransitReads;
    /** Optional timing hook, called at the end of each numbered step. */
    stage?: (name: string) => void;
    onLocalWalletScopes?: (scopes: readonly ProducerWalletScope[]) => void;
    /** gameConfig.producerHouseholdIncomeFloor: target household income per turn (anchor); 0 or absent = off. */
    householdIncomeFloor?: number;
    /** Each country's plant-economy share at its first funded turn (see heldShares). */
    openingShareByCountry?: ReadonlyMap<string, number>;
    /** Each state's baseline macro household income at world opening, to measure pop/wage growth. */
    baselineMacroIncomeByState?: ReadonlyMap<string, number>;
    /** Equity market pools (`equityMarketPools`) for real public-float dividend payouts to households. */
    equityPools?: readonly MarketPoolSnapshot[];
    /** Bond market pools (`bondMarketPools`) for real corporate + sovereign bond coupon payouts to households. */
    bondPools?: readonly MarketPoolSnapshot[];
    /** Prior turn's lifetime `dividendsIn` per currency for exact delta distribution. */
    priorEquityDividendsInByCurrency?: Readonly<Record<string, number>>;
    /** Prior turn's lifetime `couponsIn` per currency for exact delta distribution. */
    priorBondCouponsInByCurrency?: Readonly<Record<string, number>>;
    /** Prior turn's per-state household bank deposit balances (anchor). */
    priorHouseholdBankDepositByState?: Readonly<Record<string, number>>;
    /** Available `centralBanks.externalBroadMoney` (anchor) per country for guarded bank withdrawals. */
    centralBankExternalBroadMoneyByCountry?: ReadonlyMap<string, number>;
    /** Background countries trading their macro economy (#5702); absent or empty: none. */
    backgroundEconomies?: readonly BackgroundEconomy[];
    /** Per-turn freight work left unfilled by funded orders in the previous country books. */
    freightGapsByCountry?: ReadonlyMap<string, number>;
    /** Last turn's buyer pressure per lane (`commodity|book`: requested / delivered). */
    lastBookPressure?: Readonly<Record<string, number>>;
    /** Authoritative pre-move household wallet cash by wallet id (anchor, live turns only). */
    liveHouseholdWalletCashByWallet?: ReadonlyMap<string, number>;
    /** M4 demand-scale ramp prior state, prior books, and live household wallet balances. */
    demandScaleRampContext?: DemandScaleRampTurnContext;
  }
) {
  const { worldEpoch, carry, lookups } = input;
  const publicAccountId = input.publicAccountId ?? ((countryId: string) => `public:${countryId}`);
  const statePublicAccountId =
    input.statePublicAccountId ??
    ((countryId: string, stateId: string) => `public:${countryId}:${stateId}`);
  const investmentAccountId =
    input.investmentAccountId ?? ((countryId: string) => `investment:${countryId}`);
  const wideEconomyAccountId =
    input.wideEconomyAccountId ?? ((countryId: string) => `wide:${countryId}`);
  const preparedSectors: ReturnType<typeof prepareProducerPhysicalSector>["prepared"][] = [];
  // Each plant's staffed headcount at its funded run, for the labour market.
  const headcountBySectorId = new Map<string, { desiredWorkers: number; workers: number }>();
  const walletScopes: ReturnType<typeof prepareProducerPhysicalSector>["walletScopes"][number][] =
    [];
  const seenWalletScopes = new Set<string>();
  const legacyBySectorId = legacyPnlBySectorId(input.sectorOps);
  const env = isolatedShadowEnv(input.env);
  const sharedCache = getSectorTurnSharedCache(lookups, env);
  const techEffectsFor = sharedCache?.techEffectsFor ?? createSectorTechEffectsResolver(env);
  const wagesEnabledLabour = { ...env.labour, wagesEnabled: true };
  const physicalScratch = createProducerPhysicalScratch(
    env.lookups?.automationPolicyByCountry,
    sharedCache?.payrollRates ??
      createSectorPayrollRates(wagesEnabledLabour, env.currentTurn, env.currentYear)
  );
  // Consumer-driven economy switches: all opt-in (default 0) and independently toggleable.
  const consumerShare =
    (env.consumerEconomyStage ?? 0) >= 1
      ? consumerEconomyShare(env.consumerEconomyStage, env.consumerEconomyStartTurn, input.turn)
      : 0;
  const extractionRebalance = resolveProducerTurnDemandBaskets({
    consumerShare,
    extractionRebalanceStage: env.extractionRebalanceStage,
    extractionRebalanceStartTurn: env.extractionRebalanceStartTurn,
    turn: input.turn,
  });
  if (extractionRebalance.startTurn != null)
    env.extractionRebalanceStartTurn = extractionRebalance.startTurn;
  const demandScaleRampOn = demandScaleRampActive(env);
  const stateBudgetsOn = consumerShare > 0 || (env.stateBudgetsStage ?? 0) >= 1;
  const bankDepositsOn =
    consumerShare > 0 || (env.householdBankDepositsStage ?? 0) >= 1 || demandScaleRampOn;
  const incomeTiersOn = consumerShare > 0 || (env.incomeTiersStage ?? 0) >= 1;
  const floatIncomeOn = (env.floatIncomeStage ?? 0) >= 1;
  const externalConsumerOn = (env.externalConsumerStage ?? 0) >= 1;
  const wholeUnitsOn = (env.wholeUnitOrdersStage ?? 0) >= 1;
  const publicTransitOn = (env.publicTransitStage ?? 0) >= 1;
  // Omit tags outside the funded book to preserve receipt compatibility.
  const tagCountry = (countryId: string | undefined) =>
    (env.fundedBookStage ?? 0) >= 1 && countryId ? { countryId } : {};
  const statesRead =
    getCachedLookupStates(lookups) ??
    statesCollection(db)
      .find({}, { projection: { countryId: 1, gdp: 1, population: 1, workingAgePopulation: 1 } })
      .toArray();
  const projectPaymentsRead = loadProjectPayments(
    db,
    input.turn,
    new Map(lookups.corporations.map((c) => [sectorIdHex(c._id), String(c.countryId ?? "")]))
  );
  projectPaymentsRead.catch(() => {});
  const overheadByCountry = new Map<string, number>();
  const pricingPolicies = lookups.corporations.some(
    (c) =>
      c.internalSupplyPolicy?.transferPricing && c.internalSupplyPolicy.transferPricing !== "free"
  )
    ? resolveSupplyPolicies(
        lookups.corporations.map((c) => ({
          id: c._id.toString(),
          totalShares: c.totalShares,
          holders: (c.shareholders ?? []).map((h) => ({
            corporationId: h.corporationId?.toString(),
            shares: h.shares,
          })),
          policy: c.internalSupplyPolicy,
        }))
      )
    : null;
  const base = eraScaledBasePrices(lookups.eraUnitScale);
  const worldRefCache = new Map<CommodityType, number | null>();
  const countryRefCache = new Map<string, Map<CommodityType, number | null>>();
  const stateRefCache = new Map<string, Map<CommodityType, number | null>>();
  const clearingRefOn = (env.clearingReferenceStage ?? 0) >= 1;
  const refPrice = (
    commodity: CommodityType,
    stateId: string,
    countryId?: string
  ): number | null => {
    const stateScoped = isStateScopedCommodity(commodity);
    if (!stateScoped) {
      const carried = carry?.references[commodity];
      if (carried != null && Number.isFinite(carried) && carried > 0) return carried;
      if (!countryId) {
        const hit = worldRefCache.get(commodity);
        if (hit !== undefined) return hit;
      } else {
        const hit = countryRefCache.get(countryId)?.get(commodity);
        if (hit !== undefined) return hit;
      }
    } else if (stateId && !countryId) {
      const hit = stateRefCache.get(stateId)?.get(commodity);
      if (hit !== undefined) return hit;
    }
    const stateRatio =
      stateId && stateScoped
        ? lookups.statePriceRatioByState?.get(stateId)?.get(commodity)
        : undefined;
    const countryRatio = countryId
      ? lookups.reachablePriceRatioByCountry?.get(countryId)?.get(commodity)
      : undefined;
    const p =
      base[commodity] *
      (stateRatio ?? countryRatio ?? lookups.priceRatioByCommodity.get(commodity) ?? 1);
    let out: number | null = null;
    if (Number.isFinite(p) && p > 0) {
      const cleared = clearingRefOn ? env.lastClearingPriceByCommodity?.get(commodity) : undefined;
      out =
        cleared != null && Number.isFinite(cleared) && cleared > p ? Math.min(cleared, p * 3) : p;
    }
    if (!stateScoped) {
      if (!countryId) worldRefCache.set(commodity, out);
      else {
        let m = countryRefCache.get(countryId);
        if (!m) countryRefCache.set(countryId, (m = new Map()));
        m.set(commodity, out);
      }
    } else if (stateId && !countryId) {
      let m = stateRefCache.get(stateId);
      if (!m) stateRefCache.set(stateId, (m = new Map()));
      m.set(commodity, out);
    }
    return out;
  };
  const bookRefPrice = (c: string, book: string) => {
    const { stateId, countryId } = parseBookLocation(book);
    return refPrice(c as CommodityType, stateId, countryId);
  };

  // 1. Prepare every producing plant, opening from last shadow turn's stock and receipt.
  const producers: ShadowProducer[] = [];
  const plannedFreightByCountry = new Map<string, number>();
  const dispatchableDepots: { plan: ProductionPlan; countryId: string; gap: number }[] = [];
  let skipped = 0;
  const cashByCorp = new Map<string, number>();
  const newCompanyCash = { total: 0 };
  const householdWallets = new Map<
    string,
    { accountId: string; stateId: string; countryId: string }
  >();
  const wageBillByWallet = new Map<string, number>();
  const activePlantVaByState = new Map<string, number>();
  const extractionCeilingBySector = new Map<string, { utilization: number; weight: number }>();
  const activeConsumerOutputByState = new Map<string, number>();
  const spendingPowerPlants = new Map<string, SpendingPowerPlant[]>();
  const planCountry = new Map<string, string>();
  const planSector = new Map<string, string>();
  const householdForPayee = new Map<string, string>();
  const firstWalletByCorp = new Map<string, { sectorId: string; wallet: string }>();
  const legacyRevenueByCountry = new Map<string, number>();
  const ownerKindByCompany = new Map<string, ProfitOwnerKind>();
  const skipReasons: Record<string, number> = {};
  const oversupplyLast = new Map<string, { offered: number; taken: number; healthy: string[] }>();
  const oversupplyPlans: ProductionPlan[] = [];
  const skippedSectors: { sectorId: string; reason: string }[] = [];
  const hostRateByCurrency = legacyBySectorId.size ? new Map<CurrencyCode, number>() : null;
  const buildingSectors: BuildingSector[] = [];
  const materialCapexSectors: ReturnType<typeof toMaterialCapexSectorInput>[] = [];
  const carryPlants = carry?.plants;
  const freightGapsByCountry = input.freightGapsByCountry;
  const exchangeRatesByCurrency = lookups.exchangeRatesByCurrency;
  const turn = input.turn;
  const openingTurnsBySector = env.producerOpeningTurnsBySector;
  const producerOpeningTurn = env.producerOpeningTurn;
  const conglomerateScopeByCorpId = lookups.conglomerateScopeByCorpId;
  const stateOwnershipConc = lookups.stateOwnershipConcentrationByCountry;
  const corpYearSet = env.currentYear != null;
  for (const corp of lookups.corporations) {
    const corpId = sectorIdHex(corp._id);
    const corpCountryId = String(corp.countryId ?? "");
    const corpStateOwned = isStateOwned(corp);
    const corpOwnerKind: ProfitOwnerKind = corpStateOwned
      ? "state"
      : corp.ceoType === "npp"
        ? "ai"
        : "player";
    const corpFacts = {
      stateOwned: corpStateOwned,
      scopeMultiplier: !corpStateOwned
        ? (conglomerateScopeByCorpId?.get(corpId)?.runningCostMultiplier ?? 1)
        : 1,
      soeConcentration: corpStateOwned
        ? (stateOwnershipConc?.get(corp.countryOwnerId ?? "") ?? 0)
        : 0,
    };
    const internalSupplyPolicy = pricingPolicies?.get(corpId)?.policy;
    let corpCashSeen = false;
    for (const sector of lookups.sectorsByCorp.get(corpId) ?? []) {
      const sectorCountry = sector.countryId ? String(sector.countryId) : corpCountryId;
      const sectorId = sectorIdHex(sector._id);
      const stateId = sector.stateId;
      const sectorType = sector.sectorType;
      if (sector.buildQueue?.length) {
        buildingSectors.push({
          countryId: sectorCountry,
          stateId: String(stateId ?? ""),
          sectorType,
          buildQueue: sector.buildQueue,
        });
        materialCapexSectors.push(
          toMaterialCapexSectorInput({ sectorId, corpId, countryId: sectorCountry, sector })
        );
      }
      try {
        const openedSector = shadowOpeningSector(sector, worldEpoch, turn, carryPlants?.[sectorId]);
        const openingTurn = openingTurnsBySector?.get(sectorId) ?? producerOpeningTurn ?? turn - 1;
        const {
          prepared,
          walletScopes: scopes,
          headcount,
          activeValueAddedAnchor,
          extractionCeilingFactor,
          techLaborCostMultiplier,
          hostCurrency,
        } = prepareProducerPhysicalSector({
          worldEpoch,
          env,
          corporation: corp,
          corpId,
          internalSupplyPolicy,
          sector: openedSector,
          sectorId,
          sharedCache,
          inputPriceHeadroom: PRICE_HEADROOM,
          basePrices: base,
          resolvedTechEffects: corpYearSet ? techEffectsFor(corp, openedSector) : undefined,
          scratch: physicalScratch,
          wagesEnabledLabour,
          countryBook: true,
          openingTurn,
          corpFacts,
        });
        const plan = prepared.plan;
        if (extractionCeilingFactor !== undefined)
          extractionCeilingBySector.set(sectorId, {
            utilization: extractionCeilingFactor,
            weight: activeValueAddedAnchor,
          });
        const freightGap = freightGapsByCountry?.get(sectorCountry);
        if (freightGap && sectorType === "logistics" && sector.strategyId === "freight_only") {
          const output = plan.outputs.find((row) => row.commodity === "freight");
          const freightUnits =
            plan.capacityUnits *
            plan.activeFraction *
            plan.outputMultiplier *
            (output?.unitsPerOutput ?? 0);
          const otherProduction = plan.outputs.some(
            (row) => row.commodity !== "freight" && row.unitsPerOutput > 0
          );
          if (freightUnits > 0 && !otherProduction) {
            plannedFreightByCountry.set(
              sectorCountry,
              (plannedFreightByCountry.get(sectorCountry) ?? 0) + freightUnits
            );
            dispatchableDepots.push({ plan, countryId: sectorCountry, gap: freightGap });
          }
        }
        preparedSectors.push(prepared);
        const overhead = siteOverheadPerTurn(
          openedSector.plantsPnl,
          openingTurn,
          exchangeRatesByCurrency.get(hostCurrency)
        );
        if (overhead > 0)
          overheadByCountry.set(
            sectorCountry,
            (overheadByCountry.get(sectorCountry) ?? 0) + overhead
          );
        const settled = openedSector.producerSettlement;
        if (settled && settled.worldEpoch === worldEpoch && settled.turn === openingTurn)
          for (const line of settled.products ?? []) {
            const offered = Math.max(0, line.offeredUnits ?? 0);
            const taken =
              Math.max(0, line.soldUnits ?? 0) + Math.max(0, line.internalDeliveredUnits ?? 0);
            let t = oversupplyLast.get(line.commodity);
            if (!t) {
              t = { offered: 0, taken: 0, healthy: [] };
              oversupplyLast.set(line.commodity, t);
            }
            if (offered > 0 && taken / offered >= 0.8) t.healthy.push(plan.id);
            t.offered += offered;
            t.taken += taken;
          }
        for (let i = 0; i < plan.outputs.length; i++)
          if (plan.outputs[i].unitsPerOutput > 0) {
            oversupplyPlans.push(plan);
            break;
          }
        headcountBySectorId.set(sectorId, {
          desiredWorkers: headcount.desiredWorkers,
          workers: headcount.workers,
        });
        // A plant's two recipients have the same location and currency.
        // The household identity therefore identifies the pair. Keep the
        // original order on first sight, even if a later site check fails.
        if (!seenWalletScopes.has(plan.labourRecipientAccountId)) {
          seenWalletScopes.add(plan.labourRecipientAccountId);
          for (let i = 0; i < scopes.length; i++) walletScopes.push(scopes[i]);
        }
        {
          const plant = {
            stateId,
            workers: headcount.workers,
            wageMultiplier: clampWageLevel(sector.wageLevel ?? 1) * techLaborCostMultiplier,
          };
          const list = spendingPowerPlants.get(stateId);
          if (list) list.push(plant);
          else spendingPowerPlants.set(stateId, [plant]);
        }
        // Legacy plantsPnl is daily and in the sector host's currency; the
        // shadow is per turn in anchor units, so convert before comparing.
        const legacyLocal = hostRateByCurrency ? legacyBySectorId.get(sectorId) : undefined;
        let legacy = null;
        if (hostRateByCurrency && legacyLocal) {
          let rate = hostRateByCurrency.get(hostCurrency);
          if (rate === undefined) {
            rate = exchangeRatesByCurrency.get(hostCurrency) ?? 0;
            hostRateByCurrency.set(hostCurrency, rate);
          }
          if (rate > 0)
            legacy = {
              revenue: legacyLocal.revenue / rate / TURNS_PER_DAY,
              profit: legacyLocal.profit / rate / TURNS_PER_DAY,
            };
        }
        producers.push({ plan, sectorType, legacy });
        if (legacy)
          legacyRevenueByCountry.set(
            sectorCountry,
            (legacyRevenueByCountry.get(sectorCountry) ?? 0) + Math.max(0, legacy.revenue)
          );
        if (!corpCashSeen) {
          corpCashSeen = true;
          const carried = carry?.accounts[plan.accountId];
          if (carried != null) cashByCorp.set(plan.accountId, carried);
          else {
            const rate = exchangeRatesByCurrency.get((corp.liquidCurrencyCode ?? "USD") as never);
            const live = rate && rate > 0 ? Math.max(0, (corp.liquidCapital ?? 0) / rate) : 0;
            cashByCorp.set(plan.accountId, live);
            newCompanyCash.total += live;
          }
          ownerKindByCompany.set(plan.accountId, corpOwnerKind);
        }
        planCountry.set(plan.id, sectorCountry);
        planSector.set(plan.id, sectorId);
        if (!householdWallets.has(plan.labourRecipientAccountId) || stateId == null)
          householdWallets.set(plan.labourRecipientAccountId, {
            accountId: plan.labourRecipientAccountId,
            stateId,
            countryId: sectorCountry,
          });
        wageBillByWallet.set(
          plan.labourRecipientAccountId,
          (wageBillByWallet.get(plan.labourRecipientAccountId) ?? 0) + plan.labourCost
        );
        activePlantVaByState.set(
          stateId,
          (activePlantVaByState.get(stateId) ?? 0) + activeValueAddedAnchor
        );
        // Track full-run consumer-goods output value per state for the residual
        // external national consumer buyer cap (consumer goods only).
        const consumerRunUnits = plan.capacityUnits * plan.activeFraction * plan.outputMultiplier;
        if (consumerRunUnits > 0) {
          let consumerOutAnchor = 0;
          const outputs = plan.outputs;
          for (let i = 0; i < outputs.length; i++) {
            const outRow = outputs[i];
            if (outRow.unitsPerOutput <= 0) continue;
            if (!((CONSUMER_ECONOMY_BASKET[outRow.commodity as CommodityType] ?? 0) > 0)) continue;
            const units = consumerRunUnits * outRow.unitsPerOutput;
            const px =
              outRow.referenceUnitPrice > 0
                ? outRow.referenceUnitPrice
                : (refPrice(outRow.commodity as CommodityType, stateId) ?? 0);
            if (px > 0) consumerOutAnchor += units * px;
          }
          if (consumerOutAnchor > 0) {
            activeConsumerOutputByState.set(
              stateId,
              (activeConsumerOutputByState.get(stateId) ?? 0) + consumerOutAnchor
            );
          }
        }
        if (!householdForPayee.has(plan.operatingRecipientAccountId))
          householdForPayee.set(plan.operatingRecipientAccountId, plan.labourRecipientAccountId);
        const first = firstWalletByCorp.get(plan.accountId);
        if (!first || sectorId < first.sectorId)
          firstWalletByCorp.set(plan.accountId, {
            sectorId,
            wallet: plan.labourRecipientAccountId,
          });
      } catch (error) {
        skipped++;
        const reason = error instanceof Error ? error.message : String(error);
        skipReasons[reason] = (skipReasons[reason] ?? 0) + 1;
        skippedSectors.push({ sectorId, reason });
      }
    }
  }

  for (const { plan, countryId, gap } of dispatchableDepots) {
    const planned = plannedFreightByCountry.get(countryId) ?? 0;
    plan.outputMultiplier *= fundedFreightDispatchMultiplier(gap, planned);
  }
  const oversupplyScales = applyOversupplyCut(
    oversupplyPlans,
    oversupplyLast,
    cashByCorp,
    input.lastBookPressure
  );
  input.stage?.("demand.plants");
  const states = await statesRead;
  // Households live in every populated state of a country with a budget, not
  // only where a plant pays wages: they get a wallet, and spending power tops it up.
  const budgetCurrencyByCountry = new Map<string, CurrencyCode>();
  for (const b of lookups.federalBudgets) {
    const code = resolveCountryCurrencyCode(b);
    if (code) budgetCurrencyByCountry.set(String(b.countryId), code as CurrencyCode);
  }
  for (const s of states) {
    const countryId = s.countryId ?? "";
    const currency = budgetCurrencyByCountry.get(countryId);
    if (!currency || !((s.population ?? 0) > 0)) continue;
    const scope = {
      kind: "households" as const,
      countryId,
      stateId: String(s._id),
      currency,
    };
    const accountId = producerWalletId(worldEpoch, scope);
    if (householdWallets.has(accountId)) continue;
    householdWallets.set(accountId, { accountId, stateId: scope.stateId, countryId });
    walletScopes.push(scope);
  }
  input.onLocalWalletScopes?.(walletScopes);
  const householdWalletList = Array.from(householdWallets.values());
  // A new run opens household wallets with a few turns of wages.
  let householdSeed = 0;
  const householdOpening = new Map<string, number>();
  const liveWallets = input.liveHouseholdWalletCashByWallet;
  for (const w of householdWalletList) {
    const carried = carry?.accounts[w.accountId];
    const liveCash = carried == null ? liveWallets?.get(w.accountId) : undefined;
    if (carried != null) householdOpening.set(w.accountId, carried);
    else if (liveCash != null) householdOpening.set(w.accountId, liveCash);
    else {
      const seed = HOUSEHOLD_OPENING_TURNS * (wageBillByWallet.get(w.accountId) ?? 0);
      householdOpening.set(w.accountId, seed);
      householdSeed += seed;
    }
  }

  input.stage?.("demand.households");
  // 3. Public buyers: the existing budget outlay times the plant economy's
  //    share of GDP, so only the plant market's slice of a budget is spent here.
  const stateWeightsByCountry = new Map<string, Map<string, number>>();
  const gdpMillionsByCountry = new Map<string, number>();
  for (const s of states)
    if (s.countryId) {
      const m = stateWeightsByCountry.get(s.countryId) ?? new Map<string, number>();
      m.set(String(s._id), Math.max(0, s.gdp ?? 0));
      stateWeightsByCountry.set(s.countryId, m);
      gdpMillionsByCountry.set(
        s.countryId,
        (gdpMillionsByCountry.get(s.countryId) ?? 0) + Math.max(0, s.gdp ?? 0)
      );
    }
  const publicShareByCountry: Record<
    string,
    { valueAdded: number; gdpPerTurn: number; share: number; basis: "shadow" | "legacy" }
  > = {};
  const shareFor = (countryId: string): number => {
    const carried = carry?.valueAddedByCountry[countryId];
    const valueAdded = carried ?? legacyRevenueByCountry.get(countryId) ?? 0;
    const gdpPerTurn =
      (gdpToAnchor(gdpMillionsByCountry.get(countryId) ?? 0, countryId as never, lookups.preset) *
        1_000_000) /
      TURNS_PER_YEAR;
    const share = flooredPlantShare(
      plantEconomyShare(valueAdded, gdpPerTurn),
      input.env.demandFloorStage
    );
    publicShareByCountry[countryId] = {
      valueAdded,
      gdpPerTurn,
      share,
      basis: carried != null ? "shadow" : "legacy",
    };
    return share;
  };
  const consumerOverlay =
    consumerShare > 0 || stateBudgetsOn || floatIncomeOn || externalConsumerOn
      ? buildConsumerEconomyOverlay({
          consumerShare,
          enableStateBudgets: stateBudgetsOn,
          enableFloatIncome: floatIncomeOn,
          enableExternalConsumer: externalConsumerOn,
          enableBankDeposits: bankDepositsOn,
          enableIncomeTiers: incomeTiersOn,
          lookups,
          states,
          householdWallets,
          activePlantVaByState,
          activeConsumerOutputByState,
          openingCaptureByCountry: input.openingShareByCountry,
          equityPools: input.equityPools,
          bondPools: input.bondPools,
          priorEquityDividendsInByCurrency: input.priorEquityDividendsInByCurrency,
          priorBondCouponsInByCurrency: input.priorBondCouponsInByCurrency,
          priorHouseholdBankDepositByState: input.priorHouseholdBankDepositByState,
          centralBankExternalBroadMoneyByCountry: input.centralBankExternalBroadMoneyByCountry,
          skipTieredPlanning: true,
          wideEconomyAccountId,
          referencePrice: refPrice,
        })
      : null;
  const activeBasket = extractionRebalance.householdBasket;
  const demandScaleRampPlan = evaluateDemandScaleRampForTurn({
    turn: input.turn,
    env,
    lookups,
    states,
    activePlantVaByState,
    extractionCeilingBySector,
    householdWallets,
    householdOpening,
    wageBillByWallet,
    ownerKindByCompany,
    cashByCorp,
    firstWalletByCorp,
    consumerOverlay,
    stateBudgetsOn,
    ...input.demandScaleRampContext,
  });
  const effectivePublicPlantShareByCountry = new Map<string, number>();
  const budgetCountries = new Set<string>();
  const priceIndexByCountry = new Map<string, number>();
  const localPerAnchorByCountry = new Map<string, number>();
  const transferBudgets: { countryId: string; byCategory: Record<string, number> }[] = [];
  const publicFundingInputs = lookups.federalBudgets.map((b) => {
    const countryId = String(b.countryId);
    budgetCountries.add(countryId);
    priceIndexByCountry.set(countryId, resolvePriceIndex(b.priceIndex));
    const code = resolveCountryCurrencyCode(b);
    const observedRate = code ? lookups.exchangeRatesByCurrency.get(code) : undefined;
    if (observedRate != null && Number.isFinite(observedRate) && observedRate > 0)
      localPerAnchorByCountry.set(countryId, observedRate);
    const rate = observedRate || 1;
    const plantShare = resolveRampPlantShare(
      demandScaleRampPlan,
      countryId,
      shareFor(countryId),
      consumerOverlay?.effectiveShareByCountry.get(countryId)
    );
    effectivePublicPlantShareByCountry.set(countryId, plantShare);
    const byCategory: Record<string, number> = {};
    const rawCat = b.spending?.byCategory;
    if (rawCat) for (const k in rawCat) byCategory[k] = (rawCat[k] as number) / rate;
    transferBudgets.push({ countryId, byCategory });
    return {
      countryId,
      byCategory,
      plannedEconomy: isPlannedEconomy(countryId, lookups.eraYear ?? null, false),
      stateWeights: stateWeightsByCountry.get(countryId) ?? new Map(),
      plantShare,
    };
  });
  const baseFunding = publicBuyerFunding(
    publicFundingInputs,
    TURNS_PER_YEAR,
    extractionRebalance.governmentRows
  );
  for (const f of baseFunding)
    for (const l of f.lines) {
      if (!l.stateId && l.book.startsWith("state:")) l.stateId = l.book.slice("state:".length);
      l.book = shadowBook(l.book, l.commodity, f.countryId);
    }
  const publicTransitOverlay = publicTransitOn
    ? await loadPublicTransitOverlay(db, {
        worldEpoch: input.worldEpoch,
        turn: input.turn,
        funding: baseFunding,
        lookups,
        states,
        plantShareByCountry: effectivePublicPlantShareByCountry,
        basket: activeBasket,
        prefetched: input.publicTransitReads,
      })
    : null;
  const statePublicBudgets = publicTransitOverlay?.statePublicBudgets ?? null;
  const mobilityFunding = publicTransitOverlay ? publicTransitOverlay.funding : baseFunding;
  const stateTransportFunding = publicTransitOverlay?.stateTransportFunding ?? [];
  const funding = consumerOverlay
    ? mergePublicFundingLines(mobilityFunding, consumerOverlay.healthcarePublicLinesByCountry)
    : mobilityFunding;
  // Carry-forward: money a short line left unspent last turn joins that line's
  // budget (the wallet already holds it). Fresh outlay stays what is minted.
  const publicFreshByCountry = new Map(
    funding.map((f) => [
      f.countryId,
      new Map(f.lines.map((l) => [carryLineKey(l.commodity, l.book, l.stateId), l.amountLocal])),
    ])
  );
  const publicCarriedIn = new Map<string, number>();
  // Keep the unreleased carry alongside this turn's unspent balance.
  const publicCarryHeld = new Map<string, LineCarry>();
  const carriedFunding = funding.map((f) => {
    const carryIn = input.publicCarryIn?.get(f.countryId);
    if (!carryIn) return f;
    let lines: typeof f.lines;
    if (input.env.publicCarryRelease) {
      const released = releaseCarriedLines(f.lines, carryIn);
      lines = released.lines;
      if (Object.keys(released.held).length > 0) publicCarryHeld.set(f.countryId, released.held);
    } else {
      lines = withCarriedLines(f.lines, carryIn);
    }
    const added =
      lines.reduce((s, l) => s + l.amountLocal, 0) - f.lines.reduce((s, l) => s + l.amountLocal, 0);
    if (added > 0) publicCarriedIn.set(f.countryId, added);
    return { ...f, lines };
  });
  const publicFunding = funding.reduce((s, f) => s + f.fundingLocal, 0);
  // Transfer lines of the same budgets (social security, welfare, pensions)
  // are household income; the treasury deducts them already.
  const currentShares = new Map<string, number>();
  for (const id in publicShareByCountry) {
    const s = publicShareByCountry[id].share;
    currentShares.set(
      id,
      demandScaleRampPlan?.active
        ? Math.max(s, demandScaleRampPlan.plantShareByCountry.get(id) ?? 0)
        : s
    );
  }
  let transferShares: ReadonlyMap<string, number> = currentShares;
  let householdSource: {
    floorAnchor: number;
    plannedIncomeAnchor: number;
    topUpAnchor: number;
    shortfallAnchor: number;
    currentShares: Record<string, number>;
  } | null = null;
  const incomeFloor = input.householdIncomeFloor ?? 0;
  if (incomeFloor > 0) {
    const held = heldShares(currentShares, input.openingShareByCountry);
    const heldOnes = new Map<string, number>();
    for (const id of held.keys()) heldOnes.set(id, 1);
    const lineAnchorByCountry = new Map<string, number>();
    for (const t of householdTransferFunding(
      transferBudgets,
      householdWalletList,
      stateWeightsByCountry,
      heldOnes,
      TURNS_PER_YEAR
    ))
      lineAnchorByCountry.set(t.countryId, (lineAnchorByCountry.get(t.countryId) ?? 0) + t.amount);
    let plannedIncomeAnchor = 0;
    for (let i = 0; i < preparedSectors.length; i++) {
      const p = preparedSectors[i].plan;
      plannedIncomeAnchor += (p.labourCost ?? 0) + (p.otherOperatingCost ?? 0);
    }
    const floored = incomeFloorShares({
      shares: held,
      lineAnchorByCountry,
      plannedIncomeAnchor,
      floorAnchor: incomeFloor,
    });
    transferShares = floored.shares;
    householdSource = {
      floorAnchor: incomeFloor,
      plannedIncomeAnchor,
      topUpAnchor: floored.topUpAnchor,
      shortfallAnchor: floored.shortfallAnchor,
      currentShares: Object.fromEntries(currentShares),
    };
  }
  const federalHouseholdTransfers = householdTransferFunding(
    transferBudgets,
    householdWalletList,
    stateWeightsByCountry,
    transferShares,
    TURNS_PER_YEAR,
    stateBudgetsOn ? EXPANDED_HOUSEHOLD_TRANSFER_CATEGORIES : undefined
  );
  for (const t of federalHouseholdTransfers)
    householdOpening.set(t.walletId, (householdOpening.get(t.walletId) ?? 0) + t.amount);
  const householdIncome = new Map(wageBillByWallet);
  for (const t of federalHouseholdTransfers)
    householdIncome.set(t.walletId, (householdIncome.get(t.walletId) ?? 0) + t.amount);
  let newHouseholdIncomeRows: ReturnType<typeof newHouseholdIncome> = [];
  if (newHouseholdIncomeOn(input.env)) {
    const realGdpGrowthByCountry = new Map<string, number>();
    const inflationRateByCountry = new Map<string, number>();
    const targetInflationByCountry = new Map<string, number>();
    const targetYear = input.env.currentYear ?? lookups.eraYear ?? null;
    for (const b of lookups.federalBudgets) {
      const cid = String(b.countryId);
      const ef = (b as { economicFactors?: { gdpGrowth?: number; inflationRate?: number } })
        .economicFactors;
      if (typeof ef?.gdpGrowth === "number") realGdpGrowthByCountry.set(cid, ef.gdpGrowth);
      if (typeof ef?.inflationRate === "number") inflationRateByCountry.set(cid, ef.inflationRate);
      targetInflationByCountry.set(cid, getInflationTarget(cid as CountryId, targetYear));
    }
    newHouseholdIncomeRows = newHouseholdIncome({
      wallets: householdWalletList,
      incomeByWallet: householdIncome,
      realGdpGrowthByCountry,
      inflationRateByCountry,
      targetInflationByCountry,
    });
  }
  for (const r of newHouseholdIncomeRows)
    householdIncome.set(r.walletId, (householdIncome.get(r.walletId) ?? 0) + r.amount);
  const rampSpending = applyHouseholdSpendingPowerAndRamp({
    turn: input.turn,
    env: input.env,
    plan: demandScaleRampPlan,
    lookups,
    states,
    budgetCurrencyByCountry,
    householdWallets,
    spendingPowerPlants,
    householdIncome,
    newHouseholdIncomeRows,
    availableBroadMoneyAnchorByCountry: input.centralBankExternalBroadMoneyByCountry,
    householdOpening,
  });
  const demandCurve = buildHouseholdDemandCurveInput(
    input.env.demandCurve,
    lookups,
    householdWallets
  );
  const runHouseholdFlows = (
    opening: Map<string, number>,
    newIncome: ReadonlyMap<string, number>,
    broadMoney?: ReadonlyMap<string, number>,
    extraTransfers?: readonly { walletId: string; countryId: string; amount: number }[]
  ) =>
    applyConsumerEconomyHouseholdFlows({
      enableBankDeposits: bankDepositsOn,
      enableIncomeTiers: incomeTiersOn,
      wholeUnits: wholeUnitsOn,
      priceHeadroom: PRICE_HEADROOM,
      useDemandCurve: Boolean(demandCurve),
      incomeIndexByState: demandCurve?.incomeIndexByState,
      tagCountry,
      basket: activeBasket,
      mobilityWeightsByState: publicTransitOverlay?.householdWeightsByState,
      consumerOverlay,
      federalHouseholdTransfers: extraTransfers?.length
        ? [...federalHouseholdTransfers, ...extraTransfers]
        : federalHouseholdTransfers,
      newIncomeByWallet: newIncome,
      householdOpening: opening,
      lookups,
      householdWallets,
      wageBillByWallet,
      priorHouseholdBankDepositByState: input.priorHouseholdBankDepositByState,
      centralBankExternalBroadMoneyByCountry: broadMoney,
      refPrice,
    });
  let preFlowOpening = new Map(householdOpening);
  let activeNewIncome: ReadonlyMap<string, number> = rampSpending.newIncomeByWallet;
  let activeBroadMoney: ReadonlyMap<string, number> | undefined =
    rampSpending.remainingBroadMoneyByCountry;
  const householdFlows = runHouseholdFlows(
    householdOpening,
    rampSpending.newIncomeByWallet,
    rampSpending.remainingBroadMoneyByCountry
  );
  const { tieredHouseholdSpecs } = householdFlows;
  // Construction work on outstanding build orders, bought from producers.
  const { investmentFunding, investmentFundingTotal, materialCapexTurn } =
    buildTurnInvestmentFunding({
      buildingSectors,
      materialCapexSectors,
      corporations: lookups.corporations,
      overheadByCountry,
      projectPayments: await projectPaymentsRead,
      turn: input.turn,
      fallbackBasket: extractionRebalance.capitalGoodsBasket,
      budgetCountries,
      shadowBook,
      bookRefPrice,
    });

  // The wider economy grows with real GDP from a fixed market baseline.
  const backgroundCountries = new Set((input.backgroundEconomies ?? []).map((e) => e.countryId));
  const wideOn = (input.env.wideEconomyStage ?? 0) >= 1;
  const wideStates = wideOn
    ? states.flatMap((s) => {
        const countryId = s.countryId ?? "";
        if (!budgetCountries.has(countryId) || backgroundCountries.has(countryId)) return [];
        if (!stateWeightsByCountry.has(countryId)) return [];
        const realGdp = toRealOutput(Math.max(0, s.gdp ?? 0), priceIndexByCountry.get(countryId));
        const rate = localPerAnchorByCountry.get(countryId);
        return [
          {
            stateId: String(s._id),
            countryId,
            realGdp,
            ...(rate ? { anchorGdp: realGdp / rate } : {}),
          },
        ];
      })
    : [];
  const wideEconomyBaselineCreated =
    wideOn && !input.wideEconomyBaseline && (input.wideEconomyBaselineTurns?.length ?? 0) > 0
      ? buildWideEconomyBaseline({ turns: input.wideEconomyBaselineTurns!, states: wideStates })
      : null;
  // A stored baseline from before the anchor-currency split gets its weights
  // now, at this turn's rates; the turn stores them so they never move again.
  const backfilledWeights =
    wideOn && input.wideEconomyBaseline && !input.wideEconomyBaseline.weight
      ? buildWideEconomyWeights(
          input.wideEconomyBaseline.realGdp,
          input.wideEconomyBaseline.countryOfState,
          (c) => localPerAnchorByCountry.get(c)
        )
      : null;
  // No rates, no weights: keep the stored split rather than zeroing every line.
  const wideEconomyBaselineWeights =
    backfilledWeights && Object.keys(backfilledWeights).length > 0 ? backfilledWeights : null;
  const wideBaseline =
    input.wideEconomyBaseline && wideEconomyBaselineWeights
      ? { ...input.wideEconomyBaseline, weight: wideEconomyBaselineWeights }
      : (input.wideEconomyBaseline ?? wideEconomyBaselineCreated);
  const wideLineInput = wideBaseline
    ? {
        baseline: wideBaseline,
        realGdpNow: new Map(wideStates.map((s) => [s.stateId, s.realGdp])),
        accountId: wideEconomyAccountId,
        referencePrice: (c: string, stateId: string) => refPrice(c as CommodityType, stateId),
        isStateScoped: (c: string) => isStateScopedCommodity(c as CommodityType),
        mapBook: shadowBook,
      }
    : null;
  // Persistent oversupply increases buying in the after-market pass.
  const wideSurplusBoost =
    (input.env.wideEconomySurplusStage ?? 1) >= 1
      ? wideEconomySurplusBoost(input.wideEconomySurplusHistory ?? [])
      : new Map<string, number>();
  const legacyWideEconomyOrders =
    wideOn && wideLineInput
      ? wideEconomyBoostedOrders(buildWideEconomyOrders(wideLineInput), wideSurplusBoost, laneKeyOf)
      : [];
  const blendedWideEconomyOrders = blendConsumerWideEconomyOrders(
    externalConsumerOn,
    consumerShare > 0 ? consumerShare : 1,
    legacyWideEconomyOrders,
    consumerOverlay?.externalConsumerOrders ?? []
  );
  const wideEconomyOrders = demandScaleRampPlan?.active
    ? scaleWideEconomyOrdersByCountry(
        blendedWideEconomyOrders,
        demandScaleRampPlan.wideEconomyFactorByCountry
      )
    : blendedWideEconomyOrders;
  // A persistently short lane gets a bigger seller, residual only as ever.
  const wideBoost = buildWideEconomyShortageBoost(input.wideEconomyShortageHistory ?? []);
  const wideEconomyOffers = wideOn && wideLineInput ? buildWideEconomyOffers(wideLineInput) : [];
  const wideEconomyBoostOffers =
    wideEconomyOffers.length > 0
      ? buildWideEconomyBoostOffers(wideEconomyOffers, wideBoost, laneKeyOf)
      : [];

  input.stage?.("demand.public");
  // 4. Accounts: company cash, households, funded public buyers, payees (empty at open).
  const roles: ShadowAccountRole[] = [];
  const accounts: MarketAccount[] = [];
  for (const [id, cash] of cashByCorp) {
    accounts.push({ id, cash });
    roles.push({ id, kind: "company", countryId: "" });
  }
  for (const w of householdWallets.values()) {
    accounts.push({ id: w.accountId, cash: householdOpening.get(w.accountId) ?? 0 });
    roles.push({ id: w.accountId, kind: "household", countryId: w.countryId });
  }
  for (const f of funding) {
    // The live funded turn rebuilds opening cash from the database wallets, so
    // the carry is already in the wallet there; this figure only seeds the
    // shadow. Do not make it authoritative without removing the carry from the wallet.
    accounts.push({
      id: publicAccountId(f.countryId),
      cash: f.fundingLocal + (publicCarriedIn.get(f.countryId) ?? 0),
    });
    roles.push({ id: publicAccountId(f.countryId), kind: "public", countryId: f.countryId });
  }
  for (const s of stateTransportFunding) {
    const id = statePublicAccountId(s.countryId, s.stateId);
    accounts.push({ id, cash: s.fundingAnchor });
    roles.push({ id, kind: "public", countryId: s.countryId });
  }
  // Construction buyers close like public buyers: unspent work returns to its sink.
  for (const f of investmentFunding) {
    accounts.push({ id: investmentAccountId(f.countryId), cash: f.fundingLocal });
    roles.push({ id: investmentAccountId(f.countryId), kind: "public", countryId: f.countryId });
  }
  for (const id of householdForPayee.keys())
    if (!householdWallets.has(id)) {
      accounts.push({ id, cash: 0 });
      roles.push({ id, kind: "operatingPayee", countryId: "" });
    }
  const openingById = new Map<string, number>();
  for (let i = 0; i < accounts.length; i++) openingById.set(accounts[i].id, accounts[i].cash);

  input.stage?.("demand.accounts");
  // 5. Orders and trade routes: world-book buyers only reach sellers in their
  //    own country or on routes the live trade matrix leaves open.
  const walletCountry = new Map<string, string>();
  for (let i = 0; i < householdWalletList.length; i++)
    walletCountry.set(householdWalletList[i].accountId, householdWalletList[i].countryId);
  const useTieredHouseholds = (bankDepositsOn || incomeTiersOn) && tieredHouseholdSpecs.length > 0;
  const householdSpecs = useTieredHouseholds
    ? tieredHouseholdSpecs
    : buildStandardHouseholdSpecs({
        wallets: householdWalletList,
        walletCountry,
        lookups,
        privateHealthcareAccessByState: consumerOverlay?.privateHealthcareAccessByState,
        mobilityWeightsByState: publicTransitOverlay?.householdWeightsByState,
        activeBasket: consumerShare > 0 ? activeBasket : undefined,
        demandCurve,
        tagCountry,
        wholeUnits: wholeUnitsOn,
        refPrice,
        priceHeadroom: PRICE_HEADROOM,
      });
  const buyerHeadroom =
    (env.fundedBookStage ?? 0) >= 1 ? FUNDED_BUYER_PRICE_HEADROOM : PRICE_HEADROOM;
  const householdsWithCeiling = withHouseholdBidCeiling(
    householdSpecs,
    buyerHeadroom / PRICE_HEADROOM
  );
  const households = publicTransitOn
    ? householdsWithCeiling.map((h) => ({ ...h, stateFirstAfterHigherPriority: true }))
    : householdsWithCeiling;
  const publicBuyerOrders = publicOrders(
    carriedFunding.map((f) => ({
      accountId: publicAccountId(f.countryId),
      ...tagCountry(f.countryId),
      lines: f.lines,
    })),
    bookRefPrice,
    buyerHeadroom
  );
  const statePublicBuyerOrders = buildStatePublicBuyerOrders({
    stateTransportFunding,
    statePublicAccountId,
    tagCountry,
    referencePrice: refPrice,
    priceHeadroom: buyerHeadroom,
  });
  const investmentBuyerOrders = publicOrders(
    investmentFunding.map((f) => ({
      accountId: investmentAccountId(f.countryId),
      ...tagCountry(f.countryId),
      lines: f.lines,
    })),
    bookRefPrice,
    buyerHeadroom
  );
  // Public and construction buyers clear their own country's sellers first (publicHomeFirstRules).
  // Consumer-basket goods skip home-first when fair share is active so governments share domestic
  // supply pro rata with households instead of clearing ahead of them.
  const homeFirstExclude = publicFairShareOn(env.publicFairShareStage)
    ? HOUSEHOLD_SHARED_COMMODITIES
    : undefined;
  if (publicHomeFirstOn(env.publicHomeFirstStage)) {
    markHomeCountryFirst(publicBuyerOrders, homeFirstExclude);
    markHomeCountryFirst(statePublicBuyerOrders, homeFirstExclude);
    markHomeCountryFirst(investmentBuyerOrders, homeFirstExclude);
  }
  // What is left on the world book is shared pro rata (publicFairShareRules).
  if (publicFairShareOn(env.publicFairShareStage)) {
    markPublicFairShare(publicBuyerOrders);
    markPublicFairShare(statePublicBuyerOrders);
    markPublicFairShare(investmentBuyerOrders);
  }
  // Corporate advertising from funded marketing budgets, paid from the
  // corporation's own account (only corporations with plants hold one).
  const corpCountry = new Map<string, string>();
  const marketingBudgets = lookups.corporations.flatMap((corp) => {
    const id = sectorIdHex(corp._id);
    const cash = cashByCorp.get(id);
    if (cash == null || !((corp.marketingBudget ?? 0) > 0)) return [];
    corpCountry.set(id, String(corp.countryId ?? ""));
    const rate = lookups.exchangeRatesByCurrency.get((corp.liquidCurrencyCode ?? "USD") as never);
    return [
      {
        accountId: id,
        dailyBudgetAnchor: readCorpEconomicAnchor(
          corp.marketingBudget ?? 0,
          corp.liquidCurrencyCode,
          rate ?? 1
        ),
        cashAnchor: cash,
      },
    ];
  });
  const marketingOrders = publicOrders(
    marketingBuyerLines(marketingBudgets, TURNS_PER_DAY).map((b) => ({
      ...b,
      ...tagCountry(corpCountry.get(b.accountId)),
    })),
    (c) => refPrice(c as CommodityType, ""),
    buyerHeadroom
  ).map((o) => ({ ...o, id: `marketing:${o.accountId}` }));
  // Use world-book reference prices for background supply and demand.
  const background = backgroundTradeLines({
    economies: input.backgroundEconomies ?? [],
    referencePrice: (c) => refPrice(c as CommodityType, ""),
    priceHeadroom: buyerHeadroom,
    unitsPerTurnDivisor: TURNS_PER_DAY,
  });
  const backgroundOffers = background.offers;
  const backgroundOrders = background.orders;
  // Background buyers share scarce world supply like public buyers; in id order
  // the country code decided who got any (publicFairShareRules).
  if (publicFairShareOn(env.publicFairShareStage)) markPublicFairShare(backgroundOrders);
  const routes = lookups.tradeRoutes;
  const worldRouteOffers = buildWorldRouteOffers(producers, backgroundOffers, planCountry);
  // A background order never buys its own country's offer, so it always names
  // its sellers: every other country's world offer on an open route.
  if (backgroundOrders.length > 0) {
    const eligible = backgroundOrderEligibility(
      backgroundOrders,
      worldRouteOffers,
      routes
        ? (c, from, to) => routes.affinityFor(c as CommodityType, from as never, to as never) > 0
        : null
    );
    for (const o of backgroundOrders) o.eligibleOfferIds = eligible.get(o.id) ?? [];
  }
  let inputRoutes: Map<string, ReadonlyMap<string, readonly string[]>> | undefined;
  const tariffsOn = routes && (env.tariffStage ?? 0) >= 1 && (env.fundedBookStage ?? 0) >= 1;
  const wideBuyerCountries = new Set<string>();
  if (routes) {
    const open = (c: string, from: string, to: string) =>
      routes.affinityFor(c as CommodityType, from as never, to as never) > 0;
    // Reuse the route index across producers and final buyers.
    const listFor = createRouteEligibility(worldRouteOffers, open);
    inputRoutes = new Map();
    for (const { plan } of producers) {
      const country = planCountry.get(plan.id) ?? "";
      let restricted: Map<string, readonly string[]> | undefined;
      for (const { book, commodity } of plan.inputs) {
        if (book !== "world") continue;
        const list = listFor(commodity, country);
        if (list) (restricted ??= new Map()).set(commodity, list);
      }
      if (restricted) inputRoutes.set(plan.id, restricted);
    }
    const restrict = (row: { eligibleOfferIds?: readonly string[] }, list?: readonly string[]) => {
      if (list) row.eligibleOfferIds = list;
    };
    for (const h of households)
      for (const product of h.products)
        if (product.book === "world")
          restrict(
            product as { eligibleOfferIds?: readonly string[] },
            listFor(product.commodity, walletCountry.get(h.accountId) ?? "")
          );
    const publicCountry = new Map<string, string>();
    for (const f of funding) publicCountry.set(publicAccountId(f.countryId), f.countryId);
    for (const o of publicBuyerOrders)
      if (o.book === "world")
        restrict(o, listFor(o.commodity, publicCountry.get(o.accountId) ?? ""));
    const statePublicCountry = new Map<string, string>();
    for (const s of stateTransportFunding)
      statePublicCountry.set(statePublicAccountId(s.countryId, s.stateId), s.countryId);
    for (const o of statePublicBuyerOrders)
      if (o.book === "world")
        restrict(o, listFor(o.commodity, statePublicCountry.get(o.accountId) ?? ""));
    const investmentCountry = new Map<string, string>();
    for (const f of investmentFunding)
      investmentCountry.set(investmentAccountId(f.countryId), f.countryId);
    for (const o of investmentBuyerOrders)
      if (o.book === "world")
        restrict(o, listFor(o.commodity, investmentCountry.get(o.accountId) ?? ""));
    for (const o of marketingOrders)
      restrict(o, listFor(o.commodity, corpCountry.get(o.accountId) ?? ""));
    // Wider-economy buyers exclude background offers from their route lists.
    const backgroundOfferIds = new Set(backgroundOffers.map((o) => o.id));
    const plantOffersByRoute = new Map<string, readonly string[] | undefined>();
    for (const order of wideEconomyOrders) {
      const country = order.countryId ?? "";
      if (tariffsOn && country) wideBuyerCountries.add(country);
      if (order.book !== "world") continue;
      const key = `${order.commodity}|${country}`;
      if (!plantOffersByRoute.has(key))
        plantOffersByRoute.set(
          key,
          listFor(order.commodity, country)?.filter((id) => !backgroundOfferIds.has(id))
        );
      restrict(order, plantOffersByRoute.get(key));
    }
    input.stage?.("demand.routes");
  }
  // Import tariffs: one rate per open route using the funded book's country tags.
  let importTariffs: ImportTariffTable | undefined;
  if (tariffsOn && routes) {
    const sellerCountriesByCommodity = new Map<string, Set<string>>();
    for (const o of worldRouteOffers) {
      const set = sellerCountriesByCommodity.get(o.commodity) ?? new Set<string>();
      set.add(o.sellerCountry);
      sellerCountriesByCommodity.set(o.commodity, set);
    }
    const buyerCountries = new Set<string>();
    for (const c of planCountry.values()) buyerCountries.add(c);
    for (const c of walletCountry.values()) buyerCountries.add(c);
    for (const f of funding) buyerCountries.add(f.countryId);
    for (const s of stateTransportFunding) buyerCountries.add(s.countryId);
    for (const f of investmentFunding) buyerCountries.add(f.countryId);
    for (const c of wideBuyerCountries) buyerCountries.add(c);
    for (const o of backgroundOffers) if (o.countryId) buyerCountries.add(o.countryId);
    for (const o of backgroundOrders) if (o.countryId) buyerCountries.add(o.countryId);
    importTariffs = importTariffTable({
      sellerCountriesByCommodity,
      buyerCountries,
      importCostMultiplier: (c, from, to) =>
        routes.importCostMultiplierFor(c as CommodityType, from as never, to as never),
      open: (c, from, to) => routes.affinityFor(c as CommodityType, from as never, to as never) > 0,
    });
    input.stage?.("demand.tariffs");
  }

  const references: Partial<Record<CommodityType, number>> = {};
  for (const c of COMMODITY_TYPES) {
    const p = refPrice(c, "");
    if (p != null) references[c] = p;
  }
  const result = {
    electricityNetwork:
      env.electricityNetworkMode && env.electricityNetworkMode !== "off"
        ? buildElectricityNetwork(
            lookups.eraYear ?? Number.parseInt(lookups.preset ?? "2027", 10),
            env.electricityNetworkMode
          )
        : undefined,
    backgroundOffers,
    backgroundOrders,
    skippedSectors,
    preparedSectors,
    walletScopes,
    accounts,
    cashByCorp,
    /** Scale the oversupply cut applied per good this turn (1 = none). */
    oversupplyScales,
    inputRoutes,
    importTariffs,
    firstWalletByCorp,
    funding,
    /** Per public buyer: each line's order id, fresh outlay and full budget (fresh + carried-in). */
    publicCarryOrders: carriedFunding.map((f) => ({
      countryId: f.countryId,
      orders: f.lines.map((l) => ({
        id: publicOrderId(publicAccountId(f.countryId), l.commodity, l.book, l.stateId),
        commodity: l.commodity,
        book: l.book,
        ...(l.stateId ? { stateId: l.stateId } : {}),
        budget: l.amountLocal,
        fresh:
          publicFreshByCountry
            .get(f.countryId)
            ?.get(carryLineKey(l.commodity, l.book, l.stateId)) ?? 0,
      })),
    })),
    /** Carry each country held back this turn under the release stage. */
    publicCarryHeld,
    headcountBySectorId,
    householdForPayee,
    householdSeed,
    householdTransfers: householdFlows.householdTransfers,
    householdTransferTotal: householdFlows.householdTransferTotal,
    consumerEconomyActive: consumerShare > 0 || stateBudgetsOn || bankDepositsOn || incomeTiersOn,
    floatPoolTransfers: householdFlows.floatPoolTransfers,
    floatPoolHouseholdIncomeAnchor: householdFlows.floatPoolHouseholdIncomeAnchor,
    nextEquityDividendsInByCurrency: consumerOverlay?.nextEquityDividendsInByCurrency ?? {},
    nextBondCouponsInByCurrency: consumerOverlay?.nextBondCouponsInByCurrency ?? {},
    householdBankTransfers: householdFlows.householdBankTransfers,
    householdBankDepositsAnchor: householdFlows.householdBankDepositsAnchor,
    householdBankWithdrawalsAnchor: householdFlows.householdBankWithdrawalsAnchor,
    nextHouseholdBankDepositByState: householdFlows.nextHouseholdBankDepositByState,
    consumerMacroIncomeByState: consumerOverlay?.macroIncomeByState ?? new Map<string, number>(),
    newHouseholdIncome: rampSpending.allNewIncomeRows,
    newHouseholdIncomeTotal: rampSpending.newHouseholdIncomeTotal,
    conservedSpendingPowerTransfers: rampSpending.conservedSpendingPowerTransfers,
    ...rampDemandResultFields(demandScaleRampPlan),
    reconcileConservedSpendingPower: undefined as
      ((confirmed: ConservedSpendingPowerReconciliation) => boolean) | undefined,
    applyStimulusWalletCredits: undefined as
      ((creditsAnchor: ReadonlyMap<string, number>) => boolean) | undefined,
    effectivePublicPlantShareByCountry,
    householdSpendingPowerStartTurnToStamp:
      input.env.householdSpendingPowerStartTurn == null ? input.turn : undefined,
    extractionRebalanceStartTurnToStamp: extractionRebalance.startTurnToStamp,
    householdSource,
    householdWallets,
    households,
    wageBillByWallet,
    investmentBuyerOrders,
    investmentFunding,
    investmentFundingTotal,
    materialCapexTurn,
    marketingOrders,
    wideEconomyOrders,
    wideEconomyOffers,
    wideEconomyBoostOffers,
    wideEconomyBaselineCreated,
    wideEconomyBaselineWeights,
    newCompanyCash,
    openingById,
    ownerKindByCompany,
    planCountry,
    planSector,
    producers,
    publicBuyerOrders,
    statePublicBuyerOrders,
    stateTransportFunding,
    statePublicBudgets,
    claimedStatePublicFunding: publicTransitOverlay?.claimedStatePublicFunding,
    publicFunding,
    publicShareByCountry,
    references,
    roles,
    skipReasons,
    skipped,
    states,
  };
  if (rampSpending.conservesM2) {
    result.reconcileConservedSpendingPower = (confirmed) => {
      const changed = reconcileRampHouseholdsWithConfirmedTransfers({
        rampSpending,
        confirmed,
        runHouseholdFlows,
        publicTransitOn,
        demand: result,
      });
      if (changed) {
        const nextBase = new Map(rampSpending.baseHouseholdOpening);
        const nextInc = new Map(rampSpending.baseNewIncomeByWallet);
        for (const [walletId, amount] of confirmed.confirmedCreditAnchorByWallet) {
          if (!(amount > 0)) continue;
          nextBase.set(walletId, (nextBase.get(walletId) ?? 0) + amount);
          nextInc.set(walletId, (nextInc.get(walletId) ?? 0) + amount);
        }
        preFlowOpening = nextBase;
        activeNewIncome = nextInc;
        activeBroadMoney = confirmed.remainingBroadMoneyAnchorByCountry;
      }
      return changed;
    };
  }
  result.applyStimulusWalletCredits = (creditsAnchor) =>
    applyStimulusWalletCreditsToDemand({
      creditsAnchor,
      householdWallets,
      preFlowOpening,
      newIncomeByWallet: activeNewIncome,
      broadMoneyByCountry: activeBroadMoney,
      runHouseholdFlows,
      publicTransitOn,
      demand: result,
    });
  return result;
}

export {
  legacyPnlBySectorId,
  shadowCountryBooks,
} from "@/lib/market/producerMarket/shadowCarryRules";

export { shadowOpeningSector };

import { logger } from "@/lib/observability/logger";
import { recordPhaseSubstep } from "@/lib/observability/phaseSubsteps";
import { type Db } from "mongodb";
import { recoverFloatPayoutMoves } from "./fundingRetryReconcile";
import { fundedReceiptOf } from "./fundedProducerReceipt";
import { producerMoveApplier } from "./producerMoveApplier";

export { fundedReceiptOf } from "./fundedProducerReceipt";
export { producerMoveApplier } from "./producerMoveApplier";

import { resumeFundedProducerTurn, snapshotFundedHost } from "./fundedProducerRecovery";
import { reconcileExcludedEntrants } from "./reconcileExcludedEntrants";
import { settleFundedProducerTurn } from "./settleFundedProducerTurn";
import { collectBuyerTrades } from "@/lib/market/producerMarket/collectBuyerTrades";
import { applyCrossStateDeliveryCosts } from "@/lib/market/producerMarket/domesticServiceDeliveryRules";
import { prepareFundedGroupClose } from "./fundedGroupSupplyHost";
import { prepareMaterialCapexClose } from "./materialCapexTurn";
import { FISCAL_SCALE_STAGE, treasuryPublicFunding } from "@/lib/budget/rules/fiscalScale";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { HOUSEHOLD_OPENING_TURNS } from "@/lib/market/producerMarket/householdOpeningRules";
import {
  distributeProfits,
  type ProfitOwnerKind,
} from "@/lib/market/producerMarket/profitDistributionRules";
import {
  backgroundFundingMoves,
  floatPoolToHouseholdMoves,
  householdOpeningMoves,
  householdTransferMoves,
  newHouseholdIncomeMoves,
  NEW_HOUSEHOLD_INCOME_KIND,
  HOUSEHOLD_SPENDING_POWER_KIND,
  PRODUCER_ACCOUNTS,
  investmentFundingMoves,
  batchProducerMoves,
  publicFundingMoves,
  treasuryPublicFundingMoves,
  type CloseParty,
  type CloseTransfer,
} from "@/lib/market/producerMarket/liveFundingRules";
import { planStatePublicFundingMoves } from "./publicTransitDemand";
import {
  demandScaleRampActive,
  demandScaleRampMeasureOn,
} from "@/lib/market/producerMarket/rules/demandScaleRamp";
import {
  persistRampOpeningWalletCashSnapshot,
  settleConservedSpendingPowerMoves,
} from "./demandScaleRampTurn";
import { settleStimulusChecksForFundedProducerTurn } from "@/lib/stimulusChecks/producerTurnIntegration";
import type { FundedReceipt } from "@/lib/market/producerMarket/fundedSectorRules";
import { fundedFreightGaps } from "@/lib/market/producerMarket/fundedFreightDispatchRules";

import {
  inTransitionWindow,
  TRANSITION_WINDOW_TURNS,
  transitionSupport,
} from "@/lib/market/producerMarket/transitionRules";
import {
  type DecommissionClaim,
  DECOMMISSION_GRANT_DEFAULT_SHARE,
  decommissionGrant,
  idleRetireActive,
  idleRetireSectorShare,
} from "@/lib/market/producerMarket/idleRetirementRules";

import type { CurrencyCode } from "@/lib/constants/currencies";
import type { ProducerPhysicalEnv } from "./producerPhysicalPreparation";

import type { CorporationLookups } from "./types";
import { sectorIdHex } from "./sectorTurnSharedCache";
import { buildProducerTurnDemand } from "./producerTurnDemand";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import type { SettlementClose } from "@/lib/market/producerMarket/settlement";
import { tariffCollectorScopes, collectionsAtClose, plantLevies } from "./fundedTariffs";
import type { EconomyResult } from "@/lib/market/producerMarket/settlement";
import type { ProducerTradeReceipt } from "@/lib/market/producerMarket/producerQuotes";
import {
  POSTURE_ANCHOR_SEED_TURNS,
  seedPostureAnchors,
} from "@/lib/market/producerMarket/postureAnchorRules";
import { NO_PHYSICAL_CAPACITY } from "./producerSectorPlan";
import {
  capCarry,
  carryLineKey,
  carryTotal,
  nextLineCarry,
  publicOrderId,
  type LineCarry,
} from "@/lib/market/producerMarket/publicCarryRules";
import { withHeldCarry } from "@/lib/market/rules/publicCarryRelease";

import { procurementSpill } from "@/lib/market/producerMarket/procurementSpillRules";

import { liveCarry } from "./fundedProducerOpening";
import { advanceFundedStateRuns, type StateAdvances } from "./stateRunAdvance";
import { backgroundFundingByAccount } from "@/lib/market/producerMarket/backgroundTradeRules";

import {
  fundedProducerReadBasis,
  prepareFundedProducerReads,
  startFundedProducerReads,
} from "./fundedProducerReads";
import {
  createProducerWallets,
  producerWalletId,
  type ProducerWalletScope,
} from "./producerMarketPhase";

import { producerMarketOutcomesCollection } from "@/lib/db/repositories/producerMarketOutcomes";
import { producerWideEconomyBaselineCollection } from "@/lib/db/repositories/producerWideEconomyBaseline";
import { settleHouseholdBankMoves } from "./settleHouseholdBankMoves";
import { startHouseholdBankQuote } from "./fundedProducerBankQuote";
import {
  WIDE_ECONOMY_BASELINE_TURNS,
  WIDE_ECONOMY_SHORT_TURNS,
  WIDE_ECONOMY_SURPLUS_TURNS,
  type WideEconomyBaseline,
  type WideEconomyMarketRow,
} from "@/lib/market/producerMarket/wideEconomyRules";

export const HOUSEHOLD_OPENING_APPROVAL = "owner 2026-10-18: household opening cash about 3 turns";

export interface FundedProducerTurnResult {
  advertisingProducts: Map<string, import("@/lib/politicalMedia/market").FundedAdvertisingProduct>;
  /** Frozen market-planning and ownership warnings for the turn log. */
  turnWarnings?: string[];
  receiptsBySectorId: Map<string, FundedReceipt>;
  deferredDistributions?: Map<
    string,
    NonNullable<import("./types").CorpSnapshot["deferredProducerDistributions"]>
  >;
  /** Anchor per turn, by corporation id. */
  settledProfitByCorp: Map<string, number>;
  /** Staffed headcount of each plant at its funded run; plants with no plan are absent. */
  headcountBySectorId: ReadonlyMap<string, { desiredWorkers: number; workers: number }>;
  /** The settled trades, for contract settlement later in the turn. */
  tradeReceipt?: ProducerTradeReceipt;
}

export { readProducerOpeningTurn } from "./fundedProducerOpening";
export { producerStageEnv } from "./producerStageEnv";

async function prepareRunFundedProducerTurn(
  db: Db,
  input: {
    turn: number;
    worldEpoch: string;
    lookups: CorporationLookups;
    env: ProducerPhysicalEnv;
    /** True when no funded turn has run for this world yet: seed household cash. */
    seedHouseholds: boolean;
    /** First funded turn of the world (opening turn + 1), for the transition window. */
    firstFundedTurn?: number;
    /** Hold private corporate receipts until Treasury withholding is settled. */
    withholdCorporateTax?: boolean;
    earlyReads?: Omit<ReturnType<typeof startFundedProducerReads>, "prepareReads"> &
      Partial<Pick<ReturnType<typeof startFundedProducerReads>, "prepareReads">>;
    advanceReferences?: Parameters<typeof advanceFundedStateRuns>[4];
  },
  pending: Promise<unknown>[]
) {
  const { lookups, worldEpoch, turn } = input;
  const readBasis = fundedProducerReadBasis(lookups);
  const { rates, rateOf, countryCurrency, budgetIdByCountry } = readBasis;
  const publicScope = (countryId: string): ProducerWalletScope => {
    const currency = countryCurrency.get(countryId);
    if (!currency) throw new Error(`No budget currency for ${countryId}`);
    return { kind: "publicBuyer", countryId, currency };
  };
  const publicWallet = (countryId: string) => producerWalletId(worldEpoch, publicScope(countryId));
  const statePublicScope = (countryId: string, stateId: string): ProducerWalletScope => ({
    ...publicScope(countryId),
    stateId,
  });
  const statePublicWallet = (countryId: string, stateId: string) =>
    producerWalletId(worldEpoch, statePublicScope(countryId, stateId));
  // Construction buyer wallet per country, same currency as its public buyer.
  const investmentScope = (countryId: string): ProducerWalletScope => ({
    ...publicScope(countryId),
    kind: "investmentBuyer",
  });
  const investmentWallet = (countryId: string) =>
    producerWalletId(worldEpoch, investmentScope(countryId));

  // Wider-economy buyer wallet per country, same currency as its public buyer.
  const wideEconomyScope = (countryId: string): ProducerWalletScope => ({
    ...publicScope(countryId),
    kind: "wideEconomy",
  });
  const wideEconomyWallet = (countryId: string) =>
    producerWalletId(worldEpoch, wideEconomyScope(countryId));

  const carryShare = input.env.publicCarryShare ?? 0;
  const spillShare = input.env.procurementSpillShare ?? 0;
  const incomeFloor = input.env.householdIncomeFloor ?? 0;
  const rampMeasureOn = demandScaleRampMeasureOn(input.env);
  const rampActive = demandScaleRampActive(input.env);
  const consumerEconomyOn = (input.env.consumerEconomyStage ?? 0) >= 1;
  const stateBudgetsOn = consumerEconomyOn || (input.env.stateBudgetsStage ?? 0) >= 1;
  const bankDepositsOn =
    consumerEconomyOn || (input.env.householdBankDepositsStage ?? 0) >= 1 || rampActive;
  const floatIncomeOn = (input.env.floatIncomeStage ?? 0) >= 1;
  const externalConsumerOn = (input.env.externalConsumerStage ?? 0) >= 1;
  const consumerFeaturesOn =
    consumerEconomyOn || stateBudgetsOn || bankDepositsOn || floatIncomeOn || externalConsumerOn;
  const clearingOn = (input.env.clearingReferenceStage ?? 0) >= 1;
  const shortageOn = (input.env.shortageGrowthStage ?? 0) >= 1;
  const wideEconomyOn = (input.env.wideEconomyStage ?? 0) >= 1;
  const prepareReadsStarted = performance.now();
  const earlyReads =
    input.earlyReads ??
    startFundedProducerReads(db, { ...input, preset: lookups.preset }, Promise.resolve(readBasis));
  const openingRead = earlyReads.opening;
  const wideHistoryIdsOf = (openingTurn: number) =>
    Array.from(
      { length: Math.max(WIDE_ECONOMY_SHORT_TURNS, WIDE_ECONOMY_SURPLUS_TURNS) },
      (_, i) => `${worldEpoch}:${openingTurn - i}`
    );
  const prepared =
    earlyReads.prepareReads ??
    prepareFundedProducerReads(
      db,
      { ...input, preset: lookups.preset },
      Promise.resolve(readBasis),
      openingRead
    );
  const entrants = prepared.admitEntrants(lookups);
  pending.push(Promise.allSettled([entrants]));
  const reads = Promise.all([
    openingRead,
    openingRead.then((openingTurn) =>
      reconcileExcludedEntrants(db, lookups, worldEpoch, turn, openingTurn)
    ),
    prepared.background,
    prepared.publicCarryIn,
    earlyReads.householdSource,
    earlyReads.poolsAndBanks,
    prepared.lastOutcome,
    earlyReads.liveWallet,
    earlyReads.wideBaseline,
    prepared.wideEconomyHistory,
    earlyReads.transit,
  ]);
  const [
    openingTurn,
    entrantOpeningTurns,
    background,
    publicCarryIn,
    householdSourceDoc,
    poolsAndBanks,
    lastOutcome,
    liveWalletSnapshot,
    storedWideEconomyBaseline,
    wideEconomyHistory,
    publicTransitReads,
  ] = await reads;
  recordPhaseSubstep("fundedProducer.prepareReads", performance.now() - prepareReadsStarted);
  const [postureHistory, baselineHistory] = await Promise.allSettled([
    lastOutcome && !lastOutcome.lanePostureAnchors
      ? producerMarketOutcomesCollection<{
          _id: string;
          laneClearingPrices?: Record<string, number>;
        }>(db)
          .find(
            {
              _id: {
                $in: Array.from(
                  { length: POSTURE_ANCHOR_SEED_TURNS },
                  (_, i) => `${worldEpoch}:${openingTurn - i}`
                ),
              },
            },
            { projection: { laneClearingPrices: 1 } }
          )
          .toArray()
      : Promise.resolve([]),
    wideEconomyOn && !storedWideEconomyBaseline
      ? producerMarketOutcomesCollection<{
          _id: string;
          rows?: { commodity: string; supply: number; demand: number }[];
        }>(db)
          .find(
            {
              _id: {
                $in: Array.from(
                  { length: WIDE_ECONOMY_BASELINE_TURNS },
                  (_, i) => `${worldEpoch}:${openingTurn - i}`
                ),
              },
            },
            { projection: { rows: 1 } }
          )
          .toArray()
      : Promise.resolve([]),
  ]);
  await entrants;
  if (postureHistory.status === "rejected") throw postureHistory.reason;
  if (baselineHistory.status === "rejected") throw baselineHistory.reason;
  const traders = background.traders;
  const traderCurrencyByCountry = new Map<string, CurrencyCode>();
  for (const trader of traders)
    if (!traderCurrencyByCountry.has(trader.countryId))
      traderCurrencyByCountry.set(trader.countryId, trader.currency);
  const openingShareByCountry =
    incomeFloor > 0 || consumerFeaturesOn
      ? new Map(Object.entries(householdSourceDoc?.shareByCountry ?? {}))
      : undefined;
  const baselineMacroIncomeByState =
    consumerFeaturesOn && householdSourceDoc?.baselineMacroIncomeByState
      ? new Map(Object.entries(householdSourceDoc.baselineMacroIncomeByState))
      : undefined;
  const {
    equityPools,
    bondPools,
    centralBankExternalBroadMoneyByCountry,
    centralBankCashLocalById,
  } = poolsAndBanks;
  // The first turn with no stored posture anchors seeds them from the recent
  // clearing history (postureAnchorRules), one bounded read.
  if (lastOutcome && !lastOutcome.lanePostureAnchors) {
    lastOutcome.lanePostureAnchors = seedPostureAnchors(
      postureHistory.value.map((o) => o.laneClearingPrices)
    );
  }
  const lastClearing = clearingOn ? lastOutcome?.clearingPrices : undefined;
  const lastPressure = shortageOn ? lastOutcome?.bookPressure : undefined;
  const demandEnv = {
    ...input.env,
    producerOpeningTurn: openingTurn,
    producerOpeningTurnsBySector: entrantOpeningTurns,
    ...(lastClearing
      ? { lastClearingPriceByCommodity: new Map(Object.entries(lastClearing)) }
      : {}),
    ...(lastOutcome?.laneClearingPrices
      ? { lastClearingPriceByLane: lastOutcome.laneClearingPrices }
      : {}),
    ...(lastPressure ? { pressureByBook: new Map(Object.entries(lastPressure)) } : {}),
  };
  // The wider economy is sized once per world from a market baseline: the stored
  // one, or, on its first turn, the last few settled turns to build it from.
  let wideEconomyBaseline: WideEconomyBaseline | null = null;
  let wideEconomyBaselineTurns: WideEconomyMarketRow[][] | undefined;
  if (wideEconomyOn) {
    const stored = storedWideEconomyBaseline;
    if (stored) {
      wideEconomyBaseline = {
        units: stored.units ?? {},
        realGdp: stored.realGdp ?? {},
        countryOfState: stored.countryOfState ?? {},
        ...(stored.weight ? { weight: stored.weight } : {}),
      };
    } else {
      // Stored rows are on the price phase's per-day basis; the buyer orders per turn.
      wideEconomyBaselineTurns = baselineHistory.value
        .map((doc) =>
          (doc.rows ?? []).map((r) => ({
            commodity: r.commodity,
            supply: r.supply / TURNS_PER_DAY,
            demand: r.demand / TURNS_PER_DAY,
          }))
        )
        .filter((rows) => rows.length > 0);
    }
  }
  // Read contiguous shortage and unsold-output streaks, newest first.
  let wideEconomyShortageHistory: Record<string, number>[] | undefined;
  let wideEconomySurplusHistory: Record<string, number>[] | undefined;
  if (wideEconomyOn) {
    const byId = new Map(wideEconomyHistory.map((d) => [d._id, d]));
    const run = (
      pick: (d: (typeof wideEconomyHistory)[number]) => Record<string, number> | undefined
    ) => {
      const out: Record<string, number>[] = [];
      for (const id of wideHistoryIdsOf(openingTurn)) {
        const doc = byId.get(id);
        const value = doc ? pick(doc) : undefined;
        if (!value) break;
        out.push(value);
      }
      return out;
    };
    wideEconomyShortageHistory = run((d) => d.wideShortage).slice(0, WIDE_ECONOMY_SHORT_TURNS);
    wideEconomySurplusHistory = run((d) => d.wideSurplus).slice(0, WIDE_ECONOMY_SURPLUS_TURNS);
  }
  const traderScopes = traders.map((trader) => trader.scope);
  let localWalletsReady: Promise<void> | undefined;
  const prepareDemandStarted = performance.now();
  let demandStageStarted = prepareDemandStarted;
  const demand = await buildProducerTurnDemand(db, {
    onLocalWalletScopes: (scopes) => {
      localWalletsReady = createProducerWallets(db, worldEpoch, [...scopes, ...traderScopes]);
      pending.push(localWalletsReady.catch(() => {}));
    },
    stage: (name) => {
      const now = performance.now();
      recordPhaseSubstep(`fundedProducer.${name}`, now - demandStageStarted);
      demandStageStarted = now;
    },
    turn,
    worldEpoch,
    lookups,
    ...(wideEconomyShortageHistory ? { wideEconomyShortageHistory } : {}),
    ...(wideEconomySurplusHistory ? { wideEconomySurplusHistory } : {}),
    env: demandEnv,
    sectorOps: [],
    publicCarryIn,
    publicTransitReads,
    householdIncomeFloor: incomeFloor,
    openingShareByCountry,
    ...(baselineMacroIncomeByState ? { baselineMacroIncomeByState } : {}),
    ...(consumerFeaturesOn
      ? {
          equityPools,
          bondPools,
          priorEquityDividendsInByCurrency: householdSourceDoc?.floatDividendsBaselineByCurrency,
          priorBondCouponsInByCurrency: householdSourceDoc?.floatCouponsBaselineByCurrency,
          priorHouseholdBankDepositByState: householdSourceDoc?.householdBankDepositByState,
          centralBankExternalBroadMoneyByCountry,
        }
      : {}),
    ...(lookups.preset === "2027-default" && openingTurn === turn - 1 && lastOutcome?.books
      ? { freightGapsByCountry: fundedFreightGaps(lastOutcome.books) }
      : {}),
    ...(!input.seedHouseholds && liveWalletSnapshot?.hasWalletBalances
      ? { liveHouseholdWalletCashByWallet: liveWalletSnapshot.cashByWallet }
      : {}),
    ...(rampMeasureOn
      ? {
          demandScaleRampContext: {
            priorStateByCountry: rampActive
              ? householdSourceDoc?.demandScaleRampByCountry
              : householdSourceDoc?.demandScaleRampShadowByCountry,
            priorBooks: lastOutcome?.books,
            liveHouseholdWalletCashAnchorByCountry: liveWalletSnapshot?.cashByCountry,
          },
        }
      : {}),
    // Read whatever pressure was recorded, whatever the shortage stages: the
    // oversupply cut must never treat a market whose buyers went short as a glut.
    ...(lastOutcome?.bookPressure ? { lastBookPressure: lastOutcome.bookPressure } : {}),
    carry: liveCarry(lookups, worldEpoch, openingTurn),
    publicAccountId: publicWallet,
    statePublicAccountId: statePublicWallet,
    investmentAccountId: investmentWallet,
    wideEconomyAccountId: wideEconomyWallet,
    wideEconomyBaseline,
    ...(wideEconomyBaselineTurns ? { wideEconomyBaselineTurns } : {}),
    ...(traders.length > 0
      ? {
          backgroundEconomies: traders.map((t) => ({
            countryId: t.countryId,
            accountId: t.accountId,
            byCommodity: t.byCommodity,
          })),
        }
      : {}),
  });
  recordPhaseSubstep("fundedProducer.prepareDemand", performance.now() - prepareDemandStarted);
  for (const [commodity, scale] of demand.oversupplyScales ?? [])
    if (scale < 1)
      logger.info("producerMarket", "oversupply cut", {
        turn,
        commodity,
        scale: Math.round(scale * 1000) / 1000,
      });
  // A sector with no physical capacity yet settles as an explicit zero receipt
  // below. Any other preparation failure would leave a plant on legacy revenue
  // beside the funded market, so the turn fails instead.
  const idleSectorIds: string[] = [];
  const failedReasons = new Set<string>();
  let failedCount = 0;
  for (let i = 0; i < demand.skippedSectors.length; i++) {
    const s = demand.skippedSectors[i];
    if (s.reason === NO_PHYSICAL_CAPACITY) idleSectorIds.push(s.sectorId);
    else {
      failedCount++;
      if (failedReasons.size < 5) failedReasons.add(s.reason);
    }
  }
  if (failedCount > 0)
    throw new Error(
      `Funded producer turn could not prepare ${failedCount} sector(s): ${[...failedReasons].join("; ")}`
    );
  const advanceCtx = {
    worldEpoch,
    turn,
    now: new Date(),
    rates,
    treasuryCurrency: countryCurrency.get.bind(countryCurrency),
  };
  const treasuryPublicOn = (input.env.fiscalScaleStage ?? 0) >= FISCAL_SCALE_STAGE.TAX_AND_SPEND;
  let advances: Promise<StateAdvances>;
  const startAdvances = () => {
    advances = advanceFundedStateRuns(db, advanceCtx, demand, lookups, input.advanceReferences);
    pending.push(Promise.allSettled([advances]));
  };
  if (!treasuryPublicOn) startAdvances();
  const publicScopes = demand.funding.map((f) => publicScope(f.countryId));
  const statePublicScopes = (demand.stateTransportFunding ?? []).map((s) =>
    statePublicScope(s.countryId, s.stateId)
  );
  const investmentScopes = demand.investmentFunding.map((f) => investmentScope(f.countryId));
  // Keep the baseline fixed so the buyer cannot refit to later demand.
  if (demand.wideEconomyBaselineCreated)
    await producerWideEconomyBaselineCollection<{ _id: string }>(db).updateOne(
      { _id: worldEpoch },
      {
        $setOnInsert: {
          _id: worldEpoch,
          worldEpoch,
          turn,
          ...demand.wideEconomyBaselineCreated,
          createdAt: new Date(),
        },
      },
      { upsert: true }
    );
  if (demand.wideEconomyBaselineWeights)
    await producerWideEconomyBaselineCollection<{ _id: string }>(db).updateOne(
      { _id: worldEpoch, weight: { $exists: false } },
      { $set: { weight: demand.wideEconomyBaselineWeights } }
    );
  const wideEconomyFunding = backgroundFundingByAccount(demand.wideEconomyOrders);
  const wideEconomyCountrySet = new Set<string>();
  for (const o of demand.wideEconomyOrders) wideEconomyCountrySet.add(o.countryId ?? "");
  for (const o of demand.wideEconomyOffers ?? []) wideEconomyCountrySet.add(o.countryId ?? "");
  const wideEconomyScopes = Array.from(wideEconomyCountrySet, wideEconomyScope);
  const levyByPlant = plantLevies(demand.planSector, lookups, turn);
  const tariffScopes = tariffCollectorScopes(
    demand.importTariffs,
    (c) => countryCurrency.get(c) ?? traderCurrencyByCountry.get(c),
    levyByPlant
  );
  const tariffCollector = new Map<string, string>();
  for (const s of tariffScopes) tariffCollector.set(s.countryId, producerWalletId(worldEpoch, s));
  const buyerScopes = [
    ...publicScopes,
    ...statePublicScopes,
    ...investmentScopes,
    ...wideEconomyScopes,
  ];
  const walletScopes = [...demand.walletScopes, ...buyerScopes, ...traderScopes, ...tariffScopes];
  const scopeById = new Map<string, ProducerWalletScope>();
  for (let i = 0; i < walletScopes.length; i++) {
    const s = walletScopes[i];
    scopeById.set(producerWalletId(worldEpoch, s), s);
  }
  const walletsStarted = performance.now();
  const [walletsReady, treasuryReady, localWallets] = await Promise.allSettled([
    createProducerWallets(
      db,
      worldEpoch,
      localWalletsReady ? [...buyerScopes, ...tariffScopes] : walletScopes
    ).finally(() =>
      recordPhaseSubstep("fundedProducer.createProducerWallets", performance.now() - walletsStarted)
    ),
    earlyReads.treasury,
    localWalletsReady,
  ]);
  if (walletsReady.status === "rejected") throw walletsReady.reason;
  if (localWallets.status === "rejected") throw localWallets.reason;

  const apply = producerMoveApplier(db, turn);

  const publicFundingRows = demand.funding.map((f) => {
    const currency = countryCurrency.get(f.countryId)!;
    const rate = rateOf(currency);
    return {
      countryId: f.countryId,
      walletId: publicWallet(f.countryId),
      amountLocal: f.fundingLocal * rate,
      currencyCode: currency,
      localPerAnchor: rate,
    };
  });
  // Fiscal scale stage 2: the Treasury pays for public purchases from its real
  // cash, at most book primary spending times the country's scale, instead of
  // the outlay being minted. Unspent funding returns to it at close.
  if (treasuryReady.status === "rejected") throw treasuryReady.reason;
  const treasuryFunded = treasuryReady.value;
  const publicFunding = (
    apply: (...args: Parameters<ReturnType<typeof producerMoveApplier>>) => Promise<void>
  ) =>
    treasuryFunded
      ? apply(
          treasuryPublicFundingMoves(
            worldEpoch,
            turn,
            publicFundingRows.flatMap((row) => {
              const budget = treasuryFunded.get(row.countryId);
              if (!budget) return [];
              return [
                {
                  ...row,
                  budgetId: budget.budgetId,
                  resetTarget: budget.resetTarget,
                  amountLocal: treasuryPublicFunding({
                    requestedLocal: row.amountLocal,
                    bookPrimarySpendingPerTurn: budget.bookPrimaryPerTurn,
                    scale: budget.scale,
                    treasuryCashLocal: budget.cashLocal,
                  }),
                },
              ];
            })
          ),
          { tolerateRejected: true }
        )
      : apply(
          batchProducerMoves(
            worldEpoch,
            turn,
            publicFundingMoves(worldEpoch, turn, publicFundingRows)
          )
        );
  const { statePublicFunded, moves: statePublicMoves } = planStatePublicFundingMoves({
    worldEpoch,
    turn,
    stateTransportFunding: demand.stateTransportFunding,
    statePublicBudgets: demand.statePublicBudgets,
    claimedStatePublicFunding: demand.claimedStatePublicFunding,
    countryCurrency,
    rateOf,
    statePublicWallet,
  });
  const investmentMoves = investmentFundingMoves(
    worldEpoch,
    turn,
    demand.investmentFunding.map((f) => {
      const currency = countryCurrency.get(f.countryId)!;
      const rate = rateOf(currency);
      return {
        countryId: f.countryId,
        walletId: investmentWallet(f.countryId),
        amountLocal: f.fundingLocal * rate,
        currencyCode: currency,
        localPerAnchor: rate,
      };
    })
  );

  // Both background buyer budgets share one funding journal key.
  const backgroundFunding = backgroundFundingByAccount(demand.backgroundOrders);
  const backgroundMoves = backgroundFundingMoves(worldEpoch, turn, [
    ...traders.flatMap((t) => {
      const anchor = backgroundFunding.get(t.accountId) ?? 0;
      if (!(anchor > 0)) return [];
      const rate = rateOf(t.currency);
      return [
        {
          countryId: t.countryId,
          walletId: t.accountId,
          amountLocal: anchor * rate,
          currencyCode: t.currency,
          localPerAnchor: rate,
        },
      ];
    }),
    ...wideEconomyScopes.flatMap((s) => {
      const walletId = wideEconomyWallet(s.countryId);
      const anchor = wideEconomyFunding.get(walletId) ?? 0;
      if (!(anchor > 0)) return [];
      const rate = rateOf(s.currency);
      return [
        {
          countryId: s.countryId,
          walletId,
          amountLocal: anchor * rate,
          currencyCode: s.currency,
          localPerAnchor: rate,
        },
      ];
    }),
  ]);

  const walletAmount = ({ walletId, amount }: { walletId: string; amount: number }) => {
    const scope = scopeById.get(walletId)!;
    const rate = rateOf(scope?.currency);
    return {
      walletId,
      amountLocal: amount * rate,
      currencyCode: scope.currency,
      localPerAnchor: rate,
    };
  };
  const transfers = batchProducerMoves(
    worldEpoch,
    turn,
    householdTransferMoves(worldEpoch, turn, demand.householdTransfers.map(walletAmount))
  );
  const newIncomeMoves = newHouseholdIncomeMoves(
    worldEpoch,
    turn,
    (demand.newHouseholdIncome ?? []).map((t) => ({ ...walletAmount(t), source: t.source }))
  );
  const growthIncomeMoves: typeof newIncomeMoves = [];
  const spendingPowerMoves: typeof newIncomeMoves = [];
  for (let i = 0; i < newIncomeMoves.length; i++) {
    const m = newIncomeMoves[i];
    if (m.kind === NEW_HOUSEHOLD_INCOME_KIND) growthIncomeMoves.push(m);
    else if (m.kind === HOUSEHOLD_SPENDING_POWER_KIND) spendingPowerMoves.push(m);
  }
  const growthIncome = batchProducerMoves(worldEpoch, turn, growthIncomeMoves);
  const spendingPower = batchProducerMoves(worldEpoch, turn, spendingPowerMoves);
  const householdBatches = [transfers, growthIncome, spendingPower];
  const collectCreditIds = (batch: typeof transfers) => {
    const ids = new Set<unknown>();
    const legs = batch[0]?.legs;
    if (legs)
      for (let i = 0; i < legs.length; i++)
        if (legs[i].kind === "credit") ids.add(legs[i].filter?._id);
    return ids;
  };
  const transferIds = collectCreditIds(transfers);
  const growthIds = collectCreditIds(growthIncome);
  const powerIds = collectCreditIds(spendingPower);
  const overlap = (a: Set<unknown>, b: Set<unknown>) => {
    for (const id of a) if (b.has(id)) return true;
    return false;
  };
  // Preserve cash addition order and the journal's pending-leg marker on shared wallets.
  const parallelIncome = growthIds.size > 0 && powerIds.size > 0 && !overlap(growthIds, powerIds);
  const parallelTransfers =
    !floatIncomeOn &&
    transferIds.size > 0 &&
    growthIds.size + powerIds.size > 0 &&
    !overlap(transferIds, growthIds) &&
    !overlap(transferIds, powerIds);
  const combineFreshIncome =
    floatIncomeOn && growthIds.size + powerIds.size > 0 && !!demand.floatPoolTransfers?.length;
  const parallelHouseholds = parallelIncome || parallelTransfers || combineFreshIncome;
  const earlyBankQuote =
    bankDepositsOn &&
    !input.seedHouseholds &&
    !rampActive &&
    demand.householdBankTransfers?.some(
      ({ walletId, netDepositAnchor }) =>
        netDepositAnchor > 0 &&
        !transferIds.has(walletId) &&
        !growthIds.has(walletId) &&
        !powerIds.has(walletId)
    ) === true;
  const fundingKeys = householdBatches.flatMap((batch) => batch.map((move) => move.key));
  const householdFundingReads = Promise.allSettled([
    parallelHouseholds || (earlyBankQuote && fundingKeys.length)
      ? bankMoneyMovesCollection<{ _id: string }>(db).findOne(
          { _id: { $in: fundingKeys } },
          { projection: { _id: 1 } }
        )
      : null,
    floatIncomeOn
      ? recoverFloatPayoutMoves(
          db,
          worldEpoch,
          turn,
          floatPoolToHouseholdMoves(
            worldEpoch,
            turn,
            (demand.floatPoolTransfers ?? []).map((t) => ({
              ...t,
              localPerAnchor: rateOf(t.currencyCode),
            }))
          )
        )
      : undefined,
  ]);
  const bankQuote = startHouseholdBankQuote(db, {
    worldEpoch,
    turn,
    transfers: () => demand.householdBankTransfers ?? [],
    centralBankCashLocalById,
    rateOf,
    changingWalletIds: earlyBankQuote
      ? householdFundingReads.then(([prior, float]) => {
          if (prior.status !== "fulfilled" || prior.value || float.status !== "fulfilled")
            return undefined;
          const ids = new Set(transferIds);
          for (const id of growthIds) ids.add(id);
          for (const id of powerIds) ids.add(id);
          for (const move of [...(float.value?.resumed ?? []), ...(float.value?.fresh ?? [])])
            for (const leg of move.legs)
              if (leg.collection === PRODUCER_ACCOUNTS) ids.add(leg.filter?._id);
          return ids;
        })
      : undefined,
  });
  // The opening snapshot must be durable before any household credit.
  const fundingBatchStarted = performance.now();
  const [[priorHouseholdMove, floatPayout], funding] = await Promise.all([
    householdFundingReads,
    apply.withLedgerBatch((apply) =>
      Promise.allSettled([
        publicFunding(apply).then(() => {
          // Treasury advances and funded public buyers debit the same cash.
          if (treasuryPublicOn) startAdvances();
        }),
        statePublicMoves.length > 0
          ? apply(statePublicMoves, {
              tolerateRejected: true,
              statePublicBatchWorldEpoch: worldEpoch,
            })
          : undefined,
        apply(batchProducerMoves(worldEpoch, turn, investmentMoves)),
        apply(batchProducerMoves(worldEpoch, turn, backgroundMoves)),
        liveWalletSnapshot && !liveWalletSnapshot.fromPersistedSnapshot
          ? persistRampOpeningWalletCashSnapshot(db, {
              worldEpoch,
              turn,
              cashByCountry: liveWalletSnapshot.cashByCountry,
              cashByWallet: liveWalletSnapshot.cashByWallet,
            })
          : undefined,
      ])
    ),
  ]).finally(() =>
    recordPhaseSubstep("fundedProducer.fundingBatch", performance.now() - fundingBatchStarted)
  );
  for (const result of funding) if (result.status === "rejected") throw result.reason;
  if (priorHouseholdMove.status === "rejected") throw priorHouseholdMove.reason;

  const waitForWrites = async (writes: (Promise<unknown> | undefined)[]) => {
    for (const write of await Promise.allSettled(writes))
      if (write.status === "rejected") throw write.reason;
  };
  const creditIncome = async () => {
    if (parallelIncome && !priorHouseholdMove.value) {
      await apply.withLedgerBatch((apply) =>
        waitForWrites([apply(growthIncome), apply(spendingPower)])
      );
    } else {
      await apply(growthIncome);
      await apply(spendingPower);
    }
  };
  const householdTransfersStarted = performance.now();
  try {
    // A retry correction may touch wallets absent from this attempt's plan.
    if (parallelTransfers && !priorHouseholdMove.value) {
      await waitForWrites([apply(transfers), creditIncome()]);
    } else {
      await apply(transfers);
      if (floatPayout.status === "rejected") throw floatPayout.reason;
      if (floatPayout.value?.resumed.length) await apply(floatPayout.value.resumed);
      const freshFloat = floatPayout.value?.fresh ?? [];
      const distinctPools = new Set(
        freshFloat.map(({ legs }) => legs[0]?.collection + ":" + String(legs[0]?.filter?._id))
      );
      if (
        combineFreshIncome &&
        freshFloat.length &&
        distinctPools.size === freshFloat.length &&
        !priorHouseholdMove.value
      ) {
        await apply([...freshFloat, ...growthIncome, ...spendingPower]);
      } else {
        if (freshFloat.length) await apply(freshFloat, { floatPayoutBatchWorldEpoch: worldEpoch });
        await creditIncome();
      }
    }
  } finally {
    recordPhaseSubstep(
      "fundedProducer.householdTransfers",
      performance.now() - householdTransfersStarted
    );
  }

  // Conserved M4 spending-power transfers from `centralBanks.externalBroadMoney`
  // into household wallets (delta M2 = 0); reconcile household orders & bank
  // transfers strictly against confirmed journaled legs before settlement.
  if (rampActive) {
    const conservedStarted = performance.now();
    try {
      const settledConserved = await settleConservedSpendingPowerMoves(db, {
        worldEpoch,
        turn,
        transfers: demand.conservedSpendingPowerTransfers ?? [],
        countryCurrency,
        rateOf,
        centralBankCashLocalById,
        apply,
      });
      demand.reconcileConservedSpendingPower?.(settledConserved);
    } finally {
      recordPhaseSubstep(
        "fundedProducer.conservedSpendingPower",
        performance.now() - conservedStarted
      );
    }
  }

  // Enacted legislative stimulus checks: paid from Treasury cash first, with
  // shortfall sovereign bonds, directly into state household wallets.
  const stimulusStarted = performance.now();
  let stimulusApplied = false;
  try {
    const settledStimulus = await settleStimulusChecksForFundedProducerTurn(db, {
      turn,
      householdWallets: demand.householdWallets ?? new Map(),
      states: demand.states ?? [],
      plantShareByCountry: demand.effectivePublicPlantShareByCountry ?? new Map(),
      countryCurrency,
      rateOf,
    });
    stimulusApplied =
      settledStimulus.size > 0 && (demand.applyStimulusWalletCredits?.(settledStimulus) ?? false);
  } finally {
    recordPhaseSubstep("fundedProducer.stimulusChecks", performance.now() - stimulusStarted);
  }

  const {
    householdSpendingPowerStartTurnToStamp: spendingPowerStart,
    extractionRebalanceStartTurnToStamp: extractionRebalanceStart,
  } = demand;
  const configStamps = waitForWrites([
    spendingPowerStart != null
      ? gameConfigCollection(db).updateOne(
          { _id: "default", householdSpendingPowerStartTurn: { $exists: false } },
          { $set: { householdSpendingPowerStartTurn: spendingPowerStart } }
        )
      : undefined,
    extractionRebalanceStart != null
      ? gameConfigCollection(db).updateOne(
          { _id: "default", producerExtractionRebalanceStartTurn: { $exists: false } },
          { $set: { producerExtractionRebalanceStartTurn: extractionRebalanceStart } }
        )
      : undefined,
  ]);

  pending.push(configStamps.catch(() => {}));
  if (input.seedHouseholds) {
    const wageBill = new Map<string, number>();
    for (const p of demand.preparedSectors)
      wageBill.set(
        p.plan.labourRecipientAccountId,
        (wageBill.get(p.plan.labourRecipientAccountId) ?? 0) + p.plan.labourCost
      );
    await apply(
      householdOpeningMoves(
        worldEpoch,
        HOUSEHOLD_OPENING_APPROVAL,
        [...wageBill].map(([walletId, perTurnAnchor]) =>
          walletAmount({ walletId, amount: HOUSEHOLD_OPENING_TURNS * perTurnAnchor })
        )
      )
    );
  }

  const settleBankDeposits = async () => {
    if (!bankDepositsOn) return;
    const plannedBank = stimulusApplied
      ? await startHouseholdBankQuote(db, {
          worldEpoch,
          turn,
          transfers: () => demand.householdBankTransfers ?? [],
          centralBankCashLocalById,
          rateOf,
        })()
      : await bankQuote();
    demand.nextHouseholdBankDepositByState = await settleHouseholdBankMoves(db, {
      worldEpoch,
      turn,
      opening: householdSourceDoc?.householdBankDepositByState,
      stateForWallet: (walletId) => scopeById.get(walletId)?.stateId,
      apply,
      planned: plannedBank,
    });
  };

  const corpById = new Map<string, (typeof lookups.corporations)[number]>();
  for (const c of lookups.corporations) corpById.set(sectorIdHex(c._id), c);
  const corpParty = (id: string): CloseParty => {
    const corp = corpById.get(id)!;
    const currency = corp.liquidCurrencyCode ?? "USD";
    return {
      collection: "corporations",
      filter: { _id: corp._id },
      path: "liquidCapital",
      id,
      currencyCode: currency,
      localPerAnchor: rateOf(currency),
    };
  };
  const walletParty = (id: string): CloseParty => {
    const scope = scopeById.get(id);
    return {
      collection: PRODUCER_ACCOUNTS,
      filter: { _id: id },
      path: "cash",
      id,
      currencyCode: scope?.currency ?? "USD",
      localPerAnchor: rateOf(scope?.currency),
    };
  };

  const corpOfPlan = new Map<string, string>();
  for (const { plan } of demand.preparedSectors) corpOfPlan.set(plan.id, plan.accountId);
  const firstFundedTurn = input.firstFundedTurn;
  const supportTurn =
    firstFundedTurn && inTransitionWindow(turn, firstFundedTurn) ? firstFundedTurn : undefined;
  const carryOrdersByCountry =
    carryShare > 0 ? new Map(demand.publicCarryOrders.map((o) => [o.countryId, o.orders])) : null;
  const carryAccountIds = new Set(
    carryShare > 0 ? demand.funding.map((f) => publicWallet(f.countryId)) : []
  );
  // Close transfers share the settlement journal with the market that priced them.
  const closeAtSettlement = (market: EconomyResult): SettlementClose => {
    const closingCash = new Map<string, number>();
    for (let i = 0; i < market.accounts.length; i++)
      closingCash.set(market.accounts[i].id, market.accounts[i].cash);
    // Tariffs and levies come off the buyers' cash first (producerTariffStage).
    const tariffs = collectionsAtClose({
      market,
      table: demand.importTariffs,
      levyByPlant,
      collectors: tariffCollector,
      closingCash,
    });
    const settledProfitByCorp = new Map<string, number>();
    const revenueBySector = new Map<string, number>();
    for (const r of market.producers) {
      const corp = corpOfPlan.get(r.id);
      if (corp) settledProfitByCorp.set(corp, (settledProfitByCorp.get(corp) ?? 0) + r.profit);
      if (supportTurn != null) {
        const sectorId = demand.planSector.get(r.id);
        if (sectorId) revenueBySector.set(sectorId, r.revenue);
      }
    }
    // A company's tariff on its imported inputs is a cost of the turn.
    for (const [id, paid] of tariffs?.paidByAccount ?? [])
      if (settledProfitByCorp.has(id))
        settledProfitByCorp.set(id, settledProfitByCorp.get(id)! - paid);
    // Intra-group rebates (up to 100% free transfer between NPP subs & parent)
    // settle before AI profit distributions so rebated sales never pay phantom dividends.
    const group = prepareFundedGroupClose(
      lookups,
      turn,
      market,
      closingCash,
      settledProfitByCorp,
      demand.planSector
    );
    const materials = prepareMaterialCapexClose({
      materialCapexTurn: demand.materialCapexTurn,
      turn,
      market,
      investmentWallet,
    });
    const replayStart = performance.now();
    collectBuyerTrades(market.tradeReceipt, group, materials);
    const groupSettled = group?.finish();
    const groupRebateTransfers = groupSettled?.transfers ?? [];
    const materialCapexSettled = materials?.finish();
    recordPhaseSubstep("producerMarket.close.buyerTrades", performance.now() - replayStart);
    const transfers: SettlementClose["transfers"] = planFundedClose({
      settledProfitByCorp,
      closingCash,
      ownerKindByCompany: demand.ownerKindByCompany,
      householdFor: (corpId) => demand.firstWalletByCorp.get(corpId)?.wallet ?? null,
      householdForPayee: demand.householdForPayee,
      corpParty,
      walletParty,
    }).map((t) => ({
      reason: t.reason,
      fromAccountId: t.from.id,
      toAccountId: t.to.id,
      amountAnchor: t.amountAnchor,
    }));
    if (groupRebateTransfers.length > 0) transfers.unshift(...groupRebateTransfers);
    if (tariffs) transfers.unshift(...tariffs.transfers);
    // Public funding kept for next turn on lines that stayed short. Set aside
    // before transition support and grants so the pool they draw on excludes it.
    const carryTargetByCountry: Record<string, LineCarry> = {};
    if (carryOrdersByCountry) {
      // Settled outcomes name account, commodity, book, and optional public stateId.
      // Index once before iterating all countries (avoids O(countries * orders) map rebuilds).
      const outcomesById = new Map<
        string,
        { id: string; requestedUnits: number; deliveredUnits: number }
      >();
      for (const o of market.orderOutcomes ?? []) {
        if (!carryAccountIds.has(o.accountId)) continue;
        const id = publicOrderId(o.accountId, o.commodity, o.book, o.stateId);
        outcomesById.set(id, {
          id,
          requestedUnits: o.requestedUnits,
          deliveredUnits: o.deliveredUnits,
        });
      }
      for (const f of demand.funding) {
        const orders = carryOrdersByCountry.get(f.countryId) ?? [];
        const wanted = withHeldCarry(
          nextLineCarry(orders, outcomesById, carryShare),
          demand.publicCarryHeld.get(f.countryId),
          new Map(orders.map((o) => [carryLineKey(o.commodity, o.book, o.stateId), o.fresh]))
        );
        const target = capCarry(wanted, closingCash.get(publicWallet(f.countryId)) ?? 0);
        if (carryTotal(target) > 0) carryTargetByCountry[f.countryId] = target;
      }
    }
    const carriedAside = (countryId: string) => carryTotal(carryTargetByCountry[countryId]);
    // Support and retirement already visit the sectors that can receive
    // payments. Remember their owners in those passes, in the same order.
    const sectorOwner = new Map<string, string>();
    const support =
      supportTurn != null
        ? transitionSupport({
            turn,
            firstFundedTurn: supportTurn,
            sectors: lookups.corporations.flatMap((corp) => {
              const corpId = sectorIdHex(corp._id);
              return (lookups.sectorsByCorp.get(corpId) ?? []).map((sector) => {
                const sectorId = sectorIdHex(sector._id);
                sectorOwner.set(sectorId, corpId);
                return {
                  sectorId,
                  countryId: String(sector.countryId ?? corp.countryId ?? ""),
                  transition: sector.cutoverTransition,
                  settledRevenue: revenueBySector.get(sectorId) ?? 0,
                  mothballed: sector.mothballed === true,
                  converted: sector.cutoverConvertedAtTurn != null,
                };
              });
            }),
            poolByCountry: new Map(
              demand.funding.map((f) => [
                f.countryId,
                Math.max(
                  0,
                  (closingCash.get(publicWallet(f.countryId)) ?? 0) - carriedAside(f.countryId)
                ),
              ])
            ),
          })
        : { payments: [], coverageByCountry: new Map<string, number>() };
    const byPayee = new Map<string, SettlementClose["transfers"][number]>();
    const paid: Record<string, number> = {};
    const bySector: Record<string, number> = {};
    const supportSpentByCountry = new Map<string, number>();
    for (const p of support.payments)
      supportSpentByCountry.set(
        p.countryId,
        (supportSpentByCountry.get(p.countryId) ?? 0) + p.claim
      );
    const poolAfterSupport = new Map<string, number>();
    for (const f of demand.funding) {
      const pool = Math.max(
        0,
        (closingCash.get(publicWallet(f.countryId)) ?? 0) - carriedAside(f.countryId)
      );
      poolAfterSupport.set(
        f.countryId,
        Math.max(0, pool - (supportSpentByCountry.get(f.countryId) ?? 0))
      );
    }
    // Decommissioning grant for capacity retired this turn, from what transition
    // support left of the same unspent public funding, so the pool is never
    // claimed twice and nothing is paid from an empty one.
    const retiredBookBySector: Record<string, number> = {};
    const grantBySector: Record<string, number> = {};
    const grantByCountry = new Map<string, number>();
    const grantShare = input.env.decommissionGrantShare ?? DECOMMISSION_GRANT_DEFAULT_SHARE;
    if (
      grantShare > 0 &&
      idleRetireActive(input.env.idleRetireStage, turn, input.firstFundedTurn, inTransitionWindow)
    ) {
      const claims: DecommissionClaim[] = [];
      for (const corp of lookups.corporations) {
        const owner = sectorIdHex(corp._id);
        const options = {
          windowEndTurn:
            firstFundedTurn != null ? firstFundedTurn + TRANSITION_WINDOW_TURNS : undefined,
          isNpc: corp.ceoType === "npp",
          captive: (input.env.captiveDeliveryStage ?? 0) >= 1,
        };
        for (const sector of lookups.sectorsByCorp.get(owner) ?? []) {
          const sectorId = sectorIdHex(sector._id);
          sectorOwner.set(sectorId, owner);
          const retiredBook =
            (sector.capacityBookAnchor ?? 0) * idleRetireSectorShare(sector, turn, options);
          if (!(retiredBook > 0)) continue;
          retiredBookBySector[sectorId] = retiredBook;
          claims.push({
            sectorId,
            countryId: String(sector.countryId ?? corp.countryId ?? ""),
            claim: retiredBook * Math.min(1, grantShare),
          });
        }
      }
      const grants = decommissionGrant({ claims, poolByCountry: poolAfterSupport });
      for (const g of grants.payments) {
        grantBySector[g.sectorId] = g.claim;
        grantByCountry.set(g.countryId, (grantByCountry.get(g.countryId) ?? 0) + g.claim);
        const owner = sectorOwner.get(g.sectorId)!;
        const from = publicWallet(g.countryId);
        const key = `decommission:${owner}:${from}`;
        const row = byPayee.get(key) ?? {
          reason: "decommission_grant",
          fromAccountId: from,
          toAccountId: owner,
          amountAnchor: 0,
        };
        row.amountAnchor += g.claim;
        byPayee.set(key, row);
      }
    }
    for (const p of support.payments) {
      paid[p.countryId] = (paid[p.countryId] ?? 0) + p.claim;
      bySector[p.sectorId] = (bySector[p.sectorId] ?? 0) + p.claim;
      const owner = sectorOwner.get(p.sectorId)!;
      const from = publicWallet(p.countryId);
      const key = `${owner}:${from}`;
      const row = byPayee.get(key) ?? {
        reason: "transition_support",
        fromAccountId: from,
        toAccountId: owner,
        amountAnchor: 0,
      };
      row.amountAnchor += p.claim;
      byPayee.set(key, row);
    }
    transfers.push(...byPayee.values());
    // What is still left of the public funding after carry, support and grants
    // goes to the same country's households instead of being burned.
    const spillByCountry: Record<string, number> = {};
    if (spillShare > 0) {
      const spillPool = new Map<string, number>();
      for (const [c, pool] of poolAfterSupport)
        spillPool.set(c, Math.max(0, pool - (grantByCountry.get(c) ?? 0)));
      const spillWallets: { accountId: string; countryId: string; wageBill: number }[] = [];
      for (const w of demand.householdWallets.values())
        spillWallets.push({
          accountId: w.accountId,
          countryId: w.countryId,
          wageBill: demand.wageBillByWallet.get(w.accountId) ?? 0,
        });
      const spill = procurementSpill({
        poolByCountry: spillPool,
        wallets: spillWallets,
        share: spillShare,
      });
      for (const p of spill) {
        spillByCountry[p.countryId] = (spillByCountry[p.countryId] ?? 0) + p.amountAnchor;
        transfers.push({
          reason: "procurement_spill",
          fromAccountId: publicWallet(p.countryId),
          toAccountId: p.accountId,
          amountAnchor: p.amountAnchor,
        });
      }
    }
    const deferredCorporateDistributions: SettlementClose["transfers"] = [];
    const closingTransfers =
      input.withholdCorporateTax === true
        ? transfers.filter((transfer) => {
            if (transfer.reason !== "ai_dividend") return true;
            deferredCorporateDistributions.push(transfer);
            return false;
          })
        : transfers;
    return {
      transfers: closingTransfers,
      meta: {
        fundedHost: snapshotFundedHost(hostContext),
        deferredCorporateDistributions,
        paidByCountry: paid,
        supportBySector: bySector,
        retiredBookBySector,
        grantBySector,
        coverageByCountry: Object.fromEntries(support.coverageByCountry),
        publicCarryTarget: carryTargetByCountry,
        ...(groupSettled?.meta ? { groupSupplyRebates: groupSettled.meta } : {}),
        ...(materialCapexSettled
          ? {
              capexEscrowRefundsByCorp: materialCapexSettled.escrowRefundsByCorp,
              capexEscrowRefundsByTreasuryCountry:
                materialCapexSettled.escrowRefundsByTreasuryCountry,
              materialCapexSummary: materialCapexSettled.summary,
            }
          : {}),
        ...(spillShare > 0 ? { procurementSpillByCountry: spillByCountry } : {}),
        ...(tariffs
          ? {
              importTariffs: {
                ...tariffs.meta,
                paidByAccount: Object.fromEntries(tariffs.paidByAccount),
              },
            }
          : {}),
      },
    };
  };

  const [bankDeposits, advanced, configStamped] = await Promise.allSettled([
    (async () => {
      const started = performance.now();
      try {
        return await settleBankDeposits();
      } finally {
        recordPhaseSubstep("fundedProducer.settleBankDeposits", performance.now() - started);
      }
    })(),
    (async () => {
      const started = performance.now();
      try {
        return await advances!;
      } finally {
        recordPhaseSubstep("fundedProducer.advanceFundedStateRuns", performance.now() - started);
      }
    })(),
    configStamps,
  ]);
  if (bankDeposits.status === "rejected") throw bankDeposits.reason;
  if (advanced.status === "rejected") throw advanced.reason;
  if (configStamped.status === "rejected") throw configStamped.reason;
  const hostContext = {
    advanceCtx,
    apply,
    background,
    budgetIdByCountry,
    carryShare,
    closeAtSettlement,
    corpById,
    countryCurrency,
    db,
    demand,
    fundedReceiptOf,
    idleSectorIds,
    input,
    investmentWallet,
    lastOutcome,
    priorPostureAnchors: lastOutcome?.lanePostureAnchors ?? null,
    lookups,
    openingShareByCountry,
    hasBaselineMacroIncome: baselineMacroIncomeByState != null,
    openingTurn,
    publicWallet,
    statePublicWallet,
    statePublicFunded,
    rateOf,
    scopeById,
    shortageOn,
    stateAdvances: advanced.value,
    tariffCollector,
    tariffScopes,
    traders,
    treasuryFunded,
    turn,
    validRevenueShare,
    worldEpoch,
    walletScopes,
    rates,
  };
  return { kind: "context" as const, context: hostContext };
}
export type RunFundedProducerTurnStageContext = Extract<
  Awaited<ReturnType<typeof prepareRunFundedProducerTurn>>,
  { kind: "context" }
>["context"];

export async function runFundedProducerTurn(
  ...args: [db: Db, input: Parameters<typeof prepareRunFundedProducerTurn>[1]]
): Promise<FundedProducerTurnResult> {
  const resumedAt = performance.now();
  const resumed = await resumeFundedProducerTurn(...args);
  recordPhaseSubstep("fundedProducer.resume", performance.now() - resumedAt);
  if (resumed) return resumed;
  const preparedAt = performance.now();
  const pending: Promise<unknown>[] = [];
  const prepared = await prepareRunFundedProducerTurn(...args, pending).finally(() =>
    Promise.all(pending)
  );
  recordPhaseSubstep("fundedProducer.prepare", performance.now() - preparedAt);
  const settled = await settleFundedProducerTurn(prepared.context);
  if (settled.tradeReceipt) {
    applyCrossStateDeliveryCosts(
      settled.receiptsBySectorId,
      settled.tradeReceipt,
      prepared.context.demand.planSector
    );
  }
  return settled;
}

/**
 * End-of-turn transfers from settled profit and closing balances: AI profit
 * (60%, capped by cash) to the households where the company employs, and each
 * operating payee's receipts to the households of its state. Player companies
 * keep their profit; state companies remit through the existing SOE sweep.
 */
export function planFundedClose(input: {
  settledProfitByCorp: ReadonlyMap<string, number>;
  /** Closing cash per account, anchor units. */
  closingCash: ReadonlyMap<string, number>;
  ownerKindByCompany: ReadonlyMap<string, ProfitOwnerKind>;
  householdFor: (corpId: string) => string | null;
  householdForPayee: ReadonlyMap<string, string>;
  corpParty: (id: string) => CloseParty;
  walletParty: (id: string) => CloseParty;
}): CloseTransfer[] {
  const transfers: CloseTransfer[] = [];
  const rows: {
    accountId: string;
    kind: ProfitOwnerKind;
    profit: number;
    cash: number;
    recipientAccountId: string | null;
  }[] = [];
  for (const [accountId, profit] of input.settledProfitByCorp) {
    const kind = input.ownerKindByCompany.get(accountId);
    if (!kind) continue;
    // State companies keep their profit here: the existing SOE sweep remits
    // to the treasury later in the turn, and remitting twice would drain them.
    rows.push({
      accountId,
      kind,
      profit,
      cash: input.closingCash.get(accountId) ?? 0,
      recipientAccountId: kind === "ai" ? input.householdFor(accountId) : null,
    });
  }
  for (const t of distributeProfits(rows))
    transfers.push({
      reason: t.reason,
      amountAnchor: t.amount,
      from: input.corpParty(t.fromAccountId),
      to: input.walletParty(t.toAccountId),
    });
  for (const [payee, household] of input.householdForPayee) {
    const cash = input.closingCash.get(payee) ?? 0;
    if (payee !== household && cash > 0)
      transfers.push({
        reason: "operating_income",
        amountAnchor: cash,
        from: input.walletParty(payee),
        to: input.walletParty(household),
      });
  }
  return transfers;
}

/** A configured sales-advance revenue share is used only inside (0, 1]. */
function validRevenueShare(share: number | undefined): share is number {
  return typeof share === "number" && Number.isFinite(share) && share > 0 && share <= 1;
}

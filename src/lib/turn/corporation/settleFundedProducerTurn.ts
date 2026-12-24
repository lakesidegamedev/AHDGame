import { sectorIdHex } from "./sectorTurnSharedCache";
import { loadResetTreasuryCashTargets } from "@/lib/resetFinance/treasuryTarget";
import {
  attachMaterialCapexTailFields,
  buildCapexEscrowRefundMoves,
  buildCapexTreasuryEscrowRefundMoves,
} from "./materialCapexTurn";
import { setImmediate } from "node:timers/promises";
import { regionalGovernmentPurchases } from "@/lib/market/producerMarket/regionalGovernmentPurchases";
import { logger } from "@/lib/observability/logger";
import {
  householdSpendingPowerMintedForTurn,
  newHouseholdIncomeMintedForTurn,
} from "@/lib/moneySupply/newHouseholdIncomeMinted";
import {
  newHouseholdIncomeAuditWarning,
  newHouseholdIncomeRecord,
  type NewHouseholdIncomeRow,
} from "@/lib/market/producerMarket/newHouseholdIncomeRules";
import {
  backgroundSpendForReceipt,
  summarizeBinaryReceiptFills,
  wideEconomyLaneShortage,
  wideEconomyLaneSurplus,
} from "@/lib/market/producerMarket/wideEconomyRules";
import {
  COMPANY_BOOKS_KEPT_TURNS,
  companyBooksId,
  producerMarketCompanyBooksCollection,
  type ProducerMarketCompanyBookRow,
  type ProducerMarketCompanyBooksDoc,
} from "@/lib/db/repositories/producerMarketCompanyBooks";
import {
  marketAttributionGaps,
  scaleUnits,
  type CountryBookAttribution,
} from "@/lib/market/producerMarket/marketAttributionRules";

/** A book row's attributed splits, on the price phase's basis. */
function attributedBook(a: CountryBookAttribution | undefined) {
  if (!a) return {};
  return {
    supplyBy: scaleUnits(a.supplyBy, TURNS_PER_DAY),
    demandBy: scaleUnits(a.demandBy, TURNS_PER_DAY),
    requestedBy: scaleUnits(a.requestedBy, TURNS_PER_DAY),
    filledBy: scaleUnits(a.filledBy, TURNS_PER_DAY),
    ...(a.carriedStock ? { carriedStock: a.carriedStock * TURNS_PER_DAY } : {}),
  };
}
import type { FundedProducerTurnResult } from "@/lib/turn/corporation/fundedProducerTurn";
import { nextPostureAnchors } from "@/lib/market/producerMarket/postureAnchorRules";
import { HOUSEHOLD_SAVINGS_DRAW_SHARE } from "@/lib/market/producerMarket/householdSpendRules";
import { markStrugglingTransitionSectors } from "@/lib/turn/corporation/transitionStruggling";

import { ObjectId, type AnyBulkWriteOperation, type Collection, type Document } from "mongodb";

import type { CorporateSector } from "@/lib/db/types/corporation";

import { TURNS_PER_DAY } from "@/lib/constants/turnTime";

import {
  backgroundReturnMoves,
  investmentReturnMoves,
  batchProducerMoves,
  statePublicReturnMoves,
  treasuryPublicReturnMoves,
  publicReturnMoves,
  type StateBudgetCashSource,
} from "@/lib/market/producerMarket/liveFundingRules";
import { stateBudgetKey } from "@/lib/turn/corporation/publicTransitDemand";

import type { FundedReceipt } from "@/lib/market/producerMarket/fundedSectorRules";
import {
  fundedDemandThrottle,
  fundedInputThroughput,
} from "@/lib/market/producerMarket/fundedSectorRules";

import {
  fundedLedgerRows,
  wideEconomyPricingOn,
} from "@/lib/market/producerMarket/fundedLedgerRules";

import type { FundedCountryBookRow } from "@/lib/market/producerMarket/fundedBookRules";

import {
  fundedBuildOps,
  publishIdleProducerSectors,
  type SettlementClose,
} from "@/lib/market/producerMarket/settlement";
import {
  recordLevyReceipts,
  sweepBatches,
  tariffSweepMoves,
  type TariffClose,
} from "@/lib/turn/corporation/fundedTariffs";

import { capCarry, carryTotal, type LineCarry } from "@/lib/market/producerMarket/publicCarryRules";

import {
  absoluteStreak,
  noRepeatIncrement,
  settledSectorCounterUpdate,
  settledZeroSalesStep,
} from "./settledSectorCounters";
import {
  offtakeUnits,
  type CaptiveProduct,
} from "@/lib/market/producerMarket/captiveDeliveryRules";
import { bookPressure, plantPressure } from "@/lib/market/producerMarket/shortageGrowthRules";
import { LOCAL_OVERSUPPLY_RATIO } from "@/lib/market/producerMarket/shortageAskRules";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";
import {
  fundedRecipePressure,
  type PressurePlant,
  type MothballedRecipePlant,
} from "@/lib/market/producerMarket/fundedRestartRules";

import { laneKeyOf } from "@/lib/market/producerMarket/laneKey";
import { fundedLowSaleStreakStep, fundedTakenShare } from "@/lib/turn/npp/rules/fundedSellThrough";

import { returnStateRunAdvances } from "@/lib/turn/corporation/stateRunAdvance";
import { backgroundTradeOutcomes } from "@/lib/market/producerMarket/backgroundTradeRules";
import { recordBackgroundTrade } from "@/lib/turn/corporation/backgroundTraders";
import { runCorporationProducerMarket } from "@/lib/turn/corporation/producerMarketPhase";

import {
  DEMAND_CURVE_PRICE_SENSITIVITY,
  sellerPreferenceFactor,
} from "@/lib/market/producerMarket/demandCurveRules";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import {
  persistFundedGroupSupplySummaries,
  prepareFundedGroupSupplyContext,
  readFundedGroupCloseMeta,
} from "@/lib/turn/corporation/fundedGroupSupplyHost";
import { partitionBulkOpsById } from "@/lib/turn/corporation/partitionedBulkWrite";
import { runInLanes } from "@/lib/turn/settlementLanes";

import { producerHouseholdSourceCollection } from "@/lib/db/repositories/producerHouseholdSource";
import { producerPublicCarryCollection } from "@/lib/db/repositories/producerPublicCarry";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";
import { producerMarketOutcomesCollection } from "@/lib/db/repositories/producerMarketOutcomes";
import { fundedBuyerDemandRows } from "@/lib/market/producerMarket/fundedBuyerDemandRules";
import { runStockRetailTurnFromFundedSettlement } from "@/lib/stores/stockRetailTurn";
import { recordPhaseSubstep } from "@/lib/observability/phaseSubsteps";
import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";
import type { RunFundedProducerTurnStageContext } from "@/lib/turn/corporation/fundedProducerTurn";
import type { FundedDeliveryAgreement } from "./rules/contractFundedDeliveries";

const contractPairsByLookups = new WeakMap<object, readonly FundedDeliveryAgreement[]>();

export function registerFundedContractPairs(
  lookups: object,
  agreements: readonly FundedDeliveryAgreement[]
): void {
  contractPairsByLookups.set(lookups, agreements);
}
import type { DemandScaleRampCountryState } from "@/lib/market/producerMarket/rules/demandScaleRamp";
import {
  confirmedSpendingPowerTransfersAnchor,
  type DemandScaleRampCountryTelemetryRecord,
} from "@/lib/turn/corporation/demandScaleRampTurn";

export async function writeFundedTurnBatches<T extends Document>(
  collection: Collection<T>,
  ops: AnyBulkWriteOperation<T>[]
): Promise<void> {
  const batchCount = Math.ceil(ops.length / 500);
  if (batchCount === 0) return;
  const batches = batchCount > 1 ? partitionBulkOpsById(ops, batchCount) : null;
  if (!batches) {
    await collection.bulkWrite(ops, { ordered: false });
    return;
  }
  await runInLanes(batches, 8, async (batch) => {
    await collection.bulkWrite(batch, { ordered: false });
  });
}

export { backgroundSpendForReceipt };

export async function settleFundedProducerTurn(
  context: RunFundedProducerTurnStageContext
): Promise<FundedProducerTurnResult> {
  // The funded host already created these wallets. Let the market reject any missing rate.
  const walletsWithoutRates: typeof context.walletScopes = [];
  for (const scope of context.walletScopes) {
    const rate = context.rates.get(scope.currency);
    if (rate == null || !Number.isFinite(rate) || rate <= 0) walletsWithoutRates.push(scope);
  }
  let marketFirstAccountSet: Set<string> | undefined;
  let marketFirstAccounts: string[] | undefined;
  if (context.input.env.ownSitesFirst) {
    marketFirstAccountSet = new Set<string>();
    marketFirstAccounts = [];
    for (const c of context.lookups.corporations) {
      if (c.internalSupplyPolicy?.priority === "market") {
        const hex = c._id.toHexString();
        marketFirstAccountSet.add(hex);
        marketFirstAccounts.push(hex);
      }
    }
    marketFirstAccounts.sort();
  }
  const nonStateAccountIds: string[] = [];
  for (const [id, kind] of context.demand.ownerKindByCompany) {
    if (kind !== "state") nonStateAccountIds.push(id);
  }
  const deferCorporateCreditsFor = context.input.withholdCorporateTax
    ? new Set(nonStateAccountIds)
    : new Set<string>();
  nonStateAccountIds.sort();
  let preferenceByAccount: Record<string, number> | undefined;
  if ((context.input.env.sellerPreferenceStage ?? 0) >= 2) {
    preferenceByAccount = {};
    for (const c of context.lookups.corporations) {
      preferenceByAccount[c._id.toHexString()] = sellerPreferenceFactor(
        c.brandLoyalty,
        c.averageQuality
      );
    }
  }
  const groupSupplyPlan = prepareFundedGroupSupplyContext(context, marketFirstAccountSet);

  const settled = await runCorporationProducerMarket(context.db, {
    recoveryChecked: true,
    worldEpoch: context.worldEpoch,
    turn: context.turn,
    corporations: context.lookups.corporations,
    deferCorporateCreditsFor,
    prepare: () => context.demand.preparedSectors,
    walletScopes: walletsWithoutRates,
    rates: context.rates,
    demand: {
      contractPairs: contractPairsByLookups.get(context.lookups),
      ...(groupSupplyPlan.reservations.length > 0
        ? { inputReservations: groupSupplyPlan.reservations }
        : {}),
      ...(context.demand.electricityNetwork
        ? { electricityNetwork: context.demand.electricityNetwork }
        : {}),
      households: context.demand.households,
      // Marketing budgets keep their legacy settlement to media sellers this
      // turn; buying them here as well would spend each budget twice.
      externalOrders: [
        ...context.demand.publicBuyerOrders,
        ...(context.demand.statePublicBuyerOrders ?? []),
        ...context.demand.investmentBuyerOrders,
        ...context.demand.backgroundOrders,
      ],
      ...((context.demand.wideEconomyOrders?.length ?? 0) +
        (context.demand.wideEconomyOffers?.length ?? 0) >
      0
        ? {
            residualOrders: context.demand.wideEconomyOrders ?? [],
            residualOffers: context.demand.wideEconomyOffers ?? [],
            // Background countries' imports may fall back on it too, after home buyers.
            residualExportBuyers: context.traders.map((t) => t.accountId),
            ...((context.demand.wideEconomyBoostOffers?.length ?? 0) > 0
              ? { residualBoostOffers: context.demand.wideEconomyBoostOffers }
              : {}),
          }
        : {}),
      ...(context.demand.backgroundOffers.length > 0
        ? { externalOffers: context.demand.backgroundOffers }
        : {}),
      inputRoutes: context.demand.inputRoutes,
      ...(context.demand.importTariffs ? { importTariffs: context.demand.importTariffs } : {}),
      spilloverShare: context.input.env.spilloverShare,
      storeMarkup: context.input.env.storeMarkup,
      ownSitesFirst: context.input.env.ownSitesFirst,
      // An explicit "market first" supply priority is honoured (issue 5505): own
      // sites get no head start for these companies. Unset keeps own sites first.
      ...(marketFirstAccounts ? { marketFirstAccounts } : {}),
      stockCoverTurns: context.input.env.stockCoverTurns,
      ...(context.input.env.salesAdvanceAtClearing ? { salesAdvanceAtClearing: true } : {}),
      ...((0, context.validRevenueShare)(context.input.env.salesAdvanceRevenueShare)
        ? { salesAdvanceRevenueShare: context.input.env.salesAdvanceRevenueShare }
        : {}),
      ...(context.input.env.restartProbes ? { restartProbes: true } : {}),
      ...(context.demand.consumerEconomyActive ? { resilientProfitability: true } : {}),
      ...((context.input.env.householdIncomeSpendStage ?? 0) >= 1
        ? {
            householdIncomeSpend: {
              savingsDrawShare:
                context.input.env.householdSavingsDrawShare ?? HOUSEHOLD_SAVINGS_DRAW_SHARE,
            },
          }
        : {}),
      ...((context.input.env.captiveDeliveryStage ?? 0) >= 2 ? { captiveShortValue: true } : {}),
      ...((context.input.env.captiveDeliveryStage ?? 0) >= 3 ? { captiveMarketValue: true } : {}),
      ...(context.input.env.ownSiteValuationCredit ? { ownSiteValuationCredit: true } : {}),
      ...((context.input.env.sellerPreferenceStage ?? 0) >= 1
        ? {
            demandCurve: {
              priceSensitivity: DEMAND_CURVE_PRICE_SENSITIVITY,
              // Stage 1 weighs price alone; stage 2 adds brand and quality.
              preferenceByAccount: preferenceByAccount ?? {},
            },
          }
        : {}),
      ...((context.input.env.askBuyerTieStage ?? 0) >= 1 ? { askBuyerTieBreak: true } : {}),
      ...((context.input.env.askBuyerTieStage ?? 0) >= 2 ? { askCompetitorsMatch: true } : {}),
      ...((context.input.env.shortageAskStage ?? 0) >= 1 && context.lastOutcome?.bookPressure
        ? (() => {
            const localOversuppliedByStateCommodity: Record<string, boolean> = {};
            const stateBalances = context.lookups.rawStateBalances;
            if (stateBalances) {
              for (const [stateId, commodities] of stateBalances) {
                for (const [commodity, bal] of commodities) {
                  if (commodity !== "energy" && !isStateScopedCommodity(commodity)) continue;
                  if (bal.demand > 0 && bal.supply > bal.demand * LOCAL_OVERSUPPLY_RATIO) {
                    localOversuppliedByStateCommodity[`${stateId}|${commodity}`] = true;
                  }
                }
              }
            }
            return {
              shortageAsk: {
                pressureByLane: context.lastOutcome.bookPressure,
                advertisingFromClearing: true,
                ...(Object.keys(localOversuppliedByStateCommodity).length > 0
                  ? { localOversuppliedByStateCommodity }
                  : {}),
                ...(context.input.env.shortageAskMaxStep != null
                  ? { maxStep: context.input.env.shortageAskMaxStep }
                  : {}),
                ...(context.input.env.priceMaxMultiplier != null
                  ? { maxMultiplier: context.input.env.priceMaxMultiplier }
                  : {}),
              },
            };
          })()
        : {}),
      ...(context.lastOutcome?.laneClearingPrices
        ? { clearingPriceByLane: context.lastOutcome.laneClearingPrices }
        : {}),
      ...(context.lastOutcome?.lanePostureAnchors
        ? { postureAnchorByLane: context.lastOutcome.lanePostureAnchors }
        : {}),
      // Private companies (player and AI) may owe wages and site bills to keep
      // running; state companies run on the treasury advance above instead.
      credit: {
        accountIds: nonStateAccountIds,
        ...(context.input.env.creditRunTurns != null
          ? { runTurns: context.input.env.creditRunTurns }
          : {}),
        ...(context.input.env.creditStuckTurns != null
          ? { stuckTurns: context.input.env.creditStuckTurns }
          : {}),
      },
      ...(context.demand.electricityNetwork
        ? { countryOfProducer: (id: string) => context.demand.planCountry.get(id) }
        : {}),
      ...((context.input.env.fundedBookStage ?? 0) >= 1
        ? {
            countryOfProducer: (id: string) => context.demand.planCountry.get(id),
            trackCountryBooks: true,
          }
        : {}),
    },
    close: context.closeAtSettlement,
    sectorTailFields: (result, openingSectors, targets, capacities, byProducer) => {
      const retired =
        (result.close?.meta?.retiredBookBySector as Record<string, number> | undefined) ?? {};
      const grants =
        (result.close?.meta?.grantBySector as Record<string, number> | undefined) ?? {};
      const captive = (context.input.env.captiveDeliveryStage ?? 0) >= 1;
      const fields: Record<string, Record<string, unknown>> = {};
      for (const target of targets) {
        const id = target.sectorId;
        const producer = byProducer.get(target.producerId)!;
        const opening = openingSectors.get(id)!;
        const zeroStep = settledZeroSalesStep(producer, captive);
        const taken = fundedTakenShare(
          {
            producerSettlement: {
              soldUnits: producer.soldUnits,
              offeredUnits: producer.offeredUnits,
              products: producer.products,
              worldEpoch: context.worldEpoch,
              turn: context.turn,
            },
          },
          context.worldEpoch
        );
        const lowStep = fundedLowSaleStreakStep(taken);
        const field: Record<string, unknown> = {
          "producerSettlement.zeroSalesCounted": true,
          demandThrottleFactor: fundedDemandThrottle(producer.soldUnits, producer.offeredUnits),
          producerZeroSalesTurns: absoluteStreak(opening.producerZeroSalesTurns, zeroStep),
          fundedLowSaleTurns: absoluteStreak(opening.fundedLowSaleTurns, lowStep),
        };
        Object.assign(field, fundedInputThroughput(producer));
        if (retired[id] !== undefined) {
          field.lastDecommission = {
            turn: context.turn,
            retiredBookAnchor: retired[id],
            grantAnchor: grants[id] ?? 0,
          };
        }
        fields[id] = field;
      }
      attachMaterialCapexTailFields({
        fields,
        materialCapexTurn: context.demand.materialCapexTurn,
        result,
        turn: context.turn,
        investmentWallet: context.investmentWallet,
        targets,
        capacities,
      });
      return Object.assign(fields, {
        idleSectorPublication: {
          sectorIds: context.idleSectorIds.join(","),
          openingTurn: context.openingTurn,
          buildFactor: context.input.env.shortageBuildFactor,
        },
      });
    },
  });

  const publishedAt = performance.now();
  try {
    return await publishFundedProducerTurn(context, settled);
  } finally {
    recordPhaseSubstep("fundedProducer.postMarket", performance.now() - publishedAt);
  }
}

export type PublishedProducerMarket = Awaited<ReturnType<typeof runCorporationProducerMarket>>;
export type FundedPublicationContext = Pick<
  RunFundedProducerTurnStageContext,
  | "db"
  | "turn"
  | "worldEpoch"
  | "lookups"
  | "advanceCtx"
  | "stateAdvances"
  | "corpById"
  | "openingTurn"
  | "idleSectorIds"
  | "scopeById"
  | "traders"
  | "background"
  | "openingShareByCountry"
  | "shortageOn"
  | "carryShare"
  | "publicWallet"
  | "investmentWallet"
  | "tariffCollector"
  | "tariffScopes"
  | "countryCurrency"
  | "rateOf"
  | "treasuryFunded"
  | "budgetIdByCountry"
  | "apply"
  | "input"
  | "fundedReceiptOf"
> & {
  /** Per-state public transport buyer wallet (absent on older recovery snapshots). */
  statePublicWallet?: (countryId: string, stateId: string) => string;
  /** Canonical state/regional cash source per `${countryId}:${stateId}` funded this turn. */
  statePublicFunded?: ReadonlyMap<string, StateBudgetCashSource> | null;
  /** Last turn's posture anchors; null or absent seeds the next ones from this turn's clearing. */
  priorPostureAnchors?: Readonly<Record<string, number>> | null;
  hasBaselineMacroIncome?: boolean;
  zeroSalesPreviouslyPublished?: boolean;
  deferAfterTurn?: typeof deferAfterTurn;
  demand: Pick<
    RunFundedProducerTurnStageContext["demand"],
    | "headcountBySectorId"
    | "backgroundOffers"
    | "backgroundOrders"
    | "firstWalletByCorp"
    | "planSector"
    | "householdSource"
  > & {
    funding: { countryId: string }[];
    stateTransportFunding?: { countryId: string; stateId: string }[];
    investmentFunding: { countryId: string }[];
    consumerMacroIncomeByState?: ReadonlyMap<string, number>;
    publicShareByCountry?: Record<string, { share: number }>;
    nextEquityDividendsInByCurrency?: Readonly<Record<string, number>>;
    nextBondCouponsInByCurrency?: Readonly<Record<string, number>>;
    nextHouseholdBankDepositByState?: Readonly<Record<string, number>>;
    nextDemandScaleRampByCountry?: Readonly<Record<string, DemandScaleRampCountryState>>;
    nextDemandScaleRampShadowByCountry?: Readonly<Record<string, DemandScaleRampCountryState>>;
    demandScaleRampTelemetry?: Readonly<Record<string, DemandScaleRampCountryTelemetryRecord>>;
    /** New household income paid this turn (absent on older recovery snapshots). */
    newHouseholdIncome?: readonly NewHouseholdIncomeRow[];
  };
};

async function timedTail<T>(name: string, run: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    return await run();
  } finally {
    recordPhaseSubstep(`fundedProducer.tail.${name}`, performance.now() - started);
  }
}

function startFundedPublication(context: FundedPublicationContext) {
  const plannedNewIncome = context.demand.newHouseholdIncome;
  type ScopeEntry = typeof context.scopeById extends Map<string, infer V> ? V : never;
  const wideEconomyWallets: [string, ScopeEntry][] = [];
  const returnWalletSet = new Set<string>();
  for (const entry of context.scopeById) {
    if (entry[1].kind === "wideEconomy") {
      wideEconomyWallets.push(entry);
      returnWalletSet.add(entry[0]);
    }
  }
  // Return the observed cash so the debit guard sees the same balance as the plan.
  const publicReturnWallets: { countryId: string; id: string }[] = [];
  for (const f of context.demand.funding) {
    const id = (0, context.publicWallet)(f.countryId);
    publicReturnWallets.push({ countryId: f.countryId, id });
    returnWalletSet.add(id);
  }
  const investmentReturnWallets: { countryId: string; id: string }[] = [];
  for (const f of context.demand.investmentFunding) {
    const id = (0, context.investmentWallet)(f.countryId);
    investmentReturnWallets.push({ countryId: f.countryId, id });
    returnWalletSet.add(id);
  }
  const statePublicReturnWallets: { countryId: string; stateId: string; id: string }[] = [];
  if (context.statePublicWallet && context.demand.stateTransportFunding?.length) {
    for (const s of context.demand.stateTransportFunding) {
      const id = context.statePublicWallet(s.countryId, s.stateId);
      statePublicReturnWallets.push({ countryId: s.countryId, stateId: s.stateId, id });
      returnWalletSet.add(id);
    }
  }
  for (const t of context.traders) returnWalletSet.add(t.accountId);
  for (const id of context.tariffCollector.values()) returnWalletSet.add(id);
  const returnWalletIds = [...returnWalletSet];
  // Corporation returns, sector writes and wallet reads touch separate documents.
  const returned = Promise.allSettled([
    timedTail("returnStateRunAdvances", async () => {
      const closingCash = new Map<string, number>();
      const advances = await returnStateRunAdvances(
        context.db,
        context.advanceCtx,
        context.stateAdvances,
        closingCash
      );
      if (advances.size === 0) return;
      for (const [id, cash] of closingCash) {
        if (!advances.has(id)) continue;
        const corp = context.corpById.get(id);
        if (corp) corp.liquidCapital = cash;
      }
    }),
  ]);
  const walletRead =
    returnWalletIds.length > 0
      ? producerEconomyAccountsCollection<{ _id: string; cash: number }>(context.db)
          .find({ _id: { $in: returnWalletIds } }, { projection: { cash: 1 } })
          .batchSize(500)
          .toArray()
      : Promise.resolve([] as { _id: string; cash: number }[]);
  const householdAudit = Promise.allSettled([
    Promise.all([
      context.demand.nextDemandScaleRampByCountry
        ? confirmedSpendingPowerTransfersAnchor(context.db, context.worldEpoch, context.turn)
        : 0,
      plannedNewIncome ? newHouseholdIncomeMintedForTurn(context.db, context.turn) : undefined,
      plannedNewIncome ? householdSpendingPowerMintedForTurn(context.db, context.turn) : undefined,
    ] as const),
  ]);
  return {
    plannedNewIncome,
    wideEconomyWallets,
    publicReturnWallets,
    investmentReturnWallets,
    statePublicReturnWallets,
    returned,
    walletRead,
    householdAudit,
    drained: Promise.allSettled([returned, walletRead, householdAudit]),
  };
}

export async function publishFundedProducerTurn(
  context: FundedPublicationContext,
  settled: PublishedProducerMarket
): Promise<FundedProducerTurnResult> {
  const early = startFundedPublication(context);
  const pending: Promise<unknown>[] = [early.drained];
  try {
    // Let the driver dispatch the reads before entering the synchronous tail.
    await setImmediate();
    return await completeFundedPublication(context, settled, early, pending);
  } finally {
    await Promise.allSettled(pending);
  }
}

async function completeFundedPublication(
  context: FundedPublicationContext,
  settled: PublishedProducerMarket,
  early: ReturnType<typeof startFundedPublication>,
  pending: Promise<unknown>[]
): Promise<FundedProducerTurnResult> {
  const {
    plannedNewIncome,
    wideEconomyWallets,
    publicReturnWallets,
    investmentReturnWallets,
    statePublicReturnWallets,
    returned,
    walletRead,
    householdAudit,
  } = early;
  let tailAt = performance.now();
  const markTail = (name: string) => {
    const now = performance.now();
    recordPhaseSubstep(`fundedProducer.tail.${name}`, now - tailAt);
    tailAt = now;
  };
  const requireFulfilled = async (pending: Promise<PromiseSettledResult<unknown>[]>) => {
    for (const result of await pending) if (result.status === "rejected") throw result.reason;
  };
  const treasuryFunded = context.treasuryFunded;
  const groupRebates = readFundedGroupCloseMeta(settled.result.close?.meta);
  const supportBySector =
    (settled.result.close?.meta?.supportBySector as Record<string, number> | undefined) ?? {};
  const retiredBookBySector =
    (settled.result.close?.meta?.retiredBookBySector as Record<string, number> | undefined) ?? {};
  const grantBySector =
    (settled.result.close?.meta?.grantBySector as Record<string, number> | undefined) ?? {};
  const sectorUpdates: AnyBulkWriteOperation<CorporateSector>[] = [];
  if (!settled.result.sectorTailCoalesced) {
    for (const id in retiredBookBySector) {
      sectorUpdates.push({
        updateOne: {
          filter: { _id: new ObjectId(id) },
          update: {
            $set: {
              lastDecommission: {
                turn: context.turn,
                retiredBookAnchor: retiredBookBySector[id],
                grantAnchor: grantBySector[id] ?? 0,
              },
            },
          },
        },
      });
    }
  }
  const receiptsBySectorId = new Map<string, FundedReceipt>();
  const advertisingProducts = new Map<
    string,
    import("@/lib/politicalMedia/market").FundedAdvertisingProduct
  >();
  const legacyTail = !settled.result.sectorTailCoalesced;
  const throttleBySectorId = legacyTail ? new Map<string, number>() : undefined;
  const throughputBySectorId = legacyTail
    ? new Map<string, ReturnType<typeof fundedInputThroughput>>()
    : undefined;
  const captiveOn = (context.input.env.captiveDeliveryStage ?? 0) >= 1;
  // Current receipts already include both absolute streaks. Only a legacy
  // counter update needs own-site deliveries after settlement.
  const offtakeBySectorId = legacyTail && captiveOn ? new Map<string, number>() : undefined;
  // Report the crew share billed after input shortages.
  const headcountBySectorId = new Map(context.demand.headcountBySectorId);
  const sellThroughBySectorId = legacyTail ? new Map<string, number | null>() : undefined;
  for (const sector of settled.closingSectors) {
    const id = sector._id.toHexString();
    const r = sector.producerSettlement;
    const billed =
      r && r.worldEpoch === context.worldEpoch && r.turn === context.turn
        ? r.billedRunShare
        : undefined;
    const planned = headcountBySectorId.get(id);
    if (billed != null && planned)
      headcountBySectorId.set(id, {
        desiredWorkers: Math.round(planned.desiredWorkers * billed),
        workers: Math.round(planned.workers * billed),
      });
    if (r && r.worldEpoch === context.worldEpoch && r.turn === context.turn) {
      offtakeBySectorId?.set(
        id,
        offtakeUnits(r as { soldUnits?: number; products?: CaptiveProduct[] })
      );
      if (sector.sectorType === "media" && r.products) {
        for (let i = 0; i < r.products.length; i++) {
          const p = r.products[i];
          if (p.commodity === "advertising") {
            advertisingProducts.set(id, p);
            break;
          }
        }
      }
      receiptsBySectorId.set(
        id,
        (0, context.fundedReceiptOf)(r, supportBySector[id] ?? 0, groupRebates?.forSector(id))
      );
      throttleBySectorId?.set(id, fundedDemandThrottle(r.soldUnits, r.offeredUnits));
      throughputBySectorId?.set(id, fundedInputThroughput(r));
      sellThroughBySectorId?.set(
        id,
        fundedTakenShare({ producerSettlement: r }, context.worldEpoch)
      );
    }
  }
  // Stamp the funded counters together so legacy telemetry cannot overwrite them.
  const sectorDocs = corporateSectorsCollection(context.db);
  if (legacyTail) {
    for (const [id, receipt] of receiptsBySectorId) {
      const soldUnits = offtakeBySectorId?.get(id) ?? receipt.soldUnits;
      const throttle = throttleBySectorId?.get(id) ?? 1;
      const throughput = throughputBySectorId?.get(id) ?? fundedInputThroughput(null);
      // Hold the streak on a zero-output turn so AI mothballing measures sales demand.
      sectorUpdates.push({
        updateOne: {
          filter: {
            _id: new ObjectId(id),
            "producerSettlement.worldEpoch": context.worldEpoch,
            "producerSettlement.turn": context.turn,
            "producerSettlement.zeroSalesCounted": { $ne: true },
          },
          update: settledSectorCounterUpdate(
            {
              "producerSettlement.zeroSalesCounted": true,
              demandThrottleFactor: throttle,
              ...throughput,
            },
            soldUnits > 0
              ? "reset"
              : receipt.producedUnits > 0 && !context.zeroSalesPreviouslyPublished
                ? "increment"
                : "hold",
            noRepeatIncrement(
              fundedLowSaleStreakStep(sellThroughBySectorId?.get(id) ?? null),
              context.zeroSalesPreviouslyPublished === true
            )
          ),
        },
      });
    }
  }
  const buildFactor = context.input.env.shortageBuildFactor;
  const buildSpeedupOn = typeof buildFactor === "number" && buildFactor > 0 && buildFactor < 1;
  const restartOn = (context.input.env.fundedRestartStage ?? 0) >= 1;
  const pressureNow =
    context.shortageOn || restartOn || buildSpeedupOn
      ? bookPressure(settled.result.orderOutcomes ?? [])
      : undefined;
  const pressureByBookNow = pressureNow ? new Map(Object.entries(pressureNow)) : undefined;
  const sectorsWritten = Promise.allSettled(
    settled.result.sectorWritesCoalesced
      ? []
      : [
          timedTail("corporateSectorsWrites", async () => {
            if (buildSpeedupOn)
              sectorUpdates.push(
                ...(fundedBuildOps(
                  settled.closingSectors,
                  pressureByBookNow,
                  context.turn,
                  buildFactor
                ) as AnyBulkWriteOperation<CorporateSector>[])
              );
            const writes = await Promise.allSettled([
              writeFundedTurnBatches(sectorDocs, sectorUpdates),
              publishIdleProducerSectors(context.db, context.worldEpoch, context.turn, {
                ids: context.idleSectorIds,
                openingTurn: context.openingTurn,
              }),
            ]);
            for (const write of writes) if (write.status === "rejected") throw write.reason;
          }),
        ]
  );
  pending.push(sectorsWritten);
  const receipt = settled.result.tradeReceipt;
  const backgroundAccounts = new Set(context.traders.map((trader) => trader.accountId));
  const binaryFills = summarizeBinaryReceiptFills(
    receipt,
    backgroundAccounts,
    wideEconomyWallets.length > 0
  );
  const tariffMeta = settled.result.close?.meta?.importTariffs as
    (TariffClose["meta"] & { paidByAccount: Record<string, number> }) | undefined;
  const tariffPaidBy = tariffMeta?.paidByAccount ?? {};
  const backgroundTrade =
    context.traders.length > 0
      ? (() => {
          const openingCash = new Map<string, number>();
          for (const a of settled.openingAccounts) openingCash.set(a.id, a.cash);
          const closingCash = new Map<string, number>();
          for (const a of settled.result.accounts) {
            closingCash.set(a.id, a.cash + (tariffPaidBy[a.id] ?? 0));
          }
          return backgroundTradeOutcomes({
            economies: context.traders,
            offers: context.demand.backgroundOffers,
            orders: context.demand.backgroundOrders,
            openingCash,
            closingCash,
            spentByAccount:
              binaryFills?.spent ?? backgroundSpendForReceipt(receipt, backgroundAccounts),
          });
        })()
      : null;
  const {
    consumerMacroIncomeByState,
    householdSource,
    nextEquityDividendsInByCurrency,
    nextBondCouponsInByCurrency,
    nextHouseholdBankDepositByState,
    nextDemandScaleRampByCountry,
    nextDemandScaleRampShadowByCountry,
    publicShareByCountry,
  } = context.demand;
  const householdSourceSet: Record<string, unknown> = {};
  const householdSourceOnInsert: Record<string, unknown> = {};
  if (householdSource && context.openingShareByCountry?.size === 0) {
    householdSourceOnInsert.shareByCountry = householdSource.currentShares;
    if (consumerMacroIncomeByState?.size)
      householdSourceOnInsert.baselineMacroIncomeByState = Object.fromEntries(
        consumerMacroIncomeByState
      );
  } else if (context.hasBaselineMacroIncome === false && consumerMacroIncomeByState?.size) {
    householdSourceSet.baselineMacroIncomeByState = Object.fromEntries(consumerMacroIncomeByState);
    if (publicShareByCountry)
      householdSourceOnInsert.shareByCountry = Object.fromEntries(
        Object.entries(publicShareByCountry).map(([country, row]) => [country, row.share])
      );
  }
  for (const [field, values] of Object.entries({
    floatDividendsBaselineByCurrency: nextEquityDividendsInByCurrency,
    floatCouponsBaselineByCurrency: nextBondCouponsInByCurrency,
    householdBankDepositByState: nextHouseholdBankDepositByState,
    demandScaleRampByCountry: nextDemandScaleRampByCountry,
    demandScaleRampShadowByCountry: nextDemandScaleRampShadowByCountry,
  })) {
    if (values && Object.keys(values).length > 0) householdSourceSet[field] = values;
  }
  const sourceWrites = Promise.allSettled([
    backgroundTrade
      ? timedTail("recordBackgroundTrade", () =>
          recordBackgroundTrade(context.db, context.turn, context.traders, backgroundTrade)
        )
      : undefined,
    Object.keys(householdSourceOnInsert).length > 0 || Object.keys(householdSourceSet).length > 0
      ? timedTail("producerHouseholdSource", () =>
          producerHouseholdSourceCollection<{ _id: string }>(context.db).updateOne(
            { _id: context.worldEpoch },
            {
              $setOnInsert: {
                ...householdSourceOnInsert,
                worldEpoch: context.worldEpoch,
                turn: context.turn,
                at: new Date(),
              },
              $set: householdSourceSet,
            },
            { upsert: true }
          )
        )
      : undefined,
  ]);
  pending.push(sourceWrites);
  for (const sectorId of context.idleSectorIds)
    if (!receiptsBySectorId.has(sectorId))
      receiptsBySectorId.set(sectorId, { revenue: 0, profit: 0, producedUnits: 0, soldUnits: 0 });
  const settledProfitByCorp = new Map<string, number>();
  for (const [id, o] of settled.operatingByCorporation) {
    settledProfitByCorp.set(id, o.profit + (groupRebates?.netDeltaByCorp[id] ?? 0));
  }

  const sectorState = new Map<string, string>();
  for (const corp of context.lookups.corporations)
    for (const sector of context.lookups.sectorsByCorp.get(sectorIdHex(corp._id)) ?? [])
      sectorState.set(sectorIdHex(sector._id), sector.stateId);
  const stateOfWallet = (id: string) => context.scopeById.get(id)?.stateId ?? null;
  const nationalPublicDemandOn = (context.input.env.nationalPublicDemandStage ?? 0) >= 1;
  const backgroundCountryOf = new Map<string, string>();
  for (const t of context.traders) backgroundCountryOf.set(t.accountId, t.countryId);
  const products: Parameters<typeof fundedLedgerRows>[0]["products"][number][] = [];
  for (const p of settled.result.producers)
    for (const x of p.products)
      products.push({
        producerId: p.id,
        commodity: x.commodity,
        book: x.book,
        offeredUnits: x.offeredUnits,
      });
  for (const o of context.demand.backgroundOffers) {
    const prod: (typeof products)[number] = {
      producerId: o.accountId,
      commodity: o.commodity,
      book: o.book,
      offeredUnits: o.units,
    };
    if (o.countryId) prod.countryId = o.countryId;
    products.push(prod);
  }
  if (wideEconomyPricingOn(context.input.env))
    for (const s of settled.result.wideEconomySales ?? [])
      products.push({
        producerId: s.accountId,
        commodity: s.commodity,
        book: s.book,
        offeredUnits: s.units,
        countryId: s.countryId,
      });
  const rows = fundedLedgerRows({
    outcomes: settled.result.orderOutcomes,
    products,
    stateOfAccount: (id) => {
      const wallet = stateOfWallet(id);
      if (wallet) return wallet;
      const first = context.demand.firstWalletByCorp.get(id);
      return first ? stateOfWallet(first.wallet) : null;
    },
    ...(nationalPublicDemandOn || backgroundCountryOf.size > 0
      ? {
          countryOfAccount: (id: string) => {
            const backgroundCountry = backgroundCountryOf.get(id);
            if (backgroundCountry) return backgroundCountry;
            if (!nationalPublicDemandOn) return null;
            const own = context.scopeById.get(id)?.countryId;
            if (own) return own;
            const first = context.demand.firstWalletByCorp.get(id);
            return first ? (context.scopeById.get(first.wallet)?.countryId ?? null) : null;
          },
        }
      : {}),
    stateOfProducer: (id) => sectorState.get(context.demand.planSector.get(id) ?? "") ?? null,
    unitScale: TURNS_PER_DAY,
  });
  // Next turn's buyers read world prices and automatic asks read lane prices.
  const clearingPrices: Record<string, number> = {};
  const laneClearingPrices: Record<string, number> = {};
  for (const row of settled.result.prices) {
    if (!(row.units > 0 && row.value > 0)) continue;
    laneClearingPrices[laneKeyOf(row.commodity, row.book)] = row.value / row.units;
    if (row.book === "world") clearingPrices[row.commodity] = row.value / row.units;
  }
  const newIncomeRecords = {
    growth: newHouseholdIncomeRecord(plannedNewIncome ?? [], "growth"),
    spendingPower: newHouseholdIncomeRecord(plannedNewIncome ?? [], "spendingPower"),
  };
  const newIncomeRecord = (source: "growth" | "spendingPower") =>
    newIncomeRecords[source].totalAnchor > 0 ? newIncomeRecords[source] : null;
  // Country book totals must have an attributed source and destination.
  const attributionByRow = new Map<string, CountryBookAttribution>();
  if (settled.result.countryBookAttribution) {
    for (const a of settled.result.countryBookAttribution) {
      attributionByRow.set(`${a.countryId}\0${a.commodity}`, a);
    }
  }
  const attributionGaps = settled.result.countryBooks
    ? marketAttributionGaps(
        settled.result.countryBooks,
        settled.result.countryBookAttribution ?? []
      )
    : [];
  if (attributionGaps.length > 0) {
    const sample = attributionGaps
      .slice(0, 5)
      .map((g) => `${g.commodity} ${g.countryId} ${g.measure} ${g.total} vs ${g.attributed}`)
      .join("; ");
    logger.error(
      "corporationTurn",
      `${attributionGaps.length} market totals include unattributed volume: ${sample}`
    );
  }
  // Per-country funded book, on the price phase's per-turn basis. The price
  // phase reads it instead of the modelled clearing when the stage is on.
  let countryBooks: FundedCountryBookRow[] | undefined;
  if ((context.input.env.fundedBookStage ?? 0) >= 1 && settled.result.countryBooks) {
    countryBooks = new Array(settled.result.countryBooks.length);
    for (let i = 0; i < settled.result.countryBooks.length; i++) {
      const row = settled.result.countryBooks[i];
      const entry: FundedCountryBookRow = {
        countryId: row.countryId,
        commodity: row.commodity,
        supply: row.supply * TURNS_PER_DAY,
        demand: row.demand * TURNS_PER_DAY,
        imports: row.imports * TURNS_PER_DAY,
        exports: row.exports * TURNS_PER_DAY,
      };
      if (row.requested != null) entry.requested = row.requested * TURNS_PER_DAY;
      if (row.funded != null) entry.funded = row.funded * TURNS_PER_DAY;
      if (row.filled != null) entry.filled = row.filled * TURNS_PER_DAY;
      if (row.spilloverRequested != null) {
        entry.spilloverRequested = row.spilloverRequested * TURNS_PER_DAY;
      }
      const attr = attributionByRow.get(`${row.countryId}\0${row.commodity}`);
      if (attr) Object.assign(entry, attributedBook(attr));
      countryBooks[i] = entry;
    }
  }
  // Any wider-economy wallet means it ran this turn (also on a resumed turn).
  const wideRan = wideEconomyWallets.length > 0;
  const wideAccountIds = new Set(wideEconomyWallets.map(([id]) => id));
  const isWideAccount = (id: string) => wideAccountIds.has(id);
  const wideShortage = wideRan
    ? wideEconomyLaneShortage(
        {
          outcomes: settled.result.orderOutcomes ?? [],
          orders: receipt.orders,
          fills: receipt.fills,
          isWideAccount,
          laneKey: laneKeyOf,
        },
        binaryFills?.seeded
      )
    : null;
  const wideSurplus = wideRan
    ? wideEconomyLaneSurplus({
        products: (function* () {
          for (const producer of settled.result.producers) yield* producer.products;
        })(),
        outcomes: settled.result.orderOutcomes ?? [],
        isWideAccount,
        laneKey: laneKeyOf,
      })
    : null;
  // Close and transition support settled with the market (see closeAtSettlement).
  const close = settled.result.close;
  const paidByCountry = new Map(
    Object.entries((close?.meta?.paidByCountry as Record<string, number> | undefined) ?? {})
  );
  markTail("backgroundTradeHouseholdSourceAndSummaries");
  let recipePressure: Record<string, number> | undefined;
  if (restartOn && pressureNow) {
    // Preserve the closing order within each group. Running plants supply
    // readings first, then idle recipes use their own output lanes.
    const running: PressurePlant[] = [];
    const mothballed: MothballedRecipePlant[] = [];
    for (const sector of settled.closingSectors) {
      const r = sector.producerSettlement;
      if (!r || r.turn !== context.turn) continue;
      const { sectorType, strategyId } = sector;
      const products = (r as { products?: Parameters<typeof plantPressure>[0] }).products;
      if (sector.mothballed === true) {
        mothballed.push({ sectorType, strategyId, products });
      } else {
        running.push({
          sectorType,
          strategyId,
          pressure: plantPressure(products, pressureByBookNow),
          deliveredUnits: (r as { deliveredUnits?: number }).deliveredUnits ?? r.soldUnits ?? 0,
        });
      }
    }
    recipePressure = fundedRecipePressure({
      running,
      mothballed,
      pressureByBook: pressureByBookNow,
    });
  }
  const walletWrites = async () => {
    const resetTargetsRead = loadResetTreasuryCashTargets(context.db);
    const walletRows = await walletRead;
    markTail("walletRead");
    const heldLocal = new Map<string, number>();
    for (let i = 0; i < walletRows.length; i++)
      heldLocal.set(walletRows[i]._id, walletRows[i].cash);
    const carryTarget =
      (settled.result.close?.meta?.publicCarryTarget as Record<string, LineCarry> | undefined) ??
      {};
    const keptCarry: Record<string, LineCarry> = {};
    // Cap carry at cash left after transition support and grants.
    const keptLocal = new Map<string, number>();
    for (const { countryId, id } of publicReturnWallets) {
      const target = carryTarget[countryId];
      if (!target) continue;
      const rate = (0, context.rateOf)(context.countryCurrency.get(countryId));
      const held = heldLocal.get(id) ?? 0;
      const kept = capCarry(target, Number.isFinite(held) ? held / rate : 0);
      const keptTotal = carryTotal(kept);
      if (!(keptTotal > 0)) continue;
      keptCarry[countryId] = kept;
      keptLocal.set(id, Math.min(held, keptTotal * rate));
    }
    const carryWrite =
      context.carryShare > 0
        ? timedTail("producerPublicCarry", () =>
            producerPublicCarryCollection<{ _id: string }>(context.db).replaceOne(
              { _id: `${context.worldEpoch}:${context.turn}` },
              {
                _id: `${context.worldEpoch}:${context.turn}`,
                worldEpoch: context.worldEpoch,
                turn: context.turn,
                byCountry: keptCarry,
                at: new Date(),
              } as never,
              { upsert: true }
            )
          )
        : Promise.resolve();
    markTail("producerPublicCarry");
    type ReturnRow = {
      countryId: string;
      walletId: string;
      amountLocal: number;
      currencyCode: ReturnType<typeof context.countryCurrency.get> & string;
      localPerAnchor: number;
    };
    const pushRow = (
      out: ReturnRow[],
      countryId: string,
      walletId: string,
      currencyCode: ReturnRow["currencyCode"],
      amountLocal: number
    ) => {
      if (Number.isFinite(amountLocal) && amountLocal > 0) {
        out.push({
          countryId,
          walletId,
          amountLocal,
          currencyCode,
          localPerAnchor: (0, context.rateOf)(currencyCode),
        });
      }
    };
    const publicReturnRows: ReturnRow[] = [];
    for (const w of publicReturnWallets) {
      pushRow(
        publicReturnRows,
        w.countryId,
        w.id,
        context.countryCurrency.get(w.countryId)!,
        (heldLocal.get(w.id) ?? 0) - (keptLocal.get(w.id) ?? 0)
      );
    }
    const resetTargets = await resetTargetsRead;
    const treasuryReturnRows = [];
    const unfundedReturnRows = [];
    for (const row of publicReturnRows) {
      const budget = treasuryFunded?.get(row.countryId);
      if (budget)
        treasuryReturnRows.push({
          ...row,
          budgetId: budget.budgetId,
          resetTarget: resetTargets.get(row.countryId),
        });
      else unfundedReturnRows.push(row);
    }
    const investmentReturnRows: ReturnRow[] = [];
    for (const w of investmentReturnWallets) {
      pushRow(
        investmentReturnRows,
        w.countryId,
        w.id,
        context.countryCurrency.get(w.countryId)!,
        (heldLocal.get(w.id) ?? 0) - (keptLocal.get(w.id) ?? 0)
      );
    }
    const investmentReturns = investmentReturnMoves(
      context.worldEpoch,
      context.turn,
      investmentReturnRows
    );
    // Return both unspent funding and sale receipts from external wallets.
    const backgroundReturnRows: ReturnRow[] = [];
    for (const t of context.traders)
      pushRow(
        backgroundReturnRows,
        t.countryId,
        t.accountId,
        t.currency,
        heldLocal.get(t.accountId) ?? 0
      );
    for (const [accountId, scope] of wideEconomyWallets)
      pushRow(
        backgroundReturnRows,
        scope.countryId,
        accountId,
        scope.currency,
        heldLocal.get(accountId) ?? 0
      );
    const backgroundReturns = backgroundReturnMoves(
      context.worldEpoch,
      context.turn,
      backgroundReturnRows
    );
    const capexEscrowRefunds = buildCapexEscrowRefundMoves({
      worldEpoch: context.worldEpoch,
      turn: context.turn,
      refundsByCorp: settled.result.close?.meta?.capexEscrowRefundsByCorp as
        Record<string, number> | undefined,
      corpById: context.corpById,
      rateOf: context.rateOf,
    });
    const capexTreasuryEscrowRefunds = buildCapexTreasuryEscrowRefundMoves({
      worldEpoch: context.worldEpoch,
      turn: context.turn,
      refundsByCountry: settled.result.close?.meta?.capexEscrowRefundsByTreasuryCountry as
        Record<string, number> | undefined,
      budgetIdByCountry: context.budgetIdByCountry,
      countryCurrency: context.countryCurrency,
      rateOf: context.rateOf,
      resetTargets,
    });
    const walletReturns = [
      treasuryPublicReturnMoves(context.worldEpoch, context.turn, treasuryReturnRows),
      batchProducerMoves(
        context.worldEpoch,
        context.turn,
        publicReturnMoves(context.worldEpoch, context.turn, unfundedReturnRows)
      ),
      batchProducerMoves(context.worldEpoch, context.turn, investmentReturns),
      batchProducerMoves(context.worldEpoch, context.turn, capexEscrowRefunds),
      batchProducerMoves(context.worldEpoch, context.turn, capexTreasuryEscrowRefunds),
      batchProducerMoves(context.worldEpoch, context.turn, backgroundReturns),
    ];
    // Return unspent state/regional transport cash directly to the originating
    // state/regional budget, never burned and never credited to federal cash.
    const returnStatePublicWallets = async () => {
      if (!context.statePublicFunded) return;
      const statePublicReturnRows: Array<Parameters<typeof statePublicReturnMoves>[2][number]> = [];
      for (const w of statePublicReturnWallets) {
        const left = heldLocal.get(w.id) ?? 0;
        if (!(Number.isFinite(left) && left > 0)) continue;
        const budget = context.statePublicFunded.get(stateBudgetKey(w.countryId, w.stateId));
        const currency = context.countryCurrency.get(w.countryId);
        if (!budget || !currency) continue;
        statePublicReturnRows.push({
          countryId: w.countryId,
          stateId: w.stateId,
          walletId: w.id,
          collection: budget.collection,
          budgetId: budget.budgetId,
          path: budget.path,
          amountLocal: left,
          currencyCode: currency,
          localPerAnchor: (0, context.rateOf)(currency),
        });
      }
      if (statePublicReturnRows.length > 0)
        await (0, context.apply)(
          statePublicReturnMoves(context.worldEpoch, context.turn, statePublicReturnRows),
          { statePublicBatchWorldEpoch: context.worldEpoch }
        );
    };
    const returns = Promise.allSettled([
      ...walletReturns.map(async (moves) => (0, context.apply)(moves)),
      returnStatePublicWallets(),
    ]);
    markTail("walletReturns");
    // Collected import tariffs go to each importer's Treasury cash.
    const tariffSweep = tariffSweepMoves({
      resetTargets,
      worldEpoch: context.worldEpoch,
      turn: context.turn,
      collectors: context.tariffScopes.map((s) => ({
        countryId: s.countryId,
        walletId: context.tariffCollector.get(s.countryId)!,
        currency: s.currency,
      })),
      heldLocal,
      budgetIdOf: (c) => context.budgetIdByCountry.get(c) ?? null,
      rateOf: context.rateOf,
      levyAnchorByCountry: tariffMeta?.automationLevy?.collectedByCountry,
    });
    const sweepWrites = Promise.allSettled([
      ...sweepBatches(context.worldEpoch, context.turn, tariffSweep).map((batch) =>
        (0, context.apply)(batch)
      ),
      recordLevyReceipts(context.db, tariffSweep, context.budgetIdByCountry),
    ]);
    markTail("sweepBatchesAndLevyReceipts");
    const writes = await Promise.allSettled([
      carryWrite,
      requireFulfilled(returns),
      requireFulfilled(sweepWrites),
    ]);
    for (const write of writes) if (write.status === "rejected") throw write.reason;
  };
  const returningWallets = walletWrites();
  pending.push(returningWallets.catch(() => undefined));
  const readHouseholdAudit = async () => {
    const [householdAuditResult] = await householdAudit;
    if (householdAuditResult.status === "rejected") throw householdAuditResult.reason;
    const [conservedSpendingPower, minted, mintedPower] = householdAuditResult.value;
    const newIncomeAudit = plannedNewIncome
      ? newHouseholdIncomeAuditWarning(
          plannedNewIncome.reduce((sum, r) => sum + r.amount, 0),
          [...(minted?.values() ?? []), ...(mintedPower?.values() ?? [])].reduce(
            (sum, m) => sum + m.turnAnchor,
            0
          )
        )
      : null;
    if (newIncomeAudit) logger.error("corporationTurn", newIncomeAudit);
    return { conservedSpendingPower, newIncomeAudit };
  };
  const householdOutcome = readHouseholdAudit();
  void householdOutcome.catch(() => undefined);
  async function publishMarketOutcome() {
    const { conservedSpendingPower } = await householdOutcome;
    return producerMarketOutcomesCollection<{ _id: string }>(context.db).replaceOne(
      { _id: `${context.worldEpoch}:${context.turn}` },
      {
        _id: `${context.worldEpoch}:${context.turn}`,
        worldEpoch: context.worldEpoch,
        turn: context.turn,
        rows,
        regionalGovernmentPurchases: binaryFills
          ? binaryFills.government
          : regionalGovernmentPurchases(receipt),
        buyerDemand: fundedBuyerDemandRows(settled.result.orderOutcomes ?? [], TURNS_PER_DAY),
        ...((context.input.env.clearingReferenceStage ?? 0) >= 1 ? { clearingPrices } : {}),
        laneClearingPrices,
        lanePostureAnchors: nextPostureAnchors(
          context.priorPostureAnchors ?? undefined,
          laneClearingPrices
        ),
        ...(countryBooks && countryBooks.length > 0 ? { books: countryBooks } : {}),
        ...(attributionGaps.length > 0 ? { attributionGaps } : {}),
        ...(settled.result.regionalBooks
          ? { regionalBuildBooks: settled.result.regionalBooks }
          : {}),
        ...(pressureNow ? { bookPressure: pressureNow } : {}),
        ...(wideShortage ? { wideShortage } : {}),
        // New money paid to households this turn, by country (newHouseholdIncomeRules).
        ...(newIncomeRecord("growth") ? { newHouseholdIncome: newIncomeRecord("growth") } : {}),
        // The population-times-wage top-up, recorded as its own source.
        ...(newIncomeRecord("spendingPower")
          ? { householdSpendingPower: newIncomeRecord("spendingPower") }
          : {}),
        ...(conservedSpendingPower > 0
          ? { householdSpendingPowerTransfers: { totalAnchor: conservedSpendingPower } }
          : {}),
        // M4 demand-scale ramp telemetry (recorded in both MEASURE stage 1 and ACTIVE stage 2).
        ...(Object.keys(context.demand.demandScaleRampTelemetry ?? {}).length > 0
          ? { demandScaleRamp: context.demand.demandScaleRampTelemetry }
          : {}),
        ...(wideSurplus ? { wideSurplus } : {}),
        ...(recipePressure ? { recipePressure } : {}),
        ...(context.demand.householdSource
          ? { householdSource: context.demand.householdSource }
          : {}),
        ...(settled.result.storeSales ? { storeSales: settled.result.storeSales } : {}),
        ...(backgroundTrade ? { backgroundTrade: Object.fromEntries(backgroundTrade) } : {}),
        transitionSupport: {
          paid: Object.fromEntries(paidByCountry),
          coverage: (close?.meta?.coverageByCountry as Record<string, number> | undefined) ?? {},
        },
        closeTransfers: close?.transfers.length ?? 0,
        ...(tariffMeta
          ? {
              importTariffs: {
                collectedByImporter: tariffMeta.collectedByImporter,
                paid: tariffMeta.paid,
                shortfall: tariffMeta.shortfall,
              },
            }
          : {}),
        ...(settled.result.spillover ? { spillover: settled.result.spillover } : {}),
        at: new Date(),
      } as never,
      { upsert: true }
    );
  }
  const outcomeWrites: (() => Promise<unknown>)[] = [
    () => timedTail("publishMarketOutcome", publishMarketOutcome),
    () =>
      timedTail("groupFundedSupplySummaries", () =>
        persistFundedGroupSupplySummaries(
          context.db,
          context.lookups,
          context.turn,
          settled.result.tradeReceipt
        )
      ),
  ];
  if (context.input.env.retailV2Enabled === true) {
    const stateCountryByStateId = new Map<string, string>();
    for (const scope of context.scopeById.values()) {
      if (scope.kind === "households" && scope.stateId && scope.countryId) {
        stateCountryByStateId.set(scope.stateId, scope.countryId);
      }
    }
    outcomeWrites.push(() =>
      timedTail("stockRetailTurn", () =>
        runStockRetailTurnFromFundedSettlement({
          db: context.db,
          worldEpoch: context.worldEpoch,
          turn: context.turn,
          config: {
            retailV2Enabled: true,
            conglomerateScopeStage: context.input.env.conglomerateScopeStage,
            legacyMarkup: context.input.env.storeMarkup,
          },
          storeSales: settled.result.storeSales,
          clearingPrices,
          stateCountryByStateId,
          operatingLimitsBySite: context.lookups.operatingLimitsBySite,
        })
      )
    );
  }
  if (countryBooks && settled.result.companyBooks) {
    const byCommodity = new Map<string, ProducerMarketCompanyBookRow[]>();
    for (const c of settled.result.companyBooks) {
      const rows = byCommodity.get(c.commodity) ?? [];
      rows.push({
        countryId: c.countryId,
        accountId: c.accountId,
        offered: c.offered,
        sold: c.sold,
        requested: c.requested,
        filled: c.filled,
      });
      byCommodity.set(c.commodity, rows);
    }
    const companyBooks = producerMarketCompanyBooksCollection<ProducerMarketCompanyBooksDoc>(
      context.db
    );
    if (byCommodity.size > 0) {
      const companyBookOps: AnyBulkWriteOperation<ProducerMarketCompanyBooksDoc>[] = [];
      for (const [commodity, rows] of byCommodity) {
        const _id = companyBooksId(context.worldEpoch, context.turn, commodity);
        companyBookOps.push({
          replaceOne: {
            filter: { _id },
            replacement: {
              worldEpoch: context.worldEpoch,
              turn: context.turn,
              commodity,
              rows,
            },
            upsert: true,
          },
        });
      }
      outcomeWrites.push(() =>
        timedTail("producerMarketCompanyBooks", () =>
          writeFundedTurnBatches(companyBooks, companyBookOps)
        )
      );
    }
    const oldestKeptTurn = context.turn - COMPANY_BOOKS_KEPT_TURNS;
    const { worldEpoch } = context;
    (context.deferAfterTurn ?? deferAfterTurn)("producerMarketCompanyBooksRetention", async () => {
      await companyBooks.deleteMany({ worldEpoch, turn: { $lte: oldestKeptTurn } });
    });
  }

  const outcomes = Promise.allSettled(outcomeWrites.map((write) => write()));
  pending.push(outcomes);
  markTail("publishMarketOutcomeAndCompanyBooks");

  const strugglingWrite = timedTail("markStrugglingSectors", () =>
    markStrugglingTransitionSectors(
      context.db,
      context.lookups,
      receiptsBySectorId,
      context.turn,
      context.input.firstFundedTurn,
      (context.input.env.captiveDeliveryStage ?? 0) >= 3,
      { defer: context.deferAfterTurn ?? deferAfterTurn }
    )
  );
  pending.push(strugglingWrite.catch(() => undefined));
  markTail("markStrugglingSectors");

  const deferredDistributions = new Map<
    string,
    NonNullable<import("./types").CorpSnapshot["deferredProducerDistributions"]>
  >();
  for (const transfer of (close?.meta?.deferredCorporateDistributions ??
    []) as SettlementClose["transfers"]) {
    const scope = context.scopeById.get(transfer.toAccountId);
    if (!scope) throw new Error("Deferred corporate distribution wallet unavailable");
    const distributions = deferredDistributions.get(transfer.fromAccountId) ?? [];
    distributions.push({
      walletId: transfer.toAccountId,
      worldEpoch: context.worldEpoch,
      amountAnchor: transfer.amountAnchor,
      currency: scope.currency,
      localPerAnchor: (0, context.rateOf)(scope.currency),
    });
    deferredDistributions.set(transfer.fromAccountId, distributions);
  }
  const writes = await Promise.allSettled([
    requireFulfilled(sourceWrites),
    requireFulfilled(outcomes),
    returningWallets,
    strugglingWrite,
    requireFulfilled(sectorsWritten),
    requireFulfilled(returned),
  ]);
  for (const write of writes) if (write.status === "rejected") throw write.reason;
  const { newIncomeAudit } = await householdOutcome;
  markTail("sectorAndCorporationWrites");
  return {
    advertisingProducts,
    receiptsBySectorId,
    settledProfitByCorp,
    headcountBySectorId,
    deferredDistributions,
    tradeReceipt: settled.result.tradeReceipt,
    turnWarnings: [
      ...(settled.result.turnWarnings ?? []),
      ...context.background.warnings,
      ...(newIncomeAudit ? [newIncomeAudit] : []),
      ...(attributionGaps.length > 0
        ? [
            `Market attribution gap: ${attributionGaps.length} market totals include volume no screen row accounts for`,
          ]
        : []),
    ],
  };
}

export { noRepeatIncrement, settledSectorCounterUpdate, settledZeroSalesStep };

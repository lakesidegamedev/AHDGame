import { logger } from "@/lib/observability/logger";
import { recordPhaseSubstep } from "@/lib/observability/phaseSubsteps";
import { ObjectId, type Db, type AnyBulkWriteOperation } from "mongodb";
import { recoverFloatPayoutMoves } from "./fundingRetryReconcile";
import { producerMoveApplier } from "./producerMoveApplier";

export { producerMoveApplier } from "./producerMoveApplier";

import { resumeFundedProducerTurn, snapshotFundedHost } from "./fundedProducerRecovery";
import { reconcileExcludedEntrants } from "./reconcileExcludedEntrants";
import {
  settleFundedProducerTurn,
  writeFundedTurnBatches,
} from "@/lib/turn/corporation/settleFundedProducerTurn";
import { FISCAL_SCALE_STAGE, treasuryPublicFunding } from "@/lib/budget/rules/fiscalScale";
import { loadTreasuryFundingBudgets } from "./fundedTreasuryBudgets";
import type { CorporateSector, Corporation } from "@/lib/db/types/corporation";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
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
import { planStatePublicFundingMoves, prefetchPublicTransitReads } from "./publicTransitDemand";
import {
  demandScaleRampActive,
  demandScaleRampMeasureOn,
  type DemandScaleRampCountryState,
} from "@/lib/market/producerMarket/rules/demandScaleRamp";
import {
  loadLiveHouseholdWalletCashAnchorByCountry,
  persistRampOpeningWalletCashSnapshot,
  settleConservedSpendingPowerMoves,
} from "./demandScaleRampTurn";
import type { ProducerSectorSettlement } from "@/lib/db/types/producerEconomy";
import type { FundedReceipt } from "@/lib/market/producerMarket/fundedSectorRules";
import type { FundedCountryBookRow } from "@/lib/market/producerMarket/fundedBookRules";
import { fundedFreightGaps } from "@/lib/market/producerMarket/fundedFreightDispatchRules";

import {
  inTransitionWindow,
  TRANSITION_WINDOW_TURNS,
  transitionSupport,
} from "@/lib/market/producerMarket/transitionRules";
import {
  DECOMMISSION_GRANT_DEFAULT_SHARE,
  decommissionGrant,
  idleRetireActive,
  idleRetireSectorShare,
} from "@/lib/market/producerMarket/idleRetirementRules";

import type { CurrencyCode } from "@/lib/constants/currencies";
import type { ProducerPhysicalEnv } from "./producerPhysicalPreparation";

import type { CorporationLookups } from "./types";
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

import { newEntrantProducerBooks } from "@/lib/market/producerMarket/openingState";
import { liveCarry, readProducerOpeningTurn, readPublicCarryIn } from "./fundedProducerOpening";
import { advanceFundedStateRuns, type StateAdvances } from "./stateRunAdvance";
import { backgroundFundingByAccount } from "@/lib/market/producerMarket/backgroundTradeRules";

import { loadBackgroundTraders } from "./backgroundTraders";
import {
  createProducerWallets,
  producerWalletId,
  type ProducerWalletScope,
} from "./producerMarketPhase";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

import { producerHouseholdSourceCollection } from "@/lib/db/repositories/producerHouseholdSource";
import { producerMarketOutcomesCollection } from "@/lib/db/repositories/producerMarketOutcomes";
import { producerWideEconomyBaselineCollection } from "@/lib/db/repositories/producerWideEconomyBaseline";
import type { CountryId } from "@/lib/constants/countriesCore";
import { getBankId } from "@/lib/centralBank/helpers";
import { loadConsumerEconomyPoolsAndBanks } from "./consumerEconomyTurnHelpers";
import {
  quoteFundedHouseholdBankMoves,
  settleHouseholdBankMoves,
} from "./settleHouseholdBankMoves";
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

/** The funded receipt a sector's settlement publishes to its own accounts. */
export function fundedReceiptOf(
  r: Pick<
    ProducerSectorSettlement,
    | "revenue"
    | "profit"
    | "producedUnits"
    | "soldUnits"
    | "unsoldProductionCost"
    | "internalSupplyIncome"
    | "internalSupplyCharge"
    | "valuationCredit"
    | "valuationCharge"
  > &
    Partial<
      Pick<
        ProducerSectorSettlement,
        | "inputsConsumed"
        | "labourPaid"
        | "labourArrears"
        | "otherOperatingPaid"
        | "otherOperatingArrears"
        | "store"
      >
    > & { turn?: number },
  transitionSupport: number
): FundedReceipt {
  return {
    ...(r.turn != null ? { turn: r.turn } : {}),
    revenue: r.revenue,
    profit: r.profit,
    producedUnits: r.producedUnits,
    soldUnits: r.soldUnits,
    unsoldProductionCost: r.unsoldProductionCost ?? 0,
    transitionSupport,
    inputsConsumed: r.inputsConsumed ?? 0,
    labour: (r.labourPaid ?? 0) + (r.labourArrears ?? 0),
    siteOperating: (r.otherOperatingPaid ?? 0) + (r.otherOperatingArrears ?? 0),
    ...(r.store && r.store.goodsBoughtWholesale > 0
      ? { storeGoodsResold: r.store.goodsBoughtWholesale }
      : {}),
    // Priced own-site deliveries: without these the sector accounts show no charge or income.
    ...(r.internalSupplyIncome ? { internalSupplyIncome: r.internalSupplyIncome } : {}),
    ...(r.internalSupplyCharge ? { internalSupplyCharge: r.internalSupplyCharge } : {}),
    // Valuation only (fundedValuationOwnSiteCreditStage): never shown on a site's accounts.
    ...(r.valuationCredit ? { valuationCredit: r.valuationCredit } : {}),
    ...(r.valuationCharge ? { valuationCharge: r.valuationCharge } : {}),
  };
}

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
  },
  pending: Promise<unknown>[]
) {
  const { lookups, worldEpoch, turn } = input;
  const rates = lookups.exchangeRatesByCurrency;
  const rateOf = (code: string | null | undefined) => {
    const r = code ? rates.get(code as CurrencyCode) : undefined;
    if (!r || !Number.isFinite(r) || r <= 0)
      throw new Error(`Funded producer turn requires an observed rate for ${code}`);
    return r;
  };

  // Public buyer wallet per country, in the country's budget currency.
  const countryCurrency = new Map<string, CurrencyCode>();
  const budgetIdByCountry = new Map<string, string>();
  for (const b of lookups.federalBudgets) {
    const code = resolveCountryCurrencyCode(b);
    if (code) countryCurrency.set(String(b.countryId), code as CurrencyCode);
    if (b.countryId) budgetIdByCountry.set(String(b.countryId), String(b._id));
  }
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
  const openingRead = readProducerOpeningTurn(db, worldEpoch, turn);
  const wideHistoryIdsOf = (openingTurn: number) =>
    Array.from(
      { length: Math.max(WIDE_ECONOMY_SHORT_TURNS, WIDE_ECONOMY_SURPLUS_TURNS) },
      (_, i) => `${worldEpoch}:${openingTurn - i}`
    );
  const reads = Promise.all([
    openingRead,
    openingRead.then((openingTurn) =>
      reconcileExcludedEntrants(db, lookups, worldEpoch, turn, openingTurn)
    ),
    loadBackgroundTraders(db, {
      worldEpoch,
      budgetCurrency: (countryId) => countryCurrency.get(countryId),
      rates,
    }),
    carryShare > 0
      ? openingRead.then((openingTurn) =>
          readPublicCarryIn(
            db,
            worldEpoch,
            openingTurn,
            [...countryCurrency.keys()],
            publicWallet,
            (c) => rateOf(countryCurrency.get(c))
          )
        )
      : Promise.resolve(undefined),
    incomeFloor > 0 || consumerFeaturesOn || rampMeasureOn
      ? producerHouseholdSourceCollection<{
          _id: string;
          shareByCountry?: Record<string, number>;
          baselineMacroIncomeByState?: Record<string, number>;
          floatDividendsBaselineByCurrency?: Record<string, number>;
          floatCouponsBaselineByCurrency?: Record<string, number>;
          householdBankDepositByState?: Record<string, number>;
          demandScaleRampByCountry?: Record<string, DemandScaleRampCountryState>;
          demandScaleRampShadowByCountry?: Record<string, DemandScaleRampCountryState>;
        }>(db).findOne(
          { _id: worldEpoch },
          {
            projection: {
              shareByCountry: 1,
              baselineMacroIncomeByState: 1,
              floatDividendsBaselineByCurrency: 1,
              floatCouponsBaselineByCurrency: 1,
              householdBankDepositByState: 1,
              demandScaleRampByCountry: 1,
              demandScaleRampShadowByCountry: 1,
            },
          }
        )
      : Promise.resolve(null),
    floatIncomeOn || bankDepositsOn
      ? loadConsumerEconomyPoolsAndBanks(db, countryCurrency, rateOf, {
          loadPools: floatIncomeOn,
          loadBanks: bankDepositsOn,
        })
      : Promise.resolve({
          equityPools: [],
          bondPools: [],
          centralBankExternalBroadMoneyByCountry: new Map<string, number>(),
          centralBankCashLocalById: new Map<string, number>(),
        }),
    openingRead.then((openingTurn) =>
      producerMarketOutcomesCollection<{
        _id: string;
        clearingPrices?: Record<string, number>;
        laneClearingPrices?: Record<string, number>;
        lanePostureAnchors?: Record<string, number>;
        bookPressure?: Record<string, number>;
        books?: FundedCountryBookRow[];
      }>(db).findOne(
        { _id: `${worldEpoch}:${openingTurn}` },
        {
          projection: {
            clearingPrices: 1,
            laneClearingPrices: 1,
            lanePostureAnchors: 1,
            bookPressure: 1,
            ...(rampMeasureOn
              ? { books: 1 }
              : lookups.preset === "2027-default" && openingTurn === turn - 1
                ? {
                    books: {
                      $filter: {
                        input: { $ifNull: ["$books", []] },
                        as: "book",
                        cond: { $eq: ["$$book.commodity", "freight"] },
                      },
                    },
                  }
                : {}),
          },
        }
      )
    ),
    rampMeasureOn
      ? loadLiveHouseholdWalletCashAnchorByCountry(db, {
          worldEpoch,
          turn,
          rates,
          budgetCountries: new Set(countryCurrency.keys()),
        })
      : Promise.resolve(undefined),
    wideEconomyOn
      ? producerWideEconomyBaselineCollection<{ _id: string } & WideEconomyBaseline>(db).findOne(
          { _id: worldEpoch },
          { projection: { units: 1, realGdp: 1, countryOfState: 1, weight: 1 } }
        )
      : Promise.resolve(null),
    wideEconomyOn
      ? openingRead.then((openingTurn) =>
          producerMarketOutcomesCollection<{
            _id: string;
            wideShortage?: Record<string, number>;
            wideSurplus?: Record<string, number>;
          }>(db)
            .find(
              { _id: { $in: wideHistoryIdsOf(openingTurn) } },
              { projection: { wideShortage: 1, wideSurplus: 1 } }
            )
            .toArray()
        )
      : [],
    (input.env.publicTransitStage ?? 0) >= 1
      ? prefetchPublicTransitReads(db, worldEpoch, turn)
      : undefined,
  ]);
  const entrants = Promise.allSettled([
    openingRead.then(() => admitNewProducerEntrants(db, lookups, worldEpoch, turn)),
  ]);
  pending.push(entrants);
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
  const [entry] = await entrants;
  if (entry.status === "rejected") throw entry.reason;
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
  const idleSectorIds = demand.skippedSectors
    .filter((s) => s.reason === NO_PHYSICAL_CAPACITY)
    .map((s) => s.sectorId);
  const failed = demand.skippedSectors.filter((s) => s.reason !== NO_PHYSICAL_CAPACITY);
  if (failed.length > 0)
    throw new Error(
      `Funded producer turn could not prepare ${failed.length} sector(s): ${[...new Set(failed.map((f) => f.reason))].slice(0, 5).join("; ")}`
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
    advances = advanceFundedStateRuns(db, advanceCtx, demand, lookups);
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
  const wideEconomyScopes = [
    ...new Set(
      [...demand.wideEconomyOrders, ...(demand.wideEconomyOffers ?? [])].map(
        (o) => o.countryId ?? ""
      )
    ),
  ].map(wideEconomyScope);
  const levyByPlant = plantLevies(demand.planSector, lookups, turn);
  const tariffScopes = tariffCollectorScopes(
    demand.importTariffs,
    (c) => countryCurrency.get(c) ?? traderCurrencyByCountry.get(c),
    levyByPlant
  );
  const tariffCollector = new Map(
    tariffScopes.map((s) => [s.countryId, producerWalletId(worldEpoch, s)])
  );
  const buyerScopes = [
    ...publicScopes,
    ...statePublicScopes,
    ...investmentScopes,
    ...wideEconomyScopes,
  ];
  const walletScopes = [...demand.walletScopes, ...buyerScopes, ...traderScopes, ...tariffScopes];
  const scopeById = new Map(walletScopes.map((s) => [producerWalletId(worldEpoch, s), s]));
  const [walletsReady, treasuryReady, localWallets] = await Promise.allSettled([
    createProducerWallets(
      db,
      worldEpoch,
      localWalletsReady ? [...buyerScopes, ...tariffScopes] : walletScopes
    ),
    treasuryPublicOn ? loadTreasuryFundingBudgets(db) : null,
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
  const publicFunding = () =>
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
  const [growthIncome, spendingPower] = [
    NEW_HOUSEHOLD_INCOME_KIND,
    HOUSEHOLD_SPENDING_POWER_KIND,
  ].map((kind) =>
    batchProducerMoves(
      worldEpoch,
      turn,
      newIncomeMoves.filter((m) => m.kind === kind)
    )
  );
  const householdBatches = [transfers, growthIncome, spendingPower];
  const [transferIds, growthIds, powerIds] = householdBatches.map(
    (batch) =>
      new Set(batch[0]?.legs.flatMap((leg) => (leg.kind === "credit" ? [leg.filter?._id] : [])))
  );
  const overlap = (a: typeof growthIds, b: typeof growthIds) => [...a].some((id) => b.has(id));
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
  // The opening snapshot must be durable before any household credit.
  const [priorHouseholdMove, floatPayout, ...funding] = await Promise.allSettled([
    parallelHouseholds
      ? bankMoneyMovesCollection<{ _id: string }>(db).findOne(
          { _id: { $in: householdBatches.flatMap((batch) => batch.map((move) => move.key)) } },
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
    publicFunding().then(() => {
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
    rampMeasureOn && liveWalletSnapshot && !liveWalletSnapshot.fromPersistedSnapshot
      ? persistRampOpeningWalletCashSnapshot(db, {
          worldEpoch,
          turn,
          cashByCountry: liveWalletSnapshot.cashByCountry,
        })
      : undefined,
  ]);
  for (const result of funding) if (result.status === "rejected") throw result.reason;
  if (priorHouseholdMove.status === "rejected") throw priorHouseholdMove.reason;

  const waitForWrites = async (writes: (Promise<unknown> | undefined)[]) => {
    for (const write of await Promise.allSettled(writes))
      if (write.status === "rejected") throw write.reason;
  };
  const creditIncome = async () => {
    if (parallelIncome && !priorHouseholdMove.value) {
      await waitForWrites([apply(growthIncome), apply(spendingPower)]);
    } else {
      await apply(growthIncome);
      await apply(spendingPower);
    }
  };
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

  // Conserved M4 spending-power transfers from `centralBanks.externalBroadMoney`
  // into household wallets (delta M2 = 0); reconcile household orders & bank
  // transfers strictly against confirmed journaled legs before settlement.
  if (rampActive) {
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
    demand.nextHouseholdBankDepositByState = await settleHouseholdBankMoves(db, {
      worldEpoch,
      turn,
      opening: householdSourceDoc?.householdBankDepositByState,
      stateForWallet: (walletId) => scopeById.get(walletId)?.stateId,
      apply,
      planned: await quoteFundedHouseholdBankMoves(
        db,
        worldEpoch,
        turn,
        (demand.householdBankTransfers ?? []).flatMap((bt) => {
          const rate = rateOf(bt.currencyCode);
          const centralBankId = getBankId(bt.countryId as CountryId);
          const centralBankCashLocal = centralBankCashLocalById.get(centralBankId);
          if (centralBankCashLocal === undefined) return [];
          return [
            {
              walletId: bt.walletId,
              stateId: bt.stateId,
              centralBankId,
              centralBankCashLocal,
              currencyCode: bt.currencyCode,
              localPerAnchor: rate,
              netDepositLocal: bt.netDepositAnchor * rate,
            },
          ];
        })
      ),
    });
  };

  const corpById = new Map(lookups.corporations.map((c) => [c._id.toHexString(), c]));
  const corpParty = (id: string): CloseParty => {
    const corp = corpById.get(id)!;
    const currency = corp.liquidCurrencyCode ?? "USD";
    return {
      collection: "corporations",
      filter: { _id: new ObjectId(id) },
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

  const corpOfPlan = new Map(
    demand.preparedSectors.map((row) => [row.plan.id, row.plan.accountId])
  );
  const sectorOwner = new Map<string, string>();
  for (const corp of lookups.corporations)
    for (const sector of lookups.sectorsByCorp.get(corp._id.toString()) ?? [])
      sectorOwner.set(sector._id.toHexString(), corp._id.toHexString());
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
    const closingCash = new Map(market.accounts.map((a) => [a.id, a.cash]));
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
    const support =
      supportTurn != null
        ? transitionSupport({
            turn,
            firstFundedTurn: supportTurn,
            sectors: lookups.corporations.flatMap((corp) =>
              (lookups.sectorsByCorp.get(corp._id.toString()) ?? []).map((sector) => ({
                sectorId: sector._id.toHexString(),
                countryId: String(sector.countryId ?? corp.countryId ?? ""),
                transition: sector.cutoverTransition,
                settledRevenue: revenueBySector.get(sector._id.toHexString()) ?? 0,
                mothballed: sector.mothballed === true,
                converted: sector.cutoverConvertedAtTurn != null,
              }))
            ),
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
      const claims = lookups.corporations.flatMap((corp) =>
        (lookups.sectorsByCorp.get(corp._id.toString()) ?? []).flatMap((sector) => {
          const retiredBook =
            (sector.capacityBookAnchor ?? 0) *
            idleRetireSectorShare(
              sector,
              turn,
              input.firstFundedTurn != null
                ? input.firstFundedTurn + TRANSITION_WINDOW_TURNS
                : undefined,
              corp.ceoType === "npp"
            );
          if (!(retiredBook > 0)) return [];
          retiredBookBySector[sector._id.toHexString()] = retiredBook;
          return [
            {
              sectorId: sector._id.toHexString(),
              countryId: String(sector.countryId ?? corp.countryId ?? ""),
              claim: retiredBook * Math.min(1, grantShare),
            },
          ];
        })
      );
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
      const spill = procurementSpill({
        poolByCountry: new Map(
          [...poolAfterSupport].map(([c, pool]) => [
            c,
            Math.max(0, pool - (grantByCountry.get(c) ?? 0)),
          ])
        ),
        wallets: [...demand.householdWallets.values()].map((w) => ({
          accountId: w.accountId,
          countryId: w.countryId,
          wageBill: demand.wageBillByWallet.get(w.accountId) ?? 0,
        })),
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
    advances!,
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
  return settleFundedProducerTurn(prepared.context);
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
  const rows = [...input.settledProfitByCorp].flatMap(([accountId, profit]) => {
    const kind = input.ownerKindByCompany.get(accountId);
    if (!kind) return [];
    // State companies keep their profit here: the existing SOE sweep remits
    // to the treasury later in the turn, and remitting twice would drain them.
    const recipient = kind === "ai" ? input.householdFor(accountId) : null;
    return [
      {
        accountId,
        kind,
        profit,
        cash: input.closingCash.get(accountId) ?? 0,
        recipientAccountId: recipient,
      },
    ];
  });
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

/**
 * Corporations and sectors founded since the opening join the funded market
 * with empty producer books at the last settled turn. Anything carrying legacy
 * stock or arrears is left alone, so preparation still fails closed on it.
 */
async function admitNewProducerEntrants(
  db: Db,
  lookups: CorporationLookups,
  worldEpoch: string,
  turn: number
): Promise<void> {
  const corpOps: AnyBulkWriteOperation<Corporation>[] = [];
  const sectorOps: AnyBulkWriteOperation<CorporateSector>[] = [];
  for (const corp of lookups.corporations) {
    const sectors = lookups.sectorsByCorp.get(corp._id.toString()) ?? [];
    if (sectors.length === 0) continue;
    const books = newEntrantProducerBooks(corp, "corporation", worldEpoch, turn - 1);
    if (books)
      corpOps.push({
        updateOne: {
          filter: { _id: corp._id, producerPayables: { $exists: false } },
          update: { $set: books },
        },
      });
    for (const sector of sectors) {
      const opening = newEntrantProducerBooks(sector, "sector", worldEpoch, turn - 1);
      if (!opening || !("producerCapacity" in opening)) continue;
      Object.assign(sector, opening);
      sectorOps.push({
        updateOne: {
          filter: { _id: sector._id, producerCapacity: { $exists: false } },
          update: { $set: opening },
        },
      });
    }
  }
  if (corpOps.length > 0) await writeFundedTurnBatches(corporationsCollection(db), corpOps);
  if (sectorOps.length > 0) await writeFundedTurnBatches(corporateSectorsCollection(db), sectorOps);
}

/** A configured sales-advance revenue share is used only inside (0, 1]. */
function validRevenueShare(share: number | undefined): share is number {
  return typeof share === "number" && Number.isFinite(share) && share > 0 && share <= 1;
}

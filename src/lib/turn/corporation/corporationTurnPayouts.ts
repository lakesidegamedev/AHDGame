import { logger } from "@/lib/observability/logger";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
/** Closing steps of the corporation turn: capacity notices, audits, dividends, payouts and subsidiary upkeep. */
import { ObjectId, type AnyBulkWriteOperation } from "mongodb";
import type { Character, GameState } from "@/lib/db/types";
import type { ActionAuditInput } from "@/lib/db/types/actionAuditLog";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  type SettleableSupplyAgreement,
  type SettledPremium,
  settleSupplyAgreements,
} from "./settleSupplyAgreements";
import { loadSupplyPlanParts, type SupplyCashPlanManifest } from "./supplyAgreementPlan";
import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";
import type { fundedSupplySettlementSummary } from "./rules/contractFundedDeliveries";
import { resolveGroupRows, type GroupMembership } from "@/lib/corporations/groups/groupMembership";
import { COMMODITY_LABELS } from "@/lib/constants/commodities";
import { getStateDisplayName } from "@/lib/commodity-map/commodityRegionMappings";
import { createNotifications } from "@/lib/notifications";
import { USE_GROWTH_INCREMENT, businessAcumenGrowthMultiplier } from "@/lib/stats/statsConstants";
import { runSoeBackingSweep } from "./soeBackingSweep";
import { processRdInnovations, seedDepositLookup } from "./rdInnovation";
import { makeSeededRng } from "@/lib/events/substrate/rng";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { settleFundDividendAccruals } from "./settleFundDividendAccruals";
import {
  creditCorpDividends,
  updateCorporateTaxBases,
  settleShareMarketTurn,
  emitCorporationTurnTx,
} from "./corporationTurnPhases";
import { processImfBailoutPayments } from "@/lib/turn/imfBailoutTurn";

import { refreshNationalBudgetRevenue } from "@/lib/budget/revenue";
import { settlePendingProgramFits } from "@/lib/budget/openingProgramFit";
import { loadExchangeRatesMap } from "@/lib/lineOfCredit/netWorth";
import { eraRateForCurrency } from "@/lib/currency/rules/currencyRates";
import { toInternalUnits } from "@/lib/lineOfCredit/locMath";
import {
  type IncomeCredit,
  creditIncomeAfterTax,
  loadIncomePayoutReferenceContext,
} from "@/lib/budget/incomePayout";
import { taxableDistribution } from "@/lib/budget/rules/incomePayout";
import { loadConversionQuoteContext } from "@/lib/currency/euro/quotes";
import { getHomeCurrency } from "@/lib/currency/characterFunds";
import { executeMarketMakerTrade } from "@/lib/currency/marketMaker";
import type { CountryId } from "@/lib/constants/countries";
import { processVoteAutoResolve, processVoteReminders } from "./voteReminders";
import { processPendingNationalizations } from "@/lib/nationalization/pendingNationalizations";
import { processNationalizationAuctions } from "@/lib/nationalization/privatizationAuction";
import { trackFinancialDistress } from "./financialDistressTracking";
import { fundProtectedOperatingReserves } from "./fundProtectedOperatingReserves";
import { recordAuditBulk } from "@/lib/audit/recordAudit";
import type { ExtractableResource } from "@/lib/constants/commodities";
import type {
  CorpSnapshot,
  CorporationLookups,
  FundDividendAccrual,
} from "@/lib/turn/corporation/types";
import type { CorporateSector, TxThresholds } from "@/lib/db/types";
import type { Db } from "mongodb";
import type { MarketContext } from "@/lib/market/marketContext";
import { workerConfig } from "@/lib/config/worker";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { nppsCollection } from "@/lib/db/repositories/npps";
import type { Document } from "mongodb";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import { supplyAgreementsCollection } from "@/lib/db/repositories/supplyAgreements";
import { TRANSFER_PRICING_AUDIT_THRESHOLD_ANCHOR } from "@/lib/corporations/groups/transferPricing";
import {
  CorporationTurnStepRefusedError,
  runJournaledStep,
  runJournaledStepWithOutput,
  readJournal,
  type JournalContext,
} from "./resume/journal";
import { resilienceStageOf } from "./resume/rules";
import { runInLanes } from "@/lib/turn/settlementLanes";
import { recordPhaseSubstep, substepMarker } from "@/lib/observability/phaseSubsteps";

// Optional sim-run salt, same convention as nppActionProcessing.ts's RNG.
export const CORP_TURN_RNG_SALT = workerConfig.simRngSalt() ? `:${workerConfig.simRngSalt()}` : "";

export async function insertNppNewSectors(
  db: Db,
  journal: JournalContext,
  sectors: (Omit<CorporateSector, "_id"> & { _id: ObjectId })[]
): Promise<void> {
  if (sectors.length === 0) return;
  await runJournaledStep(journal, "nppNewSectors", "refuse", () =>
    corporateSectorsCollection<Document>(db)
      .insertMany(sectors)
      .then(() => undefined)
  );
}

function prepareCorporationFundDividends(
  db: Db,
  accruals: FundDividendAccrual[],
  turn: number | undefined,
  lookups: CorporationLookups,
  forexEnabled: boolean,
  thresholds: TxThresholds
) {
  if (!accruals.length || workerConfig.batchFundDividends() === "off") return undefined;
  return (async () => {
    const { prepareIndexFundDividendsBatch } = await import("@/lib/indexFunds/dividendPassThrough");
    const payoutTurn = turn ?? (await getCurrentTurn(db));
    const work = await prepareIndexFundDividendsBatch(db, accruals, {
      turn: payoutTurn,
      forexEnabled,
      thresholds,
      exchangeRatesByCurrency: lookups.exchangeRatesByCurrency,
      corpById: lookups.corpById,
      loadHolderReferences: true,
    });
    return { payoutTurn, work };
  })();
}

/** Sends capacity notices, writes audits, pays dividends and settles payouts; returns per-character currency income. */
export async function settleCorporationTurnPayouts(
  args: Parameters<typeof settleCorporationTurnPayoutsWork>[0]
) {
  const ledgerTasks: Promise<void>[] = [];
  try {
    const result = await settleCorporationTurnPayoutsWork(args, ledgerTasks);
    const waitStarted = performance.now();
    await Promise.all(ledgerTasks);
    recordPhaseSubstep("payouts.ledgerTasksWait", performance.now() - waitStarted);
    return result;
  } catch (error) {
    await Promise.allSettled(ledgerTasks);
    throw error;
  }
}

async function settleCorporationTurnPayoutsWork(
  {
    capacityBindingEvents,
    lookups,
    turn,
    nppNewSectors,
    db,
    profitMarginByCorpId,
    mark,
    now,
    gameState,
    currentYear,
    corpSnapshots,
    corpAuditEntries,
    market,
    fundDividendAccruals,
    corpDividendPaymentsAnchorByCorpId,
    corpDividendPaymentsAnchorByCorpCurrency,
    corpDividendTaxedAtSourceAnchorByCorpId,
    corpDividendTaxableInclusionAnchorByCorpId,
    thresholds,
    supplyAgreementsEnabled,
    supplyProjectionsResumed,
    settleableAgreements,
    contractSettlementByCorp,
    buyerDemandByCorpCommodity,
    producedByCorpCommodity,
    achievableByCorpCommodity,
    fundedSupplySummary,
    groupMembership,
    domesticIncomeByCountry,
    foreignIncomeByCountry,
    domesticIncomeByOperatingState,
    foreignIncomeByOperatingState,
    growthInvestmentByOperatingState,
    universalTaxByCountry,
    ceoSalaryPayments,
    dividendPayments,
    capitalDividendPayments,
    passThroughTaxedDividendPayments,
    forexEnabled,
    resilienceStage,
  }: {
    capacityBindingEvents: {
      sectorId: string;
      corporationId: string;
      stateId: string;
      bindingResource: ExtractableResource;
      utilization: number;
    }[];
    lookups: CorporationLookups;
    turn: number | undefined;
    nppNewSectors: (Omit<CorporateSector, "_id"> & { _id: ObjectId })[];
    db: Db;
    profitMarginByCorpId: Map<string, number>;
    mark: (label: string) => void;
    now: Date;
    gameState: GameState | null;
    currentYear: number | undefined;
    corpSnapshots: CorpSnapshot[];
    corpAuditEntries: ActionAuditInput[];
    market: MarketContext;
    fundDividendAccruals: FundDividendAccrual[];
    corpDividendPaymentsAnchorByCorpId: Map<string, number>;
    corpDividendPaymentsAnchorByCorpCurrency: Map<string, Map<CurrencyCode, number>>;
    corpDividendTaxedAtSourceAnchorByCorpId: Map<string, number>;
    corpDividendTaxableInclusionAnchorByCorpId?: Map<string, number>;
    thresholds: TxThresholds;
    supplyAgreementsEnabled: boolean;
    supplyProjectionsResumed?: boolean;
    settleableAgreements: SettleableSupplyAgreement[] | undefined;
    contractSettlementByCorp: Map<string, Map<string, number>>;
    buyerDemandByCorpCommodity: Map<string, Map<string, number>> | undefined;
    producedByCorpCommodity: Map<string, Map<string, number>>;
    achievableByCorpCommodity: Map<string, Map<string, number | null>>;
    /** Contract fills and supplier prices from funded settlement. */
    fundedSupplySummary?: ReturnType<typeof fundedSupplySettlementSummary>;
    groupMembership?: GroupMembership;
    domesticIncomeByCountry: Map<string, number>;
    foreignIncomeByCountry: Map<string, number>;
    domesticIncomeByOperatingState: Map<string, number>;
    foreignIncomeByOperatingState: Map<string, number>;
    growthInvestmentByOperatingState: Map<string, number>;
    universalTaxByCountry?: import("./universalTaxTurn").UniversalTaxAccumulatorByCountry;
    ceoSalaryPayments: Map<string, Map<CurrencyCode, number>>;
    dividendPayments: Map<string, Map<CurrencyCode, number>>;
    capitalDividendPayments: Map<string, Map<CurrencyCode, number>>;
    passThroughTaxedDividendPayments: Map<string, Map<CurrencyCode, number>>;
    forexEnabled: boolean;
    resilienceStage?: number;
  },
  ledgerTasks: Promise<void>[]
) {
  const journal: JournalContext = {
    db,
    stage: resilienceStageOf({ turnResilienceStage: resilienceStage }),
    turn: turn ?? gameState?.currentTurn ?? 0,
    worldEpoch: gameState?.worldEpochId,
  };
  const preparedFundDividends = prepareCorporationFundDividends(
    db,
    fundDividendAccruals,
    turn,
    lookups,
    forexEnabled,
    thresholds
  );
  if (preparedFundDividends)
    ledgerTasks.push(
      preparedFundDividends.then(
        () => undefined,
        () => undefined
      )
    );
  const capacityNotificationTask = (async () => {
    if (capacityBindingEvents.length === 0) return;
    const capacityNotifications: Parameters<typeof createNotifications>[0] = [];
    for (let i = 0; i < capacityBindingEvents.length; i++) {
      const ev = capacityBindingEvents[i];
      const corp = lookups.corpById.get(ev.corporationId);
      if (!corp?.userId || corp.countryOwnerId) continue;
      const resourceLabel = COMMODITY_LABELS[ev.bindingResource];
      const utilizationPercent = Math.round(ev.utilization * 100);
      capacityNotifications.push({
        userId: corp.userId,
        type: "extraction_capacity_bound",
        title: `Extraction capacity limit: ${resourceLabel}`,
        message:
          `Your extraction operations in ${getStateDisplayName(corp.countryId, ev.stateId)} are constrained to ` +
          `${utilizationPercent}% of potential output by ${resourceLabel} ` +
          `capacity. Realized resource revenue is being throttled, acquire capacity, ` +
          `adopt a focused extraction strategy, or expand into states with headroom.`,
        metadata: {
          corporationId: ev.corporationId,
          sectorId: ev.sectorId,
          stateId: ev.stateId,
          resource: ev.bindingResource,
          utilizationPercent,
          turn,
        },
      });
    }
    if (capacityNotifications.length > 0) {
      await runJournaledStep(journal, "capacityNotifications", "refuse", () =>
        createNotifications(capacityNotifications)
      );
    }
  })();

  // Insert any new NPP sectors.
  //
  // PLANTS-GATED: write half of the founding insert whose document half lives
  // in `nppCorporationBehavior.buildNppSectorDocs`. Docs carry `revenue`, so
  // this is a registered `corporateSectors.revenue` writer, see
  // `sectorRevenueWriters.guard.test.ts`. Under plants that figure is the legacy nameplate only; `sectorTurn`
  // restates `revenue` from capacity next tick. Below plants the nameplate is
  // the operative figure. The quantity that matters is written by the builder,
  // not here.
  const newSectorsTask = insertNppNewSectors(db, journal, nppNewSectors);

  // Business Acumen use-growth: each turn, every active player CEO accrues
  // Business Acumen XP (flushed by the action-refresh phase). Mirrors how
  // legislative play trains Statecraft. The increment scales with the corp's
  // realized profit margin this turn, a better-run corp teaches more, and a CEO
  // running several corps is credited for their most successful one.
  // NPP/imperial/vacant CEOs are excluded.
  const ceoBestMarginById = new Map<string, { id: ObjectId; margin: number }>();
  for (const corp of lookups.corporations) {
    if (corp.ceoId && !corp.ceoVacant && (corp.ceoType === "character" || corp.ceoType == null)) {
      const key = corp.ceoId.toString();
      const margin = profitMarginByCorpId.get(corp._id.toString()) ?? 0;
      const prev = ceoBestMarginById.get(key);
      if (!prev || margin > prev.margin) {
        ceoBestMarginById.set(key, { id: corp.ceoId, margin });
      }
    }
  }
  const businessAcumenTask = (async () => {
    if (ceoBestMarginById.size === 0) return;
    const acumenOps: AnyBulkWriteOperation<Character>[] = [];
    for (const { id, margin } of ceoBestMarginById.values()) {
      acumenOps.push({
        updateOne: {
          filter: { _id: id, stats: { $exists: true } },
          update: {
            $inc: {
              "statXp.businessAcumen":
                USE_GROWTH_INCREMENT * businessAcumenGrowthMultiplier(margin),
            },
          },
        },
      });
    }
    await runJournaledStep(journal, "businessAcumen", "refuse", () =>
      charactersCollection(db)
        .bulkWrite(acumenOps, { ordered: false })
        .then(() => undefined)
    );
  })();
  await Promise.all([capacityNotificationTask, newSectorsTask, businessAcumenTask]);

  // Phase 3a/3a': SOE loss backing plus profit remittance (spec §11.1/§11.2,
  // spec P6g §5.1), folded into snapshots before history persistence. See
  // runSoeBackingSweep: runs after sector/corp writes so liquidCapital
  // reflects this turn's result, within the corp turn so metric writes
  // precede the late state-metrics phase.
  mark("acumen+fxSpread+newSectors");
  const fundCashReady = Promise.withResolvers<void>();
  const startFundDividends = () => {
    const task = runJournaledStep(journal, "fundDividends", "refuse", async () => {
      let holderTxTask: Promise<void> | undefined;
      const onTxTask = (task: Promise<void>) => {
        holderTxTask = task;
      };
      try {
        if (preparedFundDividends) {
          const { payoutTurn, work } = await preparedFundDividends;
          await withTurnValueSettlement(db, "fund-dividends", payoutTurn, (db) =>
            work(db, onTxTask)
          );
        } else {
          await settleFundDividendAccruals(db, fundDividendAccruals, turn, {
            forexEnabled,
            exchangeRatesByCurrency: lookups.exchangeRatesByCurrency,
            corpById: lookups.corpById,
            thresholds,
            onNonCharacterTxTask: onTxTask,
          });
        }
        // Let payouts consume the committed balances while the fund journal
        // still waits for the remaining ledger entries.
        fundCashReady.resolve();
      } finally {
        await holderTxTask;
      }
    });
    ledgerTasks.push(task);
    void task.catch(() => undefined);
    return task;
  };
  // Corporate fund holders can receive cash needed by the SOE sweep.
  const earlyFundDividends = lookups.corporations.some(isStateOwned)
    ? undefined
    : startFundDividends();
  const soeSweepAudit = await runSoeBackingSweep({
    db,
    now,
    turn: turn ?? gameState?.currentTurn,
    currentYear,
    corpSnapshots,
    corpById: lookups.corpById,
    lawLeversByCountry: lookups.lawLeversByCountry,
    mark,
  });
  if (soeSweepAudit) corpAuditEntries.push(soeSweepAudit);

  // Phase 3b: R&D innovation, every 6 turns, corps with accumulated R&D score
  // have a chance to boost a sector's revenue. Extraction corps also boost state
  // resource capacity. Runs after base sector writes so the $inc is additive.
  if (typeof turn === "number" && turn % 6 === 0) {
    const { sectorBoostOps, capacityBoostOps, innovationsTriggered } = processRdInnovations(
      lookups,
      turn,
      now,
      makeSeededRng(`rdInnovation:${turn}${CORP_TURN_RNG_SALT}`),
      market.plantsEnabled,
      seedDepositLookup(gameState?.preset)
    );
    await Promise.all([
      sectorBoostOps.length > 0
        ? runJournaledStep(journal, "rdSectorBoosts", "refuse", () =>
            corporateSectorsCollection(db)
              .bulkWrite(sectorBoostOps, { ordered: false })
              .then(() => undefined)
          )
        : Promise.resolve(),
      capacityBoostOps.length > 0
        ? runJournaledStep(journal, "rdCapacityBoosts", "refuse", () =>
            stateResourceCapacityCollection(db)
              .bulkWrite(capacityBoostOps, { ordered: false })
              .then(() => undefined)
          )
        : Promise.resolve(),
    ]);
    if (innovationsTriggered > 0) {
      logger.info(
        "corp-turn",
        `R&D innovations: ${innovationsTriggered} breakthrough(s) on turn ${turn}`
      );
    }
  }

  // Constituent corp dividends to index funds (75% reinvest / 25% pass-through).
  // Grouped by fund and run concurrently; within a fund accruals stay sequential
  // because they touch the same fund cash/positions and ordering must be exact.
  mark("rdInnovations");
  const fundDividendsTask = earlyFundDividends ?? startFundDividends();
  await Promise.race([fundCashReady.promise, fundDividendsTask]);
  mark("fundDividends");
  // Phase 3c: Credit dividends to corporate shareholders, see
  // creditCorpDividends (FX spread skim, 50% dividend-received deduction tax,
  // corp_dividend ledger rows, same-turn corporationHistory tax record).
  // Returns the per-corp dividend-received tax so the ledger emission below
  // can fold it into the per-country gov_tax_revenue totals.
  const { dividendTaxPaidByCountry, dividendIncomeReceivedByCorpId } =
    await runJournaledStepWithOutput(journal, "corpDividends", "refuse", () =>
      creditCorpDividends({
        db,
        lookups,
        corpDividendPaymentsAnchorByCorpId,
        corpDividendPaymentsAnchorByCorpCurrency,
        corpDividendTaxedAtSourceAnchorByCorpId,
        corpDividendTaxableInclusionAnchorByCorpId,
        turn,
        now,
        thresholds,
      })
    );

  mark("corpDividends");
  const cashSettlements = (async () => {
    const supplyStep = substepMarker();
    // Phase 3c2: settle bilateral supply-agreement price premiums (contract-for-
    // difference) after operating income is on liquidCapital. Conserves cash: the
    // supplier is credited and the buyer debited the same ₳ premium delta.
    if (supplyAgreementsEnabled && settleableAgreements && settleableAgreements.length > 0) {
      try {
        const legacyStep =
          journal.stage >= 2 && (await readJournal(journal))?.phases?.supplyAgreementSettlement;
        let freshSettledPremiums: SettledPremium[] | undefined;
        const supplyOutput: {
          settledCount: number;
          settledPremiums?: SettledPremium[];
          manifest?: SupplyCashPlanManifest;
        } = await runJournaledStepWithOutput(
          journal,
          legacyStep ? "supplyAgreementSettlement" : "supplyAgreementSettlementV2",
          legacyStep ? "refuse" : "rerun",
          async () => {
            const settled = await settleSupplyAgreements({
              db,
              lookups,
              agreements: settleableAgreements,
              contractSettlementByCorp,
              buyerDemandByCorpCommodity,
              producedByCorpCommodity: market.plantsEnabled ? producedByCorpCommodity : undefined,
              achievableByCorpCommodity: market.plantsEnabled
                ? achievableByCorpCommodity
                : undefined,
              plantsEnabled: market.plantsEnabled,
              // A funded turn prices premiums on what each pair really traded.
              fundedPairFlows: fundedSupplySummary?.pairFlows,
              realisedSupplierPrices: fundedSupplySummary?.realisedPrices,
              priceRatioByCommodity: lookups.priceRatioByCommodity,
              turn: turn ?? 0,
              now,
              thresholds,
              pendingProjectionsResumed: supplyProjectionsResumed,
              defer: deferAfterTurn,
            });
            supplyStep.mark("supply.settlement");
            freshSettledPremiums = settled.settledPremiums;
            return { settledCount: settled.settledCount, manifest: settled.manifest };
          }
        );
        supplyStep.mark("supply.journalOutput");
        if (!freshSettledPremiums && !supplyOutput.settledPremiums && !supplyOutput.manifest)
          throw new Error("Supply settlement journal output is incomplete");
        const settledCount = supplyOutput.settledCount;
        const settledPremiums =
          freshSettledPremiums ??
          supplyOutput.settledPremiums ??
          (supplyOutput.manifest
            ? (await loadSupplyPlanParts(db, supplyOutput.manifest)).flatMap(
                (part) => part.settledPremiums
              )
            : []);
        if (settledCount > 0) {
          logger.info("corporationTurn", `settled ${settledCount} supply-agreement premium(s)`);
        }

        // C5: intra-group cross-border pricing. Runs off the same settled premiums
        // rather than re-deriving them, so what the tax authority sees is exactly
        // what the contract priced. Best-effort.
        {
          try {
            const due =
              settledPremiums.length === 0
                ? await supplyAgreementsCollection(db).findOne(
                    {
                      $or: [
                        { transferPricingPendingAssessment: { $exists: true } },
                        {
                          transferPricingExposureAnchor: {
                            $gte: TRANSFER_PRICING_AUDIT_THRESHOLD_ANCHOR,
                          },
                          transferPricingClaim: { $exists: true },
                        },
                      ],
                    },
                    { projection: { _id: 1 } }
                  )
                : true;
            if (due) {
              const { applyTransferPricingAudit } =
                await import("@/lib/corporations/groups/applyTransferPricingAudit");
              const tp = await applyTransferPricingAudit(
                db,
                settledPremiums,
                lookups.domesticCorpTaxRateByCountry,
                turn ?? 0,
                now,
                {
                  membership: resolveGroupRows(lookups.corporations),
                  corporations: lookups.corpById,
                  ratesByCurrency: lookups.exchangeRatesByCurrency,
                }
              );
              supplyStep.mark("supply.transferPricingAudit");
              if (tp.auditsAssessed > 0) {
                logger.info(
                  "corporationTurn",
                  `transfer pricing: ${tp.auditsAssessed} assessment(s), ₳${Math.round(tp.totalAssessedAnchor).toLocaleString()} across ${tp.positionsTracked} tracked position(s)`
                );
                corpAuditEntries.push({
                  source: "turn",
                  category: "corp",
                  action: "corp.transfer_pricing_sweep",
                  phase: "corporationTurn",
                  subject: { type: "corpBatch", name: "transfer pricing sweep" },
                  outcome: "ok",
                  meta: {
                    positionsTracked: tp.positionsTracked,
                    auditsAssessed: tp.auditsAssessed,
                    assessedAnchor: Math.round(tp.totalAssessedAnchor),
                  },
                });
              }
              if (tp.errors.length > 0) {
                logger.warn("corporationTurn", "transfer pricing errors", {
                  errors: tp.errors.slice(0, 5),
                });
              }
            }
          } catch (err) {
            logger.error("corporationTurn", "transfer pricing audit failed:", err);
          }
        }
      } catch (err) {
        if (err instanceof CorporationTurnStepRefusedError) throw err;
        logger.error("corporationTurn", "supply-agreement settlement failed:", err);
      }
    }
    mark("supplyAgreementSettlement");
    // Phase 3d: IMF facility remittances (after operating income is written to liquidCapital).
    // WHY: Payment cap uses the same per-turn `income` as corp snapshots; cash moves rescued → IMF (USD).
    if (typeof turn === "number" && corpSnapshots.length > 0) {
      // Its frozen payment receipts also restore snapshot balances when a completed payment is replayed.
      await processImfBailoutPayments(db, turn, corpSnapshots, lookups.corporations);
    }
    mark("imfBailout");

    // Phase 3e (C4): group loss relief. Runs AFTER tax has been charged and after
    // IMF remittances, so it reads the same per-corp figures the treasury
    // actually collected against. Implemented as a rebate rather than a
    // consolidated recomputation, arithmetically identical for the turn, and
    // additive instead of unpicking the per-corp tax the whole snapshot is
    // derived from. Best-effort: a hiccup must not fail the turn.
    if (typeof turn === "number" && corpSnapshots.length > 0) {
      try {
        const { applyGroupLossRelief } = await import("@/lib/corporations/groups/applyGroupRelief");
        const relief = await runJournaledStepWithOutput(journal, "groupLossRelief", "refuse", () =>
          applyGroupLossRelief(
            db,
            corpSnapshots.map((snap) => ({
              corpId: snap.corpId,
              incomePreDividends: snap.incomePreDividends,
              federalTaxPaid: snap.federalTaxPaid,
              stateTaxPaid: snap.stateTaxPaid,
            })),
            turn,
            now,
            {
              corporations: lookups.corporations,
              exchangeRatesByCurrency: lookups.exchangeRatesByCurrency,
              thresholds,
            }
          )
        );
        if (relief.corpsCredited > 0) {
          logger.info(
            "corporationTurn",
            `group relief: ${relief.groupsRelieved} group(s), ${relief.corpsCredited} corp(s), ₳${Math.round(relief.totalReliefAnchor).toLocaleString()}`
          );
          corpAuditEntries.push({
            source: "turn",
            category: "corp",
            action: "corp.group_loss_relief",
            phase: "corporationTurn",
            subject: { type: "corpBatch", name: "group loss relief" },
            outcome: "ok",
            meta: {
              groups: relief.groupsRelieved,
              corps: relief.corpsCredited,
              reliefAnchor: Math.round(relief.totalReliefAnchor),
            },
          });
        }
        if (relief.errors.length > 0) {
          logger.error("corporationTurn", "group relief errors:", undefined, {
            errors: relief.errors.slice(0, 5),
          });
        }
      } catch (err) {
        if (err instanceof CorporationTurnStepRefusedError) throw err;
        logger.error("corporationTurn", "group loss relief failed:", err);
      }
    }
    mark("groupLossRelief");
  })();
  const groupSynergiesTask = (async () => {
    // Phase 3f (C6): group operating synergies. A group's members converge toward
    // its best marketing and logistics capability, upward only, so acquiring a
    // weak subsidiary never drags a strong parent down. Best-effort.
    if (typeof turn === "number") {
      try {
        const { applyGroupSynergies } = await import("@/lib/corporations/groups/applySynergies");
        const synergies = await runJournaledStepWithOutput(journal, "groupSynergies", "rerun", () =>
          applyGroupSynergies(db, turn, {
            groupMembership,
            strengthUpkeepStage: lookups.strengthUpkeepStage,
          })
        );
        if (synergies.corpsLifted > 0) {
          logger.info(
            "corporationTurn",
            `group synergies: lifted ${synergies.corpsLifted} corp(s) across ${synergies.groupsProcessed} group(s)`
          );
        }
        if (synergies.errors.length > 0) {
          logger.error("corporationTurn", "group synergy errors:", undefined, {
            errors: synergies.errors.slice(0, 5),
          });
        }
      } catch (err) {
        if (err instanceof CorporationTurnStepRefusedError) throw err;
        logger.error("corporationTurn", "group synergies failed:", err);
      }
    }
    mark("groupSynergies");
  })();

  // Phase 4 (+4b diagnostic): Update domestic/foreign corporate profits tax
  // bases (75% GDP-derived floor + 25% actual annualised corp income), see
  // updateCorporateTaxBases for the currency convention (v0.2.6 locked
  // decision #3) and the per-turn income-split diagnostic log.
  const corporateTaxBasesTask = runJournaledStep(journal, "corporateTaxBases", "refuse", () =>
    updateCorporateTaxBases({
      db,
      lookups,
      domesticIncomeByCountry,
      foreignIncomeByCountry,
      domesticIncomeByOperatingState,
      foreignIncomeByOperatingState,
      universalTaxByCountry,
    })
  );

  // O1c (design §5): persist paid growth investment per operating state, turn-
  // tagged so the metric engine only counts THIS turn's flow (fresh-or-zero).
  // Stored in ₳; the metric engine converts + caps.
  const growthInvestmentTask = (async () => {
    if (growthInvestmentByOperatingState.size === 0) return;
    const investTurn = turn ?? 0;
    const stateInvestOps = Array.from(growthInvestmentByOperatingState, ([stateId, anchor]) => ({
      updateOne: {
        filter: { _id: stateId },
        update: {
          $set: { corpGrowthInvestmentAnchor: anchor, corpGrowthInvestmentTurn: investTurn },
        },
      },
    }));
    await runJournaledStep(journal, "growthInvestment", "rerun", () =>
      statesCollection(db)
        .bulkWrite(stateInvestOps, { ordered: false })
        .then(() => undefined)
    );
  })();
  const budgetRefresh = corporateTaxBasesTask.then(async () => {
    mark("taxBases(fed+state)");
    await refreshNationalBudgetRevenue(db);
    await settlePendingProgramFits(db, turn ?? 0);
    mark("refreshNationalBudget");
  });
  const outcomes = await Promise.allSettled([
    cashSettlements,
    groupSynergiesTask,
    budgetRefresh,
    growthInvestmentTask,
  ]);
  for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;

  // Phase 6: Pay CEO salaries + dividends to characters' personal balance
  // (in the corporation's country currency for proper forex support)
  // Split payments: keys prefixed with "imperial:" go to imperialCharacters collection
  // keys prefixed with "npp:" go to npps collection
  const charPayments = new Map<string, Map<CurrencyCode, number>>();
  const imperialPayments = new Map<string, Map<CurrencyCode, number>>();
  const nppPayments = new Map<string, Map<CurrencyCode, number>>();

  for (const paymentMap of [ceoSalaryPayments, dividendPayments]) {
    for (const [id, currMap] of paymentMap) {
      const isImperial = id.startsWith("imperial:");
      const isNpp = id.startsWith("npp:");
      const cleanId = isImperial
        ? id.slice("imperial:".length)
        : isNpp
          ? id.slice("npp:".length)
          : id;
      const targetMap = isImperial ? imperialPayments : isNpp ? nppPayments : charPayments;

      if (!targetMap.has(cleanId)) targetMap.set(cleanId, new Map());
      const merged = targetMap.get(cleanId)!;
      for (const [currency, amount] of currMap) {
        merged.set(currency, (merged.get(currency) ?? 0) + amount);
      }
    }
  }

  const currencyIncomeFaceByCharacterId = new Map<string, Map<CurrencyCode, number>>();
  for (const [id, currMap] of charPayments) {
    currencyIncomeFaceByCharacterId.set(id, new Map(currMap));
  }
  mark("paymentAggregation");
  const payoutCurrencies = new Set<CurrencyCode>();
  for (const amounts of charPayments.values()) {
    for (const [currency, amount] of amounts) {
      if (amount > 0) payoutCurrencies.add(currency);
    }
  }
  const ambiguousLocCurrencies = new Set<CurrencyCode>();
  for (const currency of payoutCurrencies) {
    const rate = lookups.exchangeRatesByCurrency.get(currency);
    if (rate !== undefined && rate === eraRateForCurrency(currency, lookups.preset)) {
      ambiguousLocCurrencies.add(currency);
    }
  }
  // LOC earnings use live quotes. The turn map can also contain an authored
  // quote, distinguishable only by checking the live rows.
  const liveLocRatesPromise = ambiguousLocCurrencies.size
    ? loadExchangeRatesMap(db)
    : Promise.resolve(undefined);

  // Reserve current taxes and old arrears atomically with each net payout.
  // Gross maps remain available for earnings history and tax-tier observations.
  const taxableDividendPayments = new Map<string, Map<CurrencyCode, number>>();
  for (const [id, amounts] of dividendPayments) {
    taxableDividendPayments.set(id, new Map(amounts));
  }
  const payoutCredits: IncomeCredit[] = [];
  for (const [ownerCollection, payments] of [
    ["characters", charPayments],
    ["imperialCharacters", imperialPayments],
  ] as const) {
    for (const [id, amounts] of payments)
      for (const [currency, gross] of amounts) {
        const recipientKey = ownerCollection === "imperialCharacters" ? "imperial:" + id : id;
        const capital =
          lookups.stockHoldingTaxStartTurn !== undefined &&
          (turn ?? 0) >= lookups.stockHoldingTaxStartTurn
            ? (capitalDividendPayments.get(recipientKey)?.get(currency) ?? 0)
            : 0;
        const taxable = taxableDistribution(
          gross,
          capital,
          passThroughTaxedDividendPayments.get(recipientKey)?.get(currency) ?? 0,
          Math.max(0, gross - (dividendPayments.get(recipientKey)?.get(currency) ?? 0))
        );
        payoutCredits.push({
          characterId: new ObjectId(id),
          ownerCollection,
          currency,
          gross,
          destination: forexEnabled ? "currencyBalances.personal." + currency : "cashOnHand",
          ...taxable,
        });
      }
  }
  if (typeof turn !== "number" && payoutCredits.length)
    throw new Error("Income payout needs a turn identity");
  const characterPayouts = async () => {
    if (!payoutCredits.length) return [];
    const referenceContext = await loadIncomePayoutReferenceContext(db, payoutCredits, turn ?? 0);
    return creditIncomeAfterTax(db, "corporation", turn ?? 0, now, payoutCredits, {
      acceptAppliedReceipt: journal.stage >= 2,
      referenceContext,
    });
  };
  // Phase 6b: Credit NPP CEO salaries and dividends to the NPP's PERSONAL wealth
  // (currencyBalances.personal, per corp currency), mirroring the player path in
  // Phase 6. Dividend/CEO income is OWNERSHIP income and belongs to personal net
  // worth, which the balance metric measures; the campaign war chest (`funds`,
  // topped up by nppFundGeneration) is operating capital and is deliberately
  // excluded from wealth. Crediting `funds` would hide NPP ownership income
  // from the wealth measure. NPPs carry currencyBalances (npp.ts), processed by
  // the savings/portfolio phases.
  const nppPayouts = async () => {
    if (!nppPayments.size) return;
    const nppOps: AnyBulkWriteOperation[] = [];
    for (const [nppIdStr, currencyAmounts] of nppPayments) {
      const inc: Record<string, number> = {};
      for (const [currency, amount] of currencyAmounts) {
        if (amount > 0) {
          inc[`currencyBalances.personal.${currency}`] = Math.round(amount);
        }
      }
      if (Object.keys(inc).length > 0) {
        nppOps.push({
          updateOne: {
            filter: { _id: new ObjectId(nppIdStr) },
            update: { $inc: inc },
          },
        });
      }
    }
    if (nppOps.length > 0) {
      await runJournaledStep(journal, "nppPayments", "refuse", () =>
        nppsCollection<Document>(db)
          .bulkWrite(nppOps, { ordered: false })
          .then(() => undefined)
      );
    }
    mark("imperial+nppPayments");
  };

  // Player and imperial withholding share one tax receipt and Treasury batch.
  const [charactersPaid, nppsPaid, liveLocRatesResult] = await Promise.allSettled([
    characterPayouts(),
    nppPayouts(),
    liveLocRatesPromise,
  ]);
  if (charactersPaid.status === "rejected") throw charactersPaid.reason;
  if (nppsPaid.status === "rejected") throw nppsPaid.reason;
  if (liveLocRatesResult.status === "rejected") throw liveLocRatesResult.reason;
  const liveLocRates = liveLocRatesResult.value;
  const currencyIncomeInternalByCharacterId = new Map<string, number>();
  for (const [charIdStr, currencyAmounts] of charPayments) {
    let internal = 0;
    for (const [currency, amount] of currencyAmounts) {
      if (amount <= 0) continue;
      const rate = ambiguousLocCurrencies.has(currency)
        ? liveLocRates?.[currency]
        : lookups.exchangeRatesByCurrency.get(currency);
      if (!rate || rate <= 0) continue;
      internal += toInternalUnits(amount, rate);
    }
    if (internal > 0) currencyIncomeInternalByCharacterId.set(charIdStr, internal);
  }
  const netCredits = charactersPaid.value;
  for (const credit of netCredits) {
    const id = credit.characterId.toHexString();
    const payments = credit.ownerCollection === "characters" ? charPayments : imperialPayments;
    payments.get(id)?.set(credit.currency, credit.net);
    if (credit.ownerCollection === "characters") {
      const dividend = dividendPayments.get(id)?.get(credit.currency);
      if (dividend !== undefined)
        dividendPayments
          .get(id)!
          .set(credit.currency, credit.gross > 0 ? (dividend * credit.net) / credit.gross : 0);
    }
  }
  mark("tax+charPayments");

  // Phase 6a: Auto-convert dividend income back to each holder's home currency.
  // One `executeMarketMakerTrade` per (character, foreign currency), dividends paid
  // this turn across all corps in that currency are aggregated into a single trade,
  // which contributes to forex volume/pressure for the involved currency pair.
  // Gated on forexEnabled; CEO salary is left in the paying corp's currency by design.
  // Note: only processes regular character dividends; imperial dividends use the
  // "imperial:" prefix convention and were already separated into imperialPayments above.
  if (forexEnabled && dividendPayments.size > 0 && typeof turn === "number") {
    const regularDividendPayments: [string, Map<CurrencyCode, number>][] = [];
    const divCharIds: ObjectId[] = [];
    for (const entry of dividendPayments) {
      const id = entry[0];
      if (!id.startsWith("imperial:") && !id.startsWith("npp:")) {
        regularDividendPayments.push(entry);
        divCharIds.push(new ObjectId(id));
      }
    }
    if (regularDividendPayments.length > 0) {
      const [divChars, quoteContext] = await Promise.all([
        charactersCollection(db)
          .find({ _id: { $in: divCharIds } }, { projection: { countryId: 1 } })
          .batchSize(500)
          .toArray(),
        loadConversionQuoteContext(db, gameState?.euroMonetaryUnion),
      ]);
      const charById = new Map<string, (typeof divChars)[number]>();
      for (let i = 0; i < divChars.length; i++) {
        const c = divChars[i];
        charById.set(c._id.toString(), c);
      }

      await runInLanes(regularDividendPayments, 8, async ([charIdStr, currMap]) => {
        const char = charById.get(charIdStr);
        if (!char) return;
        const homeCurrency = getHomeCurrency(char, gameState?.preset);
        for (const [currency, amount] of currMap) {
          if (currency === homeCurrency || amount <= 0) continue;
          await executeMarketMakerTrade(db, {
            characterId: char._id,
            countryId: char.countryId as CountryId,
            fromCurrency: currency,
            toCurrency: homeCurrency,
            amount,
            turn,
            source: "auto_dividend",
            quoteContext,
          });
        }
      });
    }
  }

  mark("marketMakerDividendConv");
  // Emit corp_revenue / corp_tax_paid (per corp), corp_salary / corp_dividend
  // (per character) and gov_tax_revenue (per country) ledger rows, see
  // emitCorporationTurnTx for the Phase-3 split rationale and tax fold-in.
  // Ledger rows dedupe on their key, so a repeat after an interruption is safe.
  let turnLedgerTask: Promise<void> | undefined;
  const startTurnLedger = () => {
    if (turnLedgerTask) return turnLedgerTask;
    turnLedgerTask = runJournaledStep(journal, "emitTx", "rerun", () =>
      emitCorporationTurnTx({
        db,
        lookups,
        corpSnapshots,
        ceoSalaryPayments,
        dividendPayments: taxableDividendPayments,
        passThroughTaxedDividendPayments,
        dividendTaxPaidByCountry,
        capitalDividendPayments:
          lookups.stockHoldingTaxStartTurn !== undefined &&
          (turn ?? 0) >= lookups.stockHoldingTaxStartTurn
            ? capitalDividendPayments
            : undefined,
        turn,
        now,
        thresholds,
        incomeTaxAtSource: true,
      })
    );
    void turnLedgerTask.catch(() => undefined);
    ledgerTasks.push(turnLedgerTask);
    return turnLedgerTask;
  };
  // Kept in ledgerTasks: crisisV2Turn reads current-turn marketCapHistory before end-of-turn drain.
  const startMarketCapPublication = (label: string, publish: () => Promise<void>) => {
    const started = performance.now();
    const publication = publish().finally(() =>
      recordPhaseSubstep("payouts.marketCapPublication", performance.now() - started)
    );
    void publication.catch(() => undefined);
    deferAfterTurn(label, () => publication);
    ledgerTasks.push(publication.catch(() => undefined));
  };
  await runJournaledStep(journal, "shareMarketTurn", "refuse", () =>
    settleShareMarketTurn({
      db,
      now,
      turn,
      lookups,
      corpSnapshots,
      dividendIncomeReceivedByCorpId,
      dividendTaxPaidByCountry,
      rng: makeSeededRng(`marketCapCandle:${turn}${CORP_TURN_RNG_SALT}`),
      mark,
      afterOrders: startTurnLedger,
      publishMarketCap: startMarketCapPublication,
    })
  );

  // Dissolution votes and nationalizations stamp the existing transaction rows.
  await Promise.all([startTurnLedger(), fundDividendsTask]);
  mark("emitTx(revenue/salary/tax)");

  // Phase 9: Auto-finalize due/certain shareholder votes, then send closing reminders.
  if (typeof turn === "number") {
    const autoFundMod = import("@/lib/corporations/subsidiaries/autoFund");
    const turnCleanupMod = import("@/lib/corporations/subsidiaries/turnCleanup");
    const groupRestructuringMod =
      import("@/lib/corporations/subsidiaries/commands/groupRestructuringSettle");
    const mergerReviewMod = import("@/lib/corporations/mergerReview/lifecycle");
    const antitrustMod = import("./antitrustCompliance");
    const nppInsolvencyMod = import("@/lib/turn/corporation/nppInsolvencyDissolution");
    // Avoid unhandled rejections if an earlier Phase-9 step throws.
    for (const mod of [
      autoFundMod,
      turnCleanupMod,
      groupRestructuringMod,
      mergerReviewMod,
      antitrustMod,
      nppInsolvencyMod,
    ]) {
      void mod.catch(() => undefined);
    }
    // Await the resolver so vote effects are part of the completed corporation turn.
    await runJournaledStep(journal, "voteAutoResolve", "refuse", () =>
      processVoteAutoResolve(
        db,
        turn,
        forexEnabled,
        lookups.stockHoldingTaxStartTurn !== undefined && turn >= lookups.stockHoldingTaxStartTurn
      )
    );
    void processVoteReminders(db, turn).catch((error: unknown) =>
      logger.error("corporationTurn", "vote reminder sweep failed:", error)
    );
    mark("voteAutoResolve");
    // Resolve nationalizations whose notice window has elapsed (spec §14): cure-cancel
    // or complete the taking. Awaited so its effects land within this corp turn.
    await runJournaledStep(journal, "pendingNationalizations", "refuse", () =>
      processPendingNationalizations(db, turn)
    );
    // Resolve privatization auctions whose bid window has closed (spec §13.3):
    // sell to the top bidder or re-absorb the unsold carve-out.
    await runJournaledStep(journal, "nationalizationAuctions", "refuse", () =>
      processNationalizationAuctions(db, turn)
    );
    mark("nationalizations");

    // Financial-distress clock for the executive-nationalization grace window.
    // Runs last, after pending takings may have removed seized corps and all
    // liquidCapital writes have settled, so it reads each surviving player corp's
    // post-turn cash. Best-effort: a hiccup must not fail the turn.
    try {
      await runJournaledStep(journal, "financialDistress", "refuse", () =>
        trackFinancialDistress(db, turn)
      );
    } catch (err) {
      if (err instanceof CorporationTurnStepRefusedError) throw err;
      logger.error("corporationTurn", "financial-distress tracking failed", err);
    }
    mark("financialDistress");

    // Automatic parent funding of subsidiaries (suggestion 525): parents with
    // an enabled rule send configured transfers once per turn, capped by the
    // parent's available cash. Runs before the zombie cleanup so a rule whose
    // control is still valid funds this turn; cleanup then prunes stale rules.
    try {
      const autoFundStarted = performance.now();
      const { applySubsidiaryAutoFunding } = await autoFundMod;
      const autoFund = await runJournaledStepWithOutput(
        journal,
        "subsidiaryAutoFund",
        "refuse",
        () =>
          applySubsidiaryAutoFunding(db, {
            turn: turn ?? 0,
            now,
            corporations: lookups.corporations,
            corpSnapshots,
            fxRatesByCurrency: lookups.exchangeRatesByCurrency,
          })
      );
      recordPhaseSubstep("payouts.subsidiaryAutoFund", performance.now() - autoFundStarted);
      if (autoFund.applied > 0) {
        logger.info(
          "corporationTurn",
          `auto-funded ${autoFund.applied} subsidiary(ies), anchor total ${autoFund.totalAnchor}`
        );
        corpAuditEntries.push({
          source: "turn",
          category: "corp",
          action: "corp.subsidiary_auto_fund",
          phase: "corporationTurn",
          subject: { type: "corpBatch", name: "subsidiary auto-funding" },
          outcome: "ok",
          meta: {
            applied: autoFund.applied,
            skipped: autoFund.skipped,
            totalAnchor: autoFund.totalAnchor,
          },
        });
      }
      if (autoFund.errors.length > 0) {
        logger.error("corporationTurn", "subsidiary auto-funding errors:", autoFund.errors);
      }
    } catch (err) {
      if (err instanceof CorporationTurnStepRefusedError) throw err;
      logger.error("corporationTurn", "subsidiary auto-funding failed:", err);
    }

    // Subsidiary corporations (dynamic import to avoid circular deps): clear the
    // formalization marker + dividend-floor fields on any corp whose controlling
    // parent has slipped below 50% voting power. Derived-model equivalent of
    // auto-dissolution; no synergy work. Best-effort.
    try {
      const { cleanupZombieSubsidiaries } = await turnCleanupMod;
      const cleared = await runJournaledStepWithOutput(journal, "subsidiaryCleanup", "refuse", () =>
        cleanupZombieSubsidiaries(db, lookups.corporations, now)
      );
      if (cleared > 0) {
        logger.info("corporationTurn", `cleared ${cleared} zombie subsidiary marker(s)/floor(s)`);
        corpAuditEntries.push({
          source: "turn",
          category: "corp",
          action: "corp.subsidiary_cleanup",
          phase: "corporationTurn",
          subject: { type: "corpBatch", name: "zombie subsidiary cleanup" },
          outcome: "ok",
          meta: { count: cleared },
        });
      }
    } catch (err) {
      if (err instanceof CorporationTurnStepRefusedError) throw err;
      logger.error("corporationTurn", "subsidiary cleanup failed:", err);
    }

    // Complete due timed subsidiary mergers and sector transfers, and prune
    // expired financial_services advisory schedules.
    try {
      const restructuringStarted = performance.now();
      const { settleDueGroupTransitions } = await groupRestructuringMod;
      const settled = await runJournaledStepWithOutput(
        journal,
        "groupRestructuring",
        "refuse",
        () => settleDueGroupTransitions(db, lookups.corporations, turn, now)
      );
      recordPhaseSubstep("payouts.groupRestructuring", performance.now() - restructuringStarted);
      if (
        settled.mergesCompleted > 0 ||
        settled.transfersCompleted > 0 ||
        settled.aborted > 0 ||
        settled.failed > 0
      ) {
        if (settled.aborted > 0 || settled.failed > 0) {
          logger.warn("corporationTurn", "group restructuring settlements had aborts or failures", {
            turn,
            ...settled,
          });
        }
        corpAuditEntries.push({
          source: "turn",
          category: "corp",
          action: "corp.group_restructuring_settled",
          phase: "corporationTurn",
          subject: { type: "corpBatch", name: "subsidiary group restructuring" },
          outcome: settled.failed > 0 ? "error" : "ok",
          meta: settled,
        });
      }
    } catch (err) {
      if (err instanceof CorporationTurnStepRefusedError) throw err;
      logger.error("corporationTurn", "group restructuring settlement failed", err);
    }

    // Merger review (C3): decide every referral whose deadline has passed on the
    // published bands, then fine any corporation still sitting on an overdue
    // divestiture order. Runs after subsidiary cleanup so the controlled-group
    // measurement reads settled ownership. Best-effort: a hiccup must not fail
    // the turn.
    mark("subsidiaryCleanup");
    try {
      const [{ resolveDueMergerReviews, fineOverdueDivestitures }, { processAntitrustCompliance }] =
        await Promise.all([mergerReviewMod, antitrustMod]);
      const { resolved, fined, cleared, totalAnchor, antitrust } = await runJournaledStepWithOutput(
        journal,
        "mergerReview",
        "refuse",
        async () => {
          const due = await resolveDueMergerReviews(db, turn);
          const fines = await fineOverdueDivestitures(db, turn, {
            stateCountryMap: lookups.stateCountryMap,
            exchangeRatesByCurrency: lookups.exchangeRatesByCurrency,
            corpById: lookups.corpById,
          });
          const compliance = await processAntitrustCompliance(db, lookups, turn);
          return {
            resolved: due.resolved,
            fined: fines.fined,
            cleared: fines.cleared,
            totalAnchor: fines.totalAnchor,
            antitrust: compliance,
          };
        }
      );
      if (resolved > 0 || fined > 0 || cleared > 0) {
        logger.info(
          "corporationTurn",
          `merger review: ${resolved} referral(s) resolved on deadline, ${cleared} satisfied divestiture(s) cleared, ${fined} overdue divestiture(s) fined`
        );
        corpAuditEntries.push({
          source: "turn",
          category: "corp",
          action: "corp.merger_review_sweep",
          phase: "corporationTurn",
          subject: { type: "corpBatch", name: "merger review sweep" },
          outcome: "ok",
          meta: { resolved, fined, finesAnchor: totalAnchor, ...antitrust },
        });
      }
    } catch (err) {
      if (err instanceof CorporationTurnStepRefusedError) throw err;
      logger.error("corporationTurn", "merger review sweep failed:", err);
    }

    // NPP-corp bankruptcy exit: player corps get nationalized/dissolved when
    // they fail, but NPP corps had no such exit and bled to arbitrarily
    // negative liquidCapital forever. Wind down the terminally-insolvent ones
    // (see nppInsolvencyDissolution.ts). Runs after distress tracking so it
    // reads the same post-turn cash. Best-effort.
    mark("mergerReview");
    try {
      const insolvencyStarted = performance.now();
      const { processNppInsolventCorpDissolution } = await nppInsolvencyMod;
      const dissolveResult = await runJournaledStepWithOutput(
        journal,
        "nppInsolvencyDissolution",
        "refuse",
        () =>
          processNppInsolventCorpDissolution(
            db,
            turn,
            currentYear === undefined ? undefined : { currentYear }
          )
      );
      recordPhaseSubstep("payouts.nppInsolvencyDissolution", performance.now() - insolvencyStarted);
      if (dissolveResult.dissolved > 0) {
        logger.info(
          "corporationTurn",
          `auto-dissolved ${dissolveResult.dissolved}/${dissolveResult.candidates} terminally-insolvent NPP corp(s)`
        );
      }
    } catch (err) {
      if (err instanceof CorporationTurnStepRefusedError) throw err;
      logger.error("corporationTurn", "NPP insolvency dissolution failed", err);
    }
  }
  mark("nppInsolvencyDissolution");

  if (
    typeof turn === "number" &&
    lookups.corporations.some((corp) => (corp.operatingReserveFundingPerTurn ?? 0) > 0)
  ) {
    const reserveStarted = performance.now();
    await runJournaledStep(journal, "fundProtectedOperatingReserves", "rerun", () =>
      fundProtectedOperatingReserves(db, turn)
    );
    recordPhaseSubstep(
      "payouts.fundProtectedOperatingReserves",
      performance.now() - reserveStarted
    );
  }

  // One bulk write for the whole turn's aggregate corp-audit entries, never
  // per-corp (perf guard, see comment above `corpAuditEntries`).
  if (corpAuditEntries.length > 0) {
    recordAuditBulk(corpAuditEntries);
  }
  return { currencyIncomeInternalByCharacterId, currencyIncomeFaceByCharacterId };
}

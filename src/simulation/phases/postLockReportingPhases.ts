// Post-lock reporting serves the admin health and ledger dashboards, portfolio
// pages and suspect scans, rankings and recaps, career profiles and achievements,
// party history and analytics, research exports, and country briefs and news.
// Elections consume primary ballots, approval and metric history. Inflation and
// bond policy consume rate history and money supply. Living conflicts consume
// vital signs, which use stock listings. The ledger audit reads closing balances
// and entries stamped for that turn, then attaches its findings to vital signs.
import { logger } from "@/lib/observability/logger";
import {
  resolveLongHorizonContext,
  resolveLongHorizonWorld,
} from "@/lib/telemetry/longHorizon/telemetry";
import { appendCountryTurnTelemetry } from "@/lib/telemetry/research/countryTurn";
import { appendSecurityTelemetry } from "@/lib/telemetry/research/securities";
import { snapshotPartyHistory } from "@/lib/turn/partyHistorySnapshot";
import { syncCareerPosts } from "@/lib/careerPosts/sync";
import {
  snapshotPortfolioValues,
  snapshotCorporationPortfolioValues,
  type PortfolioSnapshotReads,
} from "@/lib/turn/portfolioSnapshot";
import { generateInvestorRankingSnapshot } from "@/lib/turn/stockExchangeSnapshot";
import { processGameHealthSnapshot } from "@/lib/turn/gameHealthSnapshot";
import { processCountryBriefs } from "@/lib/country/background/countryBriefs";
import { isLedgerShadowEnabledFromConfig } from "@/lib/ledger/featureFlag";
import { reconcileTurn } from "@/lib/ledger/reconcile";
import { flushTurnFinancialLog } from "@/lib/turn/bondTurnLedger";
import { attachVitalSignsReconciliation } from "@/lib/turn/economicVitalSigns";
import { vitalSignsWindowStart } from "@/lib/economy/economicVitalSignsHelpers";
import { prefetchLedgerHistory } from "@/lib/economy/ledgerTurnoverCache";
import { snapshotEconomicVitalSigns } from "@/lib/economy/economicVitalSigns";
import {
  generateStockExchangeSnapshots,
  generateWealthListSnapshots,
} from "@/lib/turn/stockExchangeSnapshot";
import { snapshotMetricHistory } from "@/lib/metricHistory";
import { appendMacroTelemetry } from "@/lib/telemetry/longHorizon/telemetry";
import { reconcilePartyMemberCounts } from "@/lib/turn/partyOrg/reconcileMemberCounts";
import { processTopSectorsRecompute } from "@/lib/turn/state/topSectorsRecompute";
import type { PostLockReportingStep } from "@/simulation/engine/postLockReporting";
import { isWorldStillOnTurn } from "@/simulation/engine/postLockReporting";
import type { ReconcileReport } from "@/lib/ledger/types";
import { getSnapshotCadencePredicate } from "./snapshotCadence";
import { advanceNationalGoals } from "@/lib/nationalGoals/nationalGoals";
import { advanceNationalQuestions } from "@/lib/nationalQuestion/nationalQuestion";
import { getCountryConfig } from "@/lib/constants/countries";
import { loadCountryNameOverrides } from "@/lib/country/countryIdentity";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { snapshotApprovalsForTurn } from "@/lib/utils/approvalSnapshotRun";
import { snapshotInterestRateHistory } from "@/lib/turn/interestRateSnapshot";
import { publishBankLoanInterestHistory } from "@/lib/banking/publishLoanInterest";
import * as Sentry from "@sentry/nextjs";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { RESET_V2_COUNTRIES, resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { snapshotMoneySupply } from "@/lib/moneySupply/snapshot";

type PrefetchedLedgerReconcile = { ran: false } | { ran: true; report: ReconcileReport | null };

// Shared between closingReports and ledgerReconcile inside a single
// runPostLockReporting invocation (both receive the same reportingContext object).
const prefetchedLedgerReconcileByContext = new WeakMap<
  object,
  Promise<PrefetchedLedgerReconcile>
>();

export const postLockReportingSteps: readonly PostLockReportingStep[] = [
  {
    // Grade the committed turn's complete phase statuses and warnings first.
    key: "turnHealth",
    phases: ["gameHealthSnapshot"],
    async execute(context, runtime) {
      const { db, newTurn, currentYear, warnings, phaseStatuses } = context;
      try {
        const { reconcileFundsVoteSettlements } =
          await import("@/lib/parties/reconcileFundsVoteSettlements");
        await reconcileFundsVoteSettlements(db, newTurn);
      } catch (error) {
        logger.error("party-funds", "Could not retry approved funding votes after the turn", error);
      }
      const healthResult = await runtime.runPhase("gameHealthSnapshot", () =>
        processGameHealthSnapshot(
          db,
          newTurn,
          currentYear,
          context.committedDurationMs,
          warnings.length === 0,
          [...warnings],
          phaseStatuses
        )
      );
      if (healthResult) context.phaseResults.gameHealthSnapshot = healthResult;
    },
  },
  {
    key: "resetMetricRefresh",
    phases: ["resetMetricRefresh"],
    async execute(context, runtime) {
      const { db, newTurn, currentYear } = context;
      if (
        !RESET_V2_COUNTRIES.some(
          (country) =>
            resetSystemVersionsForCountry(context.gameState, RESET_V2_READY, country).metrics ===
            "v2"
        )
      ) {
        await runtime.markPhaseSkipped(
          "resetMetricRefresh",
          "featureDisabled",
          "Skipped because the reset metrics v2 gate is inactive."
        );
        return;
      }
      const gameState = await gameStateCollection(db).findOne({
        _id: "current",
        currentTurn: newTurn,
      });
      if (!gameState) throw new Error("Committed game state is unavailable for reset metrics");
      const [{ collectResetMetricOwnerReadings }, { refreshResetMetricSnapshotsTurn }] =
        await Promise.all([
          import("@/lib/resetMetrics/collectOwnerReadings"),
          import("@/lib/resetMetrics/refreshTurn"),
        ]);
      await runtime.runPhase("resetMetricRefresh", () =>
        refreshResetMetricSnapshotsTurn({
          db,
          gameState,
          turn: newTurn,
          ownerReadings: (boards) =>
            collectResetMetricOwnerReadings(db, boards, newTurn, currentYear),
        })
      );
    },
  },
  {
    key: "closingReports",
    phases: [
      "approvalSnapshot",
      "interestRateSnapshot",
      "stockExchangeSnapshot",
      "wealthListSnapshot",
      "moneySupplySnapshot",
      "economicVitalSigns",
      "metricHistory",
      "partyMemberCountReconcile",
      "topSectorsRecompute",
    ],
    async execute(context, runtime) {
      const { db, newTurn, currentYear, gameNow, phaseResults } = context;
      let longHorizonContextP: ReturnType<typeof resolveLongHorizonContext> | undefined;
      const getLongHorizonContext = () =>
        (longHorizonContextP ??= resolveLongHorizonContext(db, newTurn));
      const loanInterestP = publishBankLoanInterestHistory(db, newTurn).catch((error: unknown) => {
        Sentry.captureException(error, {
          tags: { operation: "publish-bank-loan-interest" },
          extra: { turn: newTurn },
        });
      });
      const stockExchangeP = runtime.runPhase("stockExchangeSnapshot", () =>
        generateStockExchangeSnapshots(newTurn, db, loanInterestP)
      );
      const wealthListP = runtime.runPhase("wealthListSnapshot", () =>
        generateWealthListSnapshots(newTurn, db)
      );
      const moneySupplyP = runtime
        .runPhase("moneySupplySnapshot", () => snapshotMoneySupply(db, newTurn))
        .then((currenciesProcessed) => {
          if (currenciesProcessed !== null) {
            phaseResults.moneySupplySnapshot = { currenciesProcessed };
          }
        });
      const history = runtime.isPhaseEligible?.("economicVitalSigns")
        ? prefetchLedgerHistory(db, vitalSignsWindowStart(newTurn), newTurn)
        : undefined;
      const vitalSignsP = Promise.all([stockExchangeP, wealthListP, moneySupplyP])
        .then(() =>
          runtime.runPhase("economicVitalSigns", () =>
            snapshotEconomicVitalSigns(db, newTurn, history)
          )
        )
        .then((snapshot) => {
          if (snapshot) {
            phaseResults.economicVitalSigns = {
              snapshotTurn: snapshot.turn,
              domainsAvailable: [
                snapshot.goods.pooledFillRate,
                snapshot.trade.intentFulfillmentRate,
                snapshot.production.physicalSellThrough,
                snapshot.firms.marketCapHhi,
                snapshot.securities.activeTradedListingShare,
                snapshot.households.wealthGini,
                snapshot.money.medianAnnualizedM2GrowthPct,
              ].filter((item) => item.value !== null).length,
            };
          }
        });
      const ledgerReconcileP =
        isLedgerShadowEnabledFromConfig(context.config) &&
        runtime.isPhaseEligible?.("ledgerReconcile") !== false
          ? (async (): Promise<PrefetchedLedgerReconcile> => {
              const current = await isWorldStillOnTurn(db, newTurn);
              if (!current) return { ran: false };
              // Drain deferred bond/fund financial logs before reconciling so
              // stockVsFlow compares against the complete ledger for newTurn.
              await flushTurnFinancialLog(db, "bond", newTurn);
              await flushTurnFinancialLog(db, "fund", newTurn);
              const report = await reconcileTurn(db, newTurn, {
                savingsAccountsMode: context.config?.savingsAccountsMode ?? null,
              });
              return { ran: true, report };
            })()
          : undefined;
      if (ledgerReconcileP) {
        // Attach a rejection handler now so a closingReports failure cannot trigger
        // an unhandled rejection before ledgerReconcile awaits the result.
        void ledgerReconcileP.catch(() => undefined);
        prefetchedLedgerReconcileByContext.set(context, ledgerReconcileP);
      }
      await Promise.all([
        runtime.runPhase("approvalSnapshot", async () => {
          const longHorizonCtx = await getLongHorizonContext();
          const result = await snapshotApprovalsForTurn(
            db,
            newTurn,
            longHorizonCtx ?? undefined,
            context.config?.privateBankingEnabled === true,
            context.config?.marketAdjustmentStage ?? 0,
            context.config?.consumerInflationExpectationsEnabled === true
          );
          phaseResults.approvalSnapshot = { countriesProcessed: result?.countriesProcessed ?? 0 };
          // Scored after the snapshot, so a goal is judged on this turn's approval.
          await advanceNationalGoals(db, newTurn).catch((error: unknown) => {
            Sentry.captureException(error, {
              tags: { operation: "advance-national-goals" },
              extra: { turn: newTurn },
            });
          });
          await Promise.all([loadCountryNameOverrides(db), getGameStatePreset(db)])
            .then(([names, preset]) =>
              advanceNationalQuestions(
                db,
                newTurn,
                currentYear,
                (id) => names[id] ?? getCountryConfig(id, preset).name
              )
            )
            .catch((error: unknown) => {
              Sentry.captureException(error, {
                tags: { operation: "advance-national-questions" },
                extra: { turn: newTurn },
              });
            });
        }),
        runtime.runPhase("interestRateSnapshot", () => snapshotInterestRateHistory(db, newTurn)),
        loanInterestP,
        stockExchangeP,
        wealthListP,
        moneySupplyP,
        vitalSignsP,
        runtime.runPhase("metricHistory", async () => {
          const longHorizonCtx = await getLongHorizonContext();
          const [snapshotsTaken] = await Promise.all([
            snapshotMetricHistory(db, newTurn),
            longHorizonCtx ? appendMacroTelemetry(db, longHorizonCtx, newTurn) : Promise.resolve(),
          ]);
          phaseResults.metricHistory = { snapshotsTaken };
        }),
        runtime.runPhase("partyMemberCountReconcile", async () => {
          const result = await reconcilePartyMemberCounts(db);
          if (result?.partiesUpdated) phaseResults.partyMemberCountReconcile = result;
          return result;
        }),
        runtime.runPhase("topSectorsRecompute", async () => {
          const result = await processTopSectorsRecompute(db, newTurn, gameNow);
          phaseResults.topSectorsRecompute = result ?? null;
          return result;
        }),
      ]);
    },
  },
  {
    key: "ledgerReconcile",
    phases: ["ledgerReconcile"],
    async execute(context, runtime) {
      const { db, newTurn, config, phaseResults, reportingWarnings } = context;
      if (!isLedgerShadowEnabledFromConfig(config)) {
        await runtime.markPhaseSkipped(
          "ledgerReconcile",
          "featureDisabled",
          "Skipped because the shadow ledger flag is off."
        );
        return;
      }
      await runtime.runPhase("ledgerReconcile", async () => {
        const prefetched = prefetchedLedgerReconcileByContext.get(context);
        prefetchedLedgerReconcileByContext.delete(context);
        let report: ReconcileReport | null = null;
        if (prefetched) {
          const outcome = await prefetched;
          if (outcome.ran) {
            report = outcome.report;
          } else {
            await flushTurnFinancialLog(db, "bond", newTurn);
            await flushTurnFinancialLog(db, "fund", newTurn);
            report = await reconcileTurn(db, newTurn, {
              savingsAccountsMode: config?.savingsAccountsMode ?? null,
            });
          }
        } else {
          // Drain deferred bond/fund financial logs before reconciling so
          // stockVsFlow compares against the complete ledger for newTurn.
          // flushTurnFinancialLog is idempotent, so deferAfterTurn becomes a no-op.
          await flushTurnFinancialLog(db, "bond", newTurn);
          await flushTurnFinancialLog(db, "fund", newTurn);
          report = await reconcileTurn(db, newTurn, {
            savingsAccountsMode: config?.savingsAccountsMode ?? null,
          });
        }
        if (!report) return null;
        const { unbalancedCount } = report.trialBalance;
        phaseResults.ledgerReconcile = {
          status: report.status,
          entriesChecked: report.entriesChecked,
          unbalancedCount,
          stockVsFlowDivergences: report.stockVsFlow.divergentCount,
        };
        if (report.trialBalance.status === "red") {
          const entries = unbalancedCount === 1 ? "entry" : "entries";
          reportingWarnings.push(
            `[ledger] ${unbalancedCount} unbalanced ledger ${entries} at turn ${newTurn}`
          );
        }
        await attachVitalSignsReconciliation(db, report);
        return report;
      });
    },
  },
  {
    key: "historySnapshots",
    phases: [
      "partyHistorySnapshot",
      "careerPostSync",
      "researchTelemetry",
      "portfolioSnapshot",
      "corpPortfolioSnapshot",
      "investorRankingSnapshot",
    ],
    async execute(context, runtime) {
      const { db, newTurn } = context;
      const isDue = getSnapshotCadencePredicate(newTurn);
      async function runSnapshot<T>(phase: string, snapshot: () => Promise<T>) {
        if (isDue(phase)) return runtime.runPhase(phase, snapshot);
        await runtime.markPhaseSkipped(phase, "conditional", "Skipped by snapshot cadence.");
        return null;
      }
      const portfolioReads: PortfolioSnapshotReads = { db };
      const [, , , portfolioSnapshotResult] = await Promise.all([
        runSnapshot("partyHistorySnapshot", () => snapshotPartyHistory(db, newTurn)),
        runSnapshot("careerPostSync", () => syncCareerPosts(db, newTurn)),
        runSnapshot("researchTelemetry", async () => {
          const longHorizonCtx = await resolveLongHorizonWorld(db, newTurn);
          if (!longHorizonCtx) return;
          const observedAt = new Date();
          await Promise.all([
            appendCountryTurnTelemetry(db, longHorizonCtx, newTurn, observedAt),
            appendSecurityTelemetry(db, longHorizonCtx, newTurn, observedAt),
          ]).catch((error) => {
            logger.warn("researchTelemetry", "write failed", { error: error });
          });
        }),
        runSnapshot("portfolioSnapshot", () =>
          snapshotPortfolioValues(
            newTurn,
            context.gameState.stockHoldingTaxStartTurn,
            portfolioReads
          )
        ),
        runSnapshot("corpPortfolioSnapshot", () =>
          snapshotCorporationPortfolioValues(newTurn, portfolioReads)
        ),
        runSnapshot("investorRankingSnapshot", () => generateInvestorRankingSnapshot(newTurn, db)),
      ]);
      if (portfolioSnapshotResult !== null) {
        context.phaseResults.portfolioSnapshot = { charactersSnapshotted: portfolioSnapshotResult };
      }
    },
  },
  {
    key: "countryBriefs",
    phases: ["countryBriefs"],
    async execute(context, runtime) {
      const result = await runtime.runPhase("countryBriefs", () =>
        processCountryBriefs(context.db, context.newTurn)
      );
      if (result) context.phaseResults.countryBriefs = result;
    },
  },
];

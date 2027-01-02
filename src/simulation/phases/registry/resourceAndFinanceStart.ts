import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { renewUnopposedSupply } from "@/lib/appropriations/automatic";
import {
  cycleAnchorContextFromGameState,
  getCycleAnchors,
} from "@/lib/elections/cycleAnchorContext";
import { TurnMustStopError } from "@/lib/turn/turnMustStop";
import { isFiscalYearEnd } from "@/lib/budget/fiscalYear";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { TurnLockLostError } from "@/lib/turn/turnLockHolder";
import { refreshIncomeTaxShares } from "@/lib/budget/incomeTaxShares";
import { expireGovernmentTenders } from "@/lib/governmentContracts/reservations";
import { refreshOpenDefenceTenderMaxima } from "@/lib/governmentContracts/commands";
import { getEraContext } from "@/lib/era/context";

import { preloadActionRefresh, processActionRefresh } from "@/lib/turn/actionRefresh";
import { processCaucusTax } from "@/lib/turn/caucusTax";
import { preloadFundGenerationInputs, processFundGeneration } from "@/lib/turn/fundGeneration";

import { shouldPauseFoundingCrisisOpenings } from "@/lib/crises/rules/foundingCrisisPause";
import { processAutoDisasterTurn } from "@/lib/turn/autoDisasterTurn";
import { processAutoCrisisTurn } from "@/lib/turn/autoCrisisTurn";
import { processColdWarTensionTurn } from "@/lib/turn/coldWarTensionTurn";
import { processExtractionAutoStrategy } from "@/lib/turn/extractionAutoStrategy";
import { processCorporationTurn } from "@/lib/turn/corporationTurn";
import { processUnionsTurn } from "@/lib/turn/unions";
import { processNppUnionBehavior } from "@/lib/turn/unions/nppUnionBehavior";
import { processDecolonizationTurn } from "@/lib/turn/decolonizationTurn";
import { runNppCorporateAttacksPhase } from "@/lib/turn/nppCorporateAttacks";
import {
  nppPhaseCompletedSubhour,
  runNppPhaseWithHourlyFallback,
} from "@/lib/turn/subhour/nppSubhourTick";
import { processTreasuryTurn } from "@/lib/turn/treasuryTurn";
import { processDepartmentProgramSettlement } from "@/lib/turn/departmentProgramSettlement";
import { processCommodityPriceTurn } from "@/lib/turn/commodityPriceTurn";
import { processMacroCountryTurn } from "@/lib/world/macro";
import { processSphereSponsorTurn } from "@/lib/world/spheres/process";
import { getAllCountryAccess } from "@/lib/countryAccess";
import type { SphereSponsorController } from "@/lib/world/spheres/types";
import { resolveProspects } from "@/lib/turn/prospecting/resolveProspects";
import { resolveLiveExtractionRebalanceShare } from "@/lib/extraction/rules/extractionRebalance";
import { settleExtractionContracts } from "@/lib/turn/extraction/contractSettlement";
import { isProspectingEnabled, isContractIssuanceEnabled } from "@/lib/extraction/featureFlag";
import { processBondTurn } from "@/lib/turn/bondTurn";
import {
  hasCompleteSovereignFlows,
  TurnPhaseResultIncompleteError,
} from "@/simulation/engine/turnPhaseResumeResults";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { advanceLawLevers } from "@/lib/resetLegislation/advanceLawLevers";
import { settleResetTreasuryCashTurn } from "@/lib/resetFinance/settleCashTurn";
import { resetSystemVersionsFrom } from "@/lib/resetVersions/rules";

import { processFederationFacilityPaymentTurn } from "@/lib/world/succession/facilityPaymentTurn";
import { processDefenceWindfallRecoveryTurn } from "@/lib/turn/defenceWindfallRecoveryTurn";
import { recomputeTurnSharePrices } from "@/lib/turn/corporation/recomputeSharePrices";
import { processSavingsInterestTurn } from "@/lib/turn/savingsInterestTurn";
import { processNpcBankPolicyTurn } from "@/lib/banking/npcBanks";
import { processBankingTurn } from "@/lib/turn/bankingTurn";
import { processSavingsShadowTurn } from "@/lib/savings/shadow";
import { runPensionTurn } from "@/lib/pensions/pensionTurn";
import { processBankSolvencyTurn } from "@/lib/turn/bankSolvencyTurn";
import { processBoardTurn } from "@/lib/turn/boardTurn";

import { processBankSupervision } from "@/lib/banking/supervision";
import { processLineOfCreditTurn } from "@/lib/turn/lineOfCreditTurn";
import { processNppFundGeneration } from "@/lib/turn/nppFundGeneration";

import { processPartyInfluenceTurn } from "@/lib/turn/partyInfluenceTurn";

import { selectPhaseImplementation } from "@/simulation/engine/turnEngine";
import { processCorporationTurnV2 } from "@/simulation/engine/v2/corporationTurn";
import { processBankingTurnV2 } from "@/simulation/engine/v2/bankingTurn";

import type {
  TurnExecutionContext,
  TurnPhaseAdapter,
  TurnPhaseRuntime,
} from "@/simulation/engine/types";
async function waitForResourceWork<const T extends readonly unknown[]>(work: T) {
  try {
    return await Promise.all(work);
  } catch (error) {
    const results = await Promise.allSettled(work);
    const lockLoss = results.find(
      (result) => result.status === "rejected" && result.reason instanceof TurnLockLostError
    );
    throw lockLoss?.status === "rejected" ? lockLoss.reason : error;
  }
}

export interface ResourceAndFinanceHooks {
  onCorporationTurnDone?: (
    context: TurnExecutionContext,
    runtime: TurnPhaseRuntime,
    departmentReady: Promise<void>
  ) => void;
  onBondReady?: (
    context: TurnExecutionContext,
    runtime: TurnPhaseRuntime,
    contractReady: Promise<void>
  ) => void;
  onValuationReady?: (
    context: TurnExecutionContext,
    runtime: TurnPhaseRuntime,
    lineOfCreditTask: Promise<unknown>
  ) => Promise<void>;
}

export function getResourceAndFinanceStartPhases(
  startPartySetup?: TurnPhaseAdapter["execute"],
  startPoliticalChain?: (
    context: TurnExecutionContext,
    runtime: TurnPhaseRuntime,
    budgetSettled: boolean
  ) => Promise<void>,
  hooks?: ResourceAndFinanceHooks
): TurnPhaseAdapter[] {
  return [
    {
      key: "resourceAndFinanceStart",
      async execute(context, runtime) {
        const activation = appropriationsStartTurn();
        if (activation !== null && context.newTurn >= activation) {
          await runtime.runPhase("legislativeSupply", async () => {
            try {
              return await renewUnopposedSupply(
                context.db,
                context.newTurn,
                context.gameState.preset,
                getCycleAnchors(cycleAnchorContextFromGameState(context.gameState))
              );
            } catch (error) {
              throw new TurnMustStopError("legislativeSupply", error);
            }
          });
        }
        const {
          characters,
          config,
          gameNow,
          stateMap,
          gameState,
          newTurn,
          currentYear,
          phaseResults,
          warnings,
        } = context;
        const refreshInputs =
          typeof context.db?.collection === "function"
            ? Promise.resolve().then(() => preloadActionRefresh(context.db, characters, newTurn))
            : undefined;
        void refreshInputs?.catch(() => undefined);
        const refreshReadOutcome = refreshInputs?.then((preloaded) => preloaded.reads);
        void refreshReadOutcome?.catch(() => undefined);
        try {
          await runtime.runPhase("incomeTaxBases", () => refreshIncomeTaxShares(context.db));
        } catch (error) {
          await Promise.allSettled([refreshReadOutcome]);
          throw error;
        }
        // Skipping the corporate turn phase is what makes the admin pause
        // toggle's "corporate phases will be skipped" promise true. Bond
        // servicing (processBondTurn) is NOT skipped: it settles contractual coupons/maturities,
        // which are not corporation actions. processBondTurn still gates its own
        // default detection on this same flag: liquidating a corp for a cash hole the
        // pause itself created is not contractual. See `bondTurn.ts` for the full
        // argument.
        const corpActionsPaused = gameState.corporationActionsPaused === true;
        // Skip the disaster spawner while corporate actions are paused: the
        // corporation turn (which applies the onset margin penalty) is skipped
        // below, so spawning now would stamp lastDisasterTurn and waste the
        // full-strength onset turn on an inert economy. Deferring keeps the
        // cadence honest, it fires on the next unpaused turn instead.
        const fundInputs =
          typeof context.db?.collection === "function"
            ? Promise.resolve().then(() => preloadFundGenerationInputs(context.db, stateMap))
            : undefined;
        void fundInputs?.catch(() => undefined);
        const actionRefresh = runtime.runPhase("actionRefresh", () =>
          processActionRefresh(characters, config, gameNow, newTurn, refreshInputs)
        );
        const funds = actionRefresh.then(() =>
          runtime.runPhase("fundGeneration", () =>
            processFundGeneration(
              characters,
              gameNow,
              stateMap,
              gameState.forexEnabled,
              newTurn,
              fundInputs
            )
          )
        );
        const prerequisites = [
          corpActionsPaused
            ? Promise.resolve()
            : (async () => {
                const pauseOpenings = shouldPauseFoundingCrisisOpenings(
                  gameState.preIteration,
                  newTurn
                );
                const disasterConfig = {
                  autoCrisisPaused: pauseOpenings || gameState.autoCrisisPaused === true,
                  autoDisastersEnabled: gameState.autoDisastersEnabled,
                  startingYear: gameState.startingYear,
                };
                await runNppPhaseWithHourlyFallback(context, runtime, "autoDisasterTurn", () =>
                  processAutoDisasterTurn(context.db, newTurn, disasterConfig)
                );
                if (!pauseOpenings) {
                  await runNppPhaseWithHourlyFallback(context, runtime, "autoCrisisTurn", () =>
                    processAutoCrisisTurn(context.db, newTurn, gameState)
                  );
                }
              })(),
          runtime.runPhase("extractionAutoStrategy", () =>
            processExtractionAutoStrategy(context.db, newTurn, gameState)
          ),
          actionRefresh,
        ] as const;
        const coldWarTension = runtime.runPhase("coldWarTension", () =>
          processColdWarTensionTurn(context.db, newTurn, gameState)
        );
        const market = Promise.all(prerequisites)
          .catch(async (error: unknown) => {
            await Promise.allSettled(prerequisites);
            throw error;
          })
          .then(([, extractionAutoStrategyResult]) => {
            (phaseResults as Record<string, unknown>).extractionAutoStrategy =
              extractionAutoStrategyResult;
            return corpActionsPaused
              ? null
              : runtime.runPhase(
                  "corporationTurn",
                  selectPhaseImplementation(context.engine, "corporationTurn", {
                    v1: () => processCorporationTurn(newTurn),
                    v2: () => processCorporationTurnV2(newTurn),
                  })
                );
          });
        const [marketOutcome, fundsOutcome, coldWarTensionOutcome] = await Promise.allSettled([
          market,
          funds,
          coldWarTension,
          refreshReadOutcome,
        ]);
        for (const outcome of [marketOutcome, fundsOutcome, coldWarTensionOutcome]) {
          if (outcome.status === "rejected" && outcome.reason instanceof TurnLockLostError)
            throw outcome.reason;
        }
        if (fundsOutcome.status === "rejected") throw fundsOutcome.reason;
        if (marketOutcome.status === "rejected") throw marketOutcome.reason;
        if (coldWarTensionOutcome.status === "rejected") throw coldWarTensionOutcome.reason;
        const corpTurnResults = marketOutcome.value;
        const fundGenResults = fundsOutcome.value;

        if (corpActionsPaused) {
          await runtime.markPhaseSkipped(
            "corporationTurn",
            "manualPause",
            "Skipped because an admin paused corporation actions."
          );
        } else {
          await runNppPhaseWithHourlyFallback(context, runtime, "nppCorporateAttacks", () =>
            runNppCorporateAttacksPhase(gameNow, newTurn)
          );
        }
        const departmentSettled = Promise.withResolvers<void>();
        void departmentSettled.promise.catch(() => undefined);
        if (!corpActionsPaused) {
          hooks?.onCorporationTurnDone?.(context, runtime, departmentSettled.promise);
        }

        // Union dues v1: union treasury accrual (dues income minus service
        // cost, services lapsing rather than overdrawing) + approval trend
        // toward its target. Runs right after corporationTurn since
        // sectorCalculations.ts reads each represented union's approval THIS
        // same turn (via unionizationDriftTarget), sequencing after keeps the
        // read using last turn's persisted value, consistent with the rest of
        // the labour system's one-turn lag.
        const unionWork = runtime.runPhase("unionsTurn", () =>
          processUnionsTurn(context.db, newTurn)
        );
        const influenceWork = runtime.runPhase(
          "partyInfluenceTurn",
          () => processPartyInfluenceTurn(characters, config, gameNow, newTurn),
          { checkpoint: true }
        );
        const unionAndNpp = unionWork.then(async () => {
          if (nppPhaseCompletedSubhour(context, "nppUnionBehavior")) {
            await runtime.markPhaseSkipped(
              "nppUnionBehavior",
              "conditional",
              "handled in sub-hour tick"
            );
          } else {
            await runtime.runPhase(
              "nppUnionBehavior",
              () => processNppUnionBehavior(context.db, newTurn),
              { checkpoint: true }
            );
          }
        });
        const yearBoundary =
          isFiscalYearEnd(context.calendarTurn) || newTurn % TURNS_PER_YEAR === 0;
        const decolonization = () =>
          runtime.runPhase("decolonization", () =>
            processDecolonizationTurn(context.db, newTurn, currentYear)
          );
        const unionAndInfluence = waitForResourceWork([unionWork, influenceWork]);
        const unionAndDecolonization = waitForResourceWork([unionAndNpp, influenceWork]).then(
          decolonization
        );
        void unionAndDecolonization.catch(() => undefined);
        const startFinance = () => {
          const departmentDone = runtime.runPhase("departmentProgramSettlement", () =>
            processDepartmentProgramSettlement(context.db, newTurn, context.gameState)
          );
          void departmentDone.then(
            () => departmentSettled.resolve(),
            (err) => departmentSettled.reject(err)
          );
          return waitForResourceWork([
            runtime.runPhase("treasuryTurn", () => processTreasuryTurn(newTurn)),
            departmentDone,
            runtime.runPhase("savingsInterestTurn", () =>
              processSavingsInterestTurn(context.db, newTurn, context.rerunSafe)
            ),
            runtime.runPhase("npcBankPolicyTurn", () =>
              processNpcBankPolicyTurn(context.db, newTurn)
            ),
          ] as const);
        };

        // Caucus tax shares NPP funds with the funding pass. Treasury cash can
        // settle alongside both once corporation remittances have landed.
        const caucusTaxPromise = (yearBoundary ? unionAndDecolonization : unionAndInfluence).then(
          () =>
            runtime.runPhase("caucusTax", () =>
              processCaucusTax(gameState.forexEnabled === true, newTurn)
            )
        );
        void caucusTaxPromise.catch(() => undefined);
        const finance = yearBoundary ? unionAndDecolonization.then(startFinance) : startFinance();
        const nppFundPromise = caucusTaxPromise.then(() =>
          runtime.runPhase("nppFundGeneration", () =>
            processNppFundGeneration(context.db, newTurn, stateMap)
          )
        );
        // Caucus tax and NPP funding finish before party work can spend those funds.
        const partySetupStart = nppFundPromise.then((result) => {
          void startPartySetup?.(context, runtime);
          if (!yearBoundary) void startPoliticalChain?.(context, runtime, false);
          return result;
        });
        void partySetupStart.catch(() => undefined);
        const prospectingTask = (async () => {
          if (await isProspectingEnabled(config)) {
            const prospectEraYear = (await getEraContext(context.db)).year;
            return runtime.runPhase("prospectingResolution", () =>
              resolveProspects(context.db, newTurn, context.realNow, undefined, prospectEraYear, {
                extractionRebalanceShare: resolveLiveExtractionRebalanceShare(config, newTurn),
              })
            );
          }
          await runtime.markPhaseSkipped(
            "prospectingResolution",
            "featureDisabled",
            "Skipped because resource prospecting is disabled."
          );
          return null;
        })();
        void prospectingTask.catch(() => undefined);
        const [
          treasuryResult,
          departmentProgramResult,
          savingsInterestResult,
          npcBankPolicyResult,
        ] = await finance.catch(async (error: unknown) => {
          departmentSettled.reject(error);
          const settled = await Promise.allSettled([
            caucusTaxPromise,
            unionAndDecolonization,
            prospectingTask,
            partySetupStart,
          ]);
          const lockLoss = settled.find(
            (result) => result.status === "rejected" && result.reason instanceof TurnLockLostError
          );
          throw lockLoss?.status === "rejected" ? lockLoss.reason : error;
        });

        phaseResults.actionRefresh = {
          charactersProcessed: characters.length,
          totalActionsGranted: characters.length * Math.max(config?.baseActionsPerTurn ?? 0, 4),
        };

        if (fundGenResults) {
          phaseResults.fundGeneration = {
            charactersProcessed: characters.length,
            totalGenerated: fundGenResults.totalGenerated,
            bySource: {
              stateTaxes: fundGenResults.totalStateTaxes,
              nationalTaxes: fundGenResults.totalNationalTaxes,
            },
          };
        }

        if (corpTurnResults) {
          phaseResults.corporationTurn = {
            corporationsProcessed: corpTurnResults.corporationsProcessed,
            sectorsProcessed: corpTurnResults.sectorsProcessed,
            totalRevenueGenerated: corpTurnResults.totalRevenueGenerated,
            totalIncomeGenerated: corpTurnResults.totalIncomeGenerated,
          };
          // Clearing book invariant breaches join the turn warning channel
          // here, so the completed-turn health snapshot counts them. The
          // includes-guard keeps a retried or replayed corporation phase from
          // recording the same breach twice.
          for (const warning of corpTurnResults.turnWarnings ?? []) {
            if (!warnings.includes(warning)) warnings.push(warning);
          }
          if (corpTurnResults.lawLeversByCountry) {
            context.lawLeversByCountry = corpTurnResults.lawLeversByCountry;
          }
          if (corpTurnResults.lawLeversByState) {
            context.lawLeversByState = corpTurnResults.lawLeversByState;
          }
        }

        if (treasuryResult) {
          phaseResults.treasuryTurn = {
            countriesProcessed: treasuryResult.countriesProcessed,
          };
        }

        // Banking waits for the savings and policy siblings above. NPP funding
        // follows caucusTax and can run alongside banking.
        if (departmentProgramResult) {
          phaseResults.departmentProgramSettlement = departmentProgramResult;
        }
        if (savingsInterestResult) {
          phaseResults.savingsInterestTurn = {
            charactersProcessed: savingsInterestResult.charactersProcessed,
            totalInterest: Math.round(savingsInterestResult.totalInterest * 100) / 100,
          };
        }
        if (npcBankPolicyResult) {
          phaseResults.npcBankPolicyTurn = {
            banksChecked: npcBankPolicyResult.banksChecked,
            banksUpdated: npcBankPolicyResult.banksUpdated,
          };
        }

        // Private-bank deposits/loans - AFTER savingsInterestTurn, npcBankPolicyTurn,
        // and treasuryTurn (bank claims and Treasury cash).
        const bankingTask = runtime.runPhase(
          "bankingTurn",
          selectPhaseImplementation(context.engine, "bankingTurn", {
            v1: () => processBankingTurn(context.db, newTurn, context.lawLeversByCountry),
            v2: () => processBankingTurnV2(context.db, newTurn, context.lawLeversByCountry),
          })
        );
        const macroSphereTask = (async () => {
          const macroCountryResult = await runtime.runPhase("macroCountryTurn", () =>
            processMacroCountryTurn(context.db, newTurn)
          );
          const sphereSponsorResult = await runtime.runPhase("sphereSponsorTurn", async () => {
            const access = await getAllCountryAccess(context.db);
            const controllerBySponsor = new Map<string, SphereSponsorController>();
            for (const [countryId, row] of Object.entries(access)) {
              controllerBySponsor.set(countryId, row.enabledForPlayers ? "player" : "npp");
            }
            return processSphereSponsorTurn(context.db, newTurn, controllerBySponsor);
          });
          return { macroCountryResult, sphereSponsorResult };
        })();
        void macroSphereTask.catch(() => undefined);
        const bankingResult = await bankingTask.catch(async (error: unknown) => {
          const settled = await Promise.allSettled([
            macroSphereTask,
            prospectingTask,
            partySetupStart,
            caucusTaxPromise,
            unionAndDecolonization,
          ]);
          const lockLoss = settled.find(
            (result) => result.status === "rejected" && result.reason instanceof TurnLockLostError
          );
          throw lockLoss?.status === "rejected" ? lockLoss.reason : error;
        });
        if (bankingResult) {
          phaseResults.bankingTurn = {
            banksProcessed: bankingResult.banksProcessed,
            depositInterestPaid: Math.round(bankingResult.depositInterestPaid * 100) / 100,
            loanInterestCollected: Math.round(bankingResult.loanInterestCollected * 100) / 100,
            loanPrincipalRepaid: Math.round(bankingResult.loanPrincipalRepaid * 100) / 100,
            defaultsWrittenOff: Math.round(bankingResult.defaultsWrittenOff * 100) / 100,
            npcDepositDelta: Math.round(bankingResult.npcDepositDelta * 100) / 100,
            unfinishedSettlements: bankingResult.unfinishedSettlements,
          };
        }

        const scheduled: Promise<unknown>[] = [];
        const track = <T>(task: Promise<T>): Promise<T> => {
          scheduled.push(task);
          void task.catch(() => undefined);
          return task;
        };
        const contractSettled = Promise.withResolvers<void>();
        void contractSettled.promise.catch(() => undefined);
        try {
          track(macroSphereTask);
          track(prospectingTask);
          track(partySetupStart);
          track(caucusTaxPromise);
          track(unionAndDecolonization);
          const savingsTask = track(
            runtime.runPhase("savingsShadowTurn", () =>
              processSavingsShadowTurn(context.db, newTurn)
            )
          );
          const pensionResult = await runtime.runPhase("pensionTurn", () =>
            runPensionTurn(context.db, newTurn, context.rerunSafe)
          );
          if (pensionResult) {
            phaseResults.pensionTurn = {
              schemesCharged: pensionResult.schemesCharged,
              contributionsAnchor: Math.round(pensionResult.contributionsAnchor * 100) / 100,
              topUpsAnchor: Math.round(pensionResult.topUpsAnchor * 100) / 100,
              accrualsAnchor: Math.round(pensionResult.accrualsAnchor * 100) / 100,
              shortfalls: pensionResult.shortfalls,
              benefitsPaidAnchor: Math.round(pensionResult.benefits.benefitsPaidAnchor * 100) / 100,
              benefitsUnpaidAnchor:
                Math.round(pensionResult.benefits.benefitsUnpaidAnchor * 100) / 100,
              schemesCutting: pensionResult.benefits.schemesCutting,
              investedAnchor: Math.round(pensionResult.investing.investedAnchor * 100) / 100,
              schemesInvesting: pensionResult.investing.schemesInvesting,
            };
          }

          const captureV2SovereignCash =
            resetSystemVersionsFrom(context.gameState, RESET_V2_READY).cabinet === "v2";
          const bondTask = track(
            runtime.runPhase(
              "bondTurn",
              () =>
                processBondTurn(newTurn, {
                  treasuryCashLedgerEnabled: context.config?.treasuryCashLedgerEnabled,
                  captureSovereignCashProceeds: captureV2SovereignCash,
                  sovereignRolloverConsolidationEnabled:
                    context.config?.sovereignRolloverConsolidationEnabled,
                  sovereignEarlyCallEnabled: context.config?.sovereignEarlyCallEnabled,
                  consumerInflationExpectationsEnabled:
                    context.config?.consumerInflationExpectationsEnabled,
                  bondPoolDepositAllocationEnabled:
                    context.config?.bondPoolDepositAllocationEnabled,
                }),
              { checkpoint: true }
            )
          );
          // Skip commodity repricing while corporation actions are paused so a funded
          // world never reprices without a settled corporate turn or advances past it.
          const commodityTask = track(
            Promise.all([prospectingTask, macroSphereTask]).then(() =>
              corpActionsPaused
                ? runtime
                    .markPhaseSkipped(
                      "commodityPrices",
                      "manualPause",
                      "Skipped because an admin paused corporation actions."
                    )
                    .then(() => null)
                : runtime.runPhase("commodityPrices", () => processCommodityPriceTurn(newTurn), {
                    checkpoint: true,
                  })
            )
          );
          // LOC can withdraw savings, so the savings comparison must finish first.
          const lineOfCreditTask = track(
            Promise.all([bondTask, savingsTask]).then(() =>
              runtime.runPhase(
                "lineOfCreditTurn",
                async () => {
                  // Currency income comes only from this turn's corporationTurn result.
                  // When that phase ran but left no result (it failed, or a crash resume
                  // skipped it), the income is unknown, not zero: stop before auto-pay
                  // can size anything from an empty map. A paused corporation turn truly
                  // earned nothing.
                  if (gameState.forexEnabled === true && !corpActionsPaused && !corpTurnResults) {
                    throw new Error(
                      "lineOfCreditTurn needs this turn's corporationTurn currency income, which is unavailable"
                    );
                  }
                  return processLineOfCreditTurn(
                    context.db,
                    newTurn,
                    corpTurnResults?.currencyIncomeInternalByCharacterId ?? new Map(),
                    corpTurnResults?.currencyIncomeFaceByCharacterId ?? new Map(),
                    gameState.forexEnabled === true
                  );
                },
                { checkpoint: true }
              )
            )
          );
          const bondTurnResult = await bondTask;
          if (captureV2SovereignCash && runtime.isPhaseEligible?.("bondTurn") === false) {
            // A phase predicate (sim profile, timed economy pause) kept bondTurn
            // from running, so there are no sovereign flows to settle this turn.
            await runtime.markPhaseSkipped(
              "resetTreasuryCash",
              "conditional",
              "skipped: bondTurn is outside the phase eligibility predicate"
            );
          } else if (captureV2SovereignCash) {
            // On a crash resume this is the result bondTurn stored with its
            // completed status, never a rerun and never an assumed zero (#3429).
            const bondFlows = runtime.requirePhaseResult(
              "bondTurn",
              bondTurnResult,
              "resetTreasuryCash"
            );
            if (!hasCompleteSovereignFlows(bondFlows)) {
              throw new TurnPhaseResultIncompleteError(
                "bondTurn",
                "resetTreasuryCash",
                "sovereign flow maps missing"
              );
            }
            (phaseResults as Record<string, unknown>).resetTreasuryCash = await runtime.runPhase(
              "resetTreasuryCash",
              () =>
                settleResetTreasuryCashTurn({
                  db: context.db,
                  gameState: context.gameState,
                  turn: newTurn,
                  bondFlows,
                  treasuryCashLedgerEnabled: context.config?.treasuryCashLedgerEnabled,
                })
            );
          }

          await runtime.runPhase("lawLevers", () =>
            advanceLawLevers(context.db, context.gameState.resetWorldId, newTurn, {
              onLeversResolved: ({ byCountry, byState }) => {
                context.lawLeversByCountry = byCountry;
                context.lawLeversByState = byState;
              },
            })
          );

          const nppFundResult = await partySetupStart;
          if (nppFundResult) phaseResults.nppFundGeneration = nppFundResult;
          void startPoliticalChain?.(context, runtime, true);
          hooks?.onBondReady?.(context, runtime, contractSettled.promise);

          // Creditor servicing takes priority over private facility compensation.
          if (bondTurnResult !== null) {
            const compensated = await runtime.runPhase("federationFacilityCompensation", () =>
              processFederationFacilityPaymentTurn(context.db, newTurn, context.realNow)
            );
            if (compensated !== null)
              (phaseResults as Record<string, unknown>).federationFacilityCompensation = {
                applicationsServiced: compensated,
              };
          } else {
            await runtime.markPhaseSkipped(
              "federationFacilityCompensation",
              "upstreamAbort",
              "Skipped because bondTurn did not produce a result."
            );
          }

          // Collect the staged procurement windfall after bond coupons land, before
          // share-price recomputation so balance sheet and price snapshot agree.
          const windfallRecovery = await runtime.runPhase("defenceWindfallRecovery", () =>
            processDefenceWindfallRecoveryTurn(context.db, newTurn, context.realNow)
          );
          if (windfallRecovery)
            (phaseResults as Record<string, unknown>).defenceWindfallRecovery = windfallRecovery;

          const commodityResult = await commodityTask;

          // Extraction-contract settlement, runs AFTER commodityPrices because
          // the per-turn royalty is priced off this turn's market. No-op unless
          // contractIssuanceEnabled. Charges corps, credits issuers, lapses expired
          // offers/terms, and defaults on repeated non-payment.
          if (await isContractIssuanceEnabled(config)) {
            if (corpActionsPaused) {
              await runtime.markPhaseSkipped(
                "contractSettlement",
                "manualPause",
                "Skipped because an admin paused corporation actions."
              );
            } else {
              const settlementResult = await runtime.runPhase("contractSettlement", () =>
                settleExtractionContracts(
                  context.db,
                  newTurn,
                  context.realNow,
                  context.config?.treasuryCashLedgerEnabled === true,
                  {
                    lawLeversByCountry: context.lawLeversByCountry,
                    lawLeversByState: context.lawLeversByState,
                  }
                )
              );
              if (settlementResult) {
                (phaseResults as Record<string, unknown>).contractSettlement = settlementResult;
              }
            }
          } else {
            await runtime.markPhaseSkipped(
              "contractSettlement",
              "featureDisabled",
              "Skipped because extraction-contract issuance is disabled."
            );
          }
          contractSettled.resolve();
          if (hooks?.onValuationReady) {
            track(hooks.onValuationReady(context, runtime, lineOfCreditTask));
          }

          await runtime.runPhase("governmentContractExpiry", () =>
            expireGovernmentTenders(context.db, newTurn)
          );

          await runtime.runPhase("governmentContractMaximaRefresh", () =>
            refreshOpenDefenceTenderMaxima(context.db, context.realNow)
          );
          const lineOfCreditResult = await lineOfCreditTask;
          if (lineOfCreditResult) {
            phaseResults.lineOfCreditTurn = {
              charactersProcessed: lineOfCreditResult.charactersProcessed,
              paymentsInternal: Math.round(lineOfCreditResult.paymentsInternal * 1e6) / 1e6,
            };
          }

          // financialSuspectScan runs after the turn commits (#2694, postTurnScans.ts).

          if (bondTurnResult) {
            phaseResults.bondTurn = {
              bondsProcessed: bondTurnResult.bondsProcessed,
              couponsPaid: bondTurnResult.couponsPaid,
              bondsMatured: bondTurnResult.bondsMatured,
              bondsDefaulted: bondTurnResult.bondsDefaulted,
              totalCouponsPaid: bondTurnResult.totalCouponsPaid,
              bondHistorySnapshots: bondTurnResult.bondHistorySnapshots,
            };
          }

          if (commodityResult) {
            phaseResults.commodityPrices = {
              commoditiesUpdated: commodityResult.commoditiesUpdated,
              statesWithActivity: commodityResult.statesWithActivity,
            };
          }
          const savingsShadowResult = await savingsTask;
          if (savingsShadowResult) {
            phaseResults.savingsShadowTurn = {
              mode: savingsShadowResult.mode,
              accountsRefreshed: savingsShadowResult.accountsRefreshed,
              currenciesCompared: savingsShadowResult.comparison.currencies.length,
              discrepancies: savingsShadowResult.comparison.totalDiscrepancies,
            };
          }
          const [caucusTaxResult, prospectResult, macroSphereResult] = await waitForResourceWork([
            caucusTaxPromise,
            prospectingTask,
            macroSphereTask,
            unionAndDecolonization,
          ] as const);
          if (caucusTaxResult) {
            phaseResults.caucusTax = {
              caucusesProcessed: caucusTaxResult.caucusesProcessed,
              membersTaxed: caucusTaxResult.membersTaxed,
              totalTaxed: caucusTaxResult.totalTaxed,
            };
          }
          if (prospectResult) {
            (phaseResults as Record<string, unknown>).prospectingResolution = prospectResult;
          }
          if (macroSphereResult.macroCountryResult) {
            (phaseResults as Record<string, unknown>).macroCountryTurn = {
              countriesUpdated: macroSphereResult.macroCountryResult.countriesUpdated,
              updatedEntityIds: macroSphereResult.macroCountryResult.updatedEntityIds,
            };
          }
          if (macroSphereResult.sphereSponsorResult) {
            (phaseResults as Record<string, unknown>).sphereSponsorTurn = {
              entitiesConsidered: macroSphereResult.sphereSponsorResult.entitiesConsidered,
              decisions: macroSphereResult.sphereSponsorResult.decisions.length,
              skippedSponsors: macroSphereResult.sphereSponsorResult.skippedSponsors,
            };
          }
        } catch (error) {
          contractSettled.reject(error);
          throw error;
        } finally {
          contractSettled.resolve();
          await Promise.allSettled(scheduled);
        }
      },
    },
  ];
}

/** Financial tail starts after all character balance settlement in the resource adapter. */
export function getFinancialTailPhases(
  startRecompute?: (context: TurnExecutionContext, runtime: TurnPhaseRuntime) => Promise<void>,
  getLineOfCreditTask?: (context: TurnExecutionContext) => Promise<unknown> | undefined
): TurnPhaseAdapter[] {
  return [
    {
      key: "financialTail",
      async execute(context, runtime) {
        const { db, newTurn, phaseResults } = context;
        await (startRecompute
          ? startRecompute(context, runtime)
          : runtime.runPhase("recomputeSharePrices", () => recomputeTurnSharePrices(newTurn)));

        // Resolve pending board elections and agenda items at turn end.
        const boardTurnResult = await runtime.runPhase("boardTurnResolution", () =>
          processBoardTurn(context.db, newTurn)
        );
        if (boardTurnResult) {
          (phaseResults as Record<string, unknown>).boardTurnResolution = {
            electionsResolved: boardTurnResult.electionsResolved,
            agendaResolved: boardTurnResult.agendaResolved,
          };
        }

        // LOC withdrawals touch private bank deposits/reserves read by solvency and supervision.
        await getLineOfCreditTask?.(context);

        // Private-bank solvency/flight/contagion - AFTER recomputeSharePrices so
        // prop-book marking (phase 7) can land against fresh prices with this
        // phase already ordered correctly.
        const solvencyResult = await runtime.runPhase("bankSolvencyTurn", () =>
          processBankSolvencyTurn(db, newTurn, context.lawLeversByCountry)
        );
        if (solvencyResult) {
          phaseResults.bankSolvencyTurn = {
            banksEvaluated: solvencyResult.banksEvaluated,
            fled: Math.round(solvencyResult.fled * 100) / 100,
            failures: solvencyResult.failures,
            contagionTriggered: solvencyResult.contagionTriggered,
          };
        }

        // B7 supervision: capital adequacy, stress test, forced recap. Runs
        // AFTER solvency so it reads the same turn's marked prop book and
        // settled deposit aggregates. Distinct from solvency on purpose:
        // solvency asks whether the bank can meet withdrawals today,
        // supervision asks whether it holds enough capital for what it lent.
        const supervisionResult = await runtime.runPhase("bankSupervision", () =>
          processBankSupervision(db, newTurn, context.lawLeversByCountry)
        );
        if (supervisionResult) {
          phaseResults.bankSupervision = {
            banksAssessed: supervisionResult.banksAssessed,
            stressed: supervisionResult.stressed,
            undercapitalized: supervisionResult.undercapitalized,
            chartersRevoked: supervisionResult.chartersRevoked,
          };
        }
      },
    },
  ];
}

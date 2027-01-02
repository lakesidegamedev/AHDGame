import { loadCountryBillOpenings, withCountryBillOpenings } from "@/lib/turn/billLifecycle/engine";
import { processBillLifecycle } from "@/lib/billLifecycle";
import { processStateBillTimers } from "@/lib/turn/billLifecycle/regionalEngine";
import { processCabinetNominationLifecycle } from "@/lib/cabinetNominationLifecycle";
import { processFomcNominationLifecycle } from "@/lib/fomcNominationLifecycle";
import { processScotusTurn } from "@/lib/turn/scotusTurn";
import { processUkJrSurpriseTurn } from "@/lib/countries/uk/judicialReviewTurn";
import { resolveJapanCourtTurn } from "@/lib/countries/jp/supremeCourt/turn";
import { processUkLeadershipChallengeTurn } from "@/lib/countries/uk/ukLeadershipChallengeTurn";
import { processUkPartyConferenceTurn } from "@/lib/countries/uk/ukPartyConferenceTurn";
import { processSocialAxisDrift } from "@/lib/turn/socialAxisDrift";
import { processGovernorAPRegen } from "@/lib/turn/governorAPRegen";
import { seedOfficeStates } from "@/lib/governorOffice/seedOfficeStates";
import { processGovernorExecutiveOrders } from "@/lib/turn/governorOrders";
import { processGovernorAddressExpiry } from "@/lib/turn/governorAddressExpiry";
import { processGovernorEndorsements } from "@/lib/turn/governorEndorsements";
import { processExecutiveEndorsements } from "@/lib/turn/executiveEndorsements";

import { processCampaignTurn } from "@/lib/turn/campaignTurn";
import { preeConfigFlags, processPlayerRandomEventsTurn } from "@/lib/events/pree/driver";
import { sweepExpiredCountryModifiers } from "@/lib/events/substrate/countryModifiers";
import { shouldPauseFoundingCrisisOpenings } from "@/lib/crises/rules/foundingCrisisPause";
import { processWorldEventsTurn } from "@/lib/events/worldEvents/driver";

import { COUNTRY_BILL_PHASES } from "@/lib/turn/countryPhases";
import { getFullSimulationCountryIds } from "@/lib/country/countryTier";
import { runCountryBillEntries, selectCountryBillEntries } from "@/lib/turn/countryBillPhase";

import { TURNS_PER_YEAR, STARTING_YEAR } from "@/lib/constants/turnTime";

import { reconcileResetLawEnactments } from "@/lib/resetLegislation/reconcileEnactments";

import { processNppActions } from "@/lib/turn/nppActionProcessing";
import { runNppPhaseWithHourlyFallback } from "@/lib/turn/subhour/nppSubhourTick";

import { processActivityLogging } from "@/lib/turn/activityLogging";
import { processPoliticalGroupsTurn } from "@/lib/pacs/turn";

import { runParallelPhases } from "@/simulation/engine/turnPhaseRuntime";
import type { TurnExecutionContext, TurnPhaseAdapter } from "@/simulation/engine/types";
async function waitForPoliticalWork<const T extends readonly unknown[]>(work: T) {
  try {
    return await Promise.all(work);
  } catch (error) {
    await Promise.allSettled(work);
    throw error;
  }
}

export function getBillsCampaignsAndActivityPhases(
  getBudgetReady?: (context: TurnExecutionContext) => Promise<void> | undefined,
  onCampaignReady?: (context: TurnExecutionContext, error?: unknown) => void
): TurnPhaseAdapter[] {
  return [
    {
      key: "billsCampaignsAndActivity",
      async execute(context, runtime) {
        const { realNow, phaseResults, newTurn, db, config, gameState } = context;
        const budgetReady = getBudgetReady?.(context);
        let campaignReadySignaled = false;
        const signalCampaignReady = (error?: unknown) => {
          if (campaignReadySignaled) return;
          campaignReadySignaled = true;
          onCampaignReady?.(context, error);
        };
        const loadBillCountries = async () => new Set(await getFullSimulationCountryIds(db));
        const billLifecycleContext = { db, currentTurn: newTurn, preset: gameState.preset };
        const phaseResultsRecord = phaseResults as Record<string, unknown>;
        const billCountriesRead = loadBillCountries();
        const preloadedBillCountries = !budgetReady ? await billCountriesRead : undefined;
        const enactBills = async () => {
          if (budgetReady) await budgetReady;
          const billCountries = preloadedBillCountries ?? (await billCountriesRead);
          const billEntries = selectCountryBillEntries(COUNTRY_BILL_PHASES, billCountries);
          const countryBillResults = new Map<string, unknown>();
          const [billLifecycleResult] = await runParallelPhases(
            runtime,
            ["billLifecycle", () => processBillLifecycle(realNow, billLifecycleContext)],
            [
              "countryBillLifecycle",
              async () => {
                const opening = await loadCountryBillOpenings(db, billCountries, newTurn, realNow);
                return withCountryBillOpenings(opening, () =>
                  runCountryBillEntries(
                    billEntries,
                    realNow,
                    billLifecycleContext,
                    countryBillResults
                  )
                );
              },
            ]
          );
          phaseResults.billLifecycle = billLifecycleResult ?? {
            billsProcessed: 0,
            billsPassed: 0,
            billsFailed: 0,
            billsVetoed: 0,
          };
          for (const entry of billEntries)
            phaseResultsRecord[entry.phaseName] =
              countryBillResults.get(entry.phaseName) ?? entry.emptyResult;
        };
        // Observe the roster read even if the financial prerequisite fails.
        void billCountriesRead.catch(() => undefined);
        const billWork = enactBills();
        void billWork.catch(() => undefined);
        const confirmations = runParallelPhases(
          runtime,
          [
            "stateBillTimers",
            () => processStateBillTimers(realNow, undefined, billLifecycleContext),
          ],
          ["cabinetNominations", () => processCabinetNominationLifecycle(realNow)],
          [
            "scotusTurn",
            async () => {
              const [unitedStates] = await waitForPoliticalWork([
                processScotusTurn(gameState.currentTurn, realNow, db),
                resolveJapanCourtTurn(db, gameState.currentTurn, realNow),
              ] as const);
              return unitedStates;
            },
          ],
          ["ukJrSurpriseTurn", () => processUkJrSurpriseTurn(gameState.currentTurn, db)],
          ["fomcNominations", () => processFomcNominationLifecycle(realNow)],
          [
            "ukLeadershipChallenges",
            () => processUkLeadershipChallengeTurn(db, gameState.currentTurn, realNow),
          ],
          [
            "ukPartyConferences",
            () => processUkPartyConferenceTurn(db, gameState.currentTurn, realNow),
          ]
        );
        const legislation = (async () => {
          await waitForPoliticalWork([billWork, confirmations]);
          const resetLawReconciliation = await runtime.runPhase(
            "resetLawEnactmentReconciliation",
            () => reconcileResetLawEnactments(db, newTurn, gameState)
          );
          if (resetLawReconciliation)
            phaseResultsRecord.resetLawEnactmentReconciliation = resetLawReconciliation;
          const result = await runtime.runPhase("socialAxisDrift", () =>
            processSocialAxisDrift(db, gameState.currentTurn)
          );
          if (result) phaseResults.socialAxisDrift = result;
          const pacResult = await runtime.runPhase("politicalGroupsTurn", () =>
            processPoliticalGroupsTurn(db, newTurn, realNow, context.lawLeversByCountry)
          );
          if (pacResult) phaseResultsRecord.politicalGroupsTurn = pacResult;
        })();
        void legislation.catch(() => undefined);
        const pending: Promise<unknown>[] = [legislation, billCountriesRead];
        try {
          const [
            stateBillTimersResult,
            cabinetNominationResult,
            scotusTurnResult,
            ukJrSurpriseResult,
            fomcNominationResult,
            ukLeadershipResult,
            ukConferenceResult,
          ] = await confirmations;
          phaseResults.fomcNominations = fomcNominationResult ?? null;
          phaseResults.ukLeadershipChallenges = ukLeadershipResult ?? {
            expired: 0,
            resolved: 0,
            removed: 0,
          };
          phaseResults.ukPartyConferences = ukConferenceResult ?? {
            scheduled: 0,
            opened: 0,
            completed: 0,
            ratified: 0,
            expired: 0,
            payoffs: 0,
          };

          phaseResults.stateBillTimers = stateBillTimersResult ?? { billsProcessed: 0 };
          phaseResults.cabinetNominations = cabinetNominationResult ?? {
            nominationsProcessed: 0,
          };
          phaseResults.scotusTurn = scotusTurnResult ?? {
            tenure: { seatsAdvanced: 0, seatsVacatedByHistory: 0, seatsVacatedByHazard: 0 },
            docket: { casesFired: 0, casesAffirmed: 0, casesDiverged: 0 },
            surpriseCase: { spawned: false, decided: 0 },
            nominations: { nominationsProcessed: 0, confirmed: 0, rejected: 0 },
          };
          phaseResults.ukJrSurpriseTurn = ukJrSurpriseResult ?? { spawned: false };

          if (!budgetReady) await legislation;
          const officeSeed = runtime
            .runPhase("officeStateSeed", () => seedOfficeStates(db, newTurn))
            .then((result) => {
              if (result) phaseResults.officeStateSeed = result;
            });
          // Executive orders can restore fields read or enacted by the bill lane.
          const governorOrders = waitForPoliticalWork([legislation, officeSeed]).then(async () => {
            const result = await runtime.runPhase(
              "governorExecutiveOrders",
              () => processGovernorExecutiveOrders(db, newTurn),
              { checkpoint: true }
            );
            if (result) phaseResults.governorExecutiveOrders = result;
          });
          pending.push(governorOrders);
          void governorOrders.catch(() => undefined);
          const lanes = [
            (async () => {
              await officeSeed;
              const [
                governorAPRegenResult,
                governorAddressExpiryResult,
                governorEndorsementsResult,
                executiveEndorsementsResult,
                playerEndorsementSweepResult,
              ] = await runParallelPhases(
                runtime,
                ["governorAPRegen", () => processGovernorAPRegen(db, newTurn)],
                ["governorAddressExpiry", () => processGovernorAddressExpiry(db, newTurn)],
                ["governorEndorsements", () => processGovernorEndorsements(db)],
                ["executiveEndorsements", () => processExecutiveEndorsements(db)],
                [
                  "playerEndorsementPartySweep",
                  async () => {
                    const { sweepPartyMismatchedPlayerEndorsements } =
                      await import("@/lib/elections/playerEndorsements");
                    return sweepPartyMismatchedPlayerEndorsements(db, newTurn, realNow);
                  },
                ]
              );
              if (typeof governorAPRegenResult === "number") {
                phaseResults.governorAPRegen = { actionsGranted: governorAPRegenResult };
              }
              if (governorAddressExpiryResult) {
                phaseResults.governorAddressExpiry = governorAddressExpiryResult;
              }
              if (governorEndorsementsResult) {
                phaseResults.governorEndorsements = governorEndorsementsResult;
              }
              if (executiveEndorsementsResult) {
                phaseResults.executiveEndorsements = executiveEndorsementsResult;
              }
              if (playerEndorsementSweepResult) {
                phaseResults.playerEndorsementPartySweep = {
                  withdrawn: playerEndorsementSweepResult,
                };
              }
            })(),
            (async () => {
              // Media upkeep funds campaign escrow. Corporation settlement has
              // already run the clearing pass that pays suppliers.
              const campaignResults = await runtime.runPhase("campaignTurn", () =>
                processCampaignTurn(newTurn)
              );
              if (campaignResults) {
                phaseResults.campaignTurn = {
                  campaignsProcessed: campaignResults.campaignsProcessed,
                  totalFundsGenerated: campaignResults.totalFundsGenerated,
                  totalActionsGenerated: campaignResults.totalActionsGenerated,
                };
              }

              // Field-office upkeep after campaign income lands. Also sweeps offices
              // whose campaign or race has ended, whichever resolution path ended it.
              await runtime.runPhase("campaignFieldOffices", async () => {
                const { processFieldOfficeUpkeep } =
                  await import("@/lib/campaigns/fieldOffices/upkeep");
                return processFieldOfficeUpkeep(db, newTurn);
              });
            })(),
            runtime.runPhase("activityLogging", () => processActivityLogging(db, newTurn, config)),
          ] as const;
          const [, , activityLoggingResult] = await waitForPoliticalWork(lanes);
          signalCampaignReady();
          if (!budgetReady) await governorOrders;
          const sweepWorldModifiers = () =>
            runNppPhaseWithHourlyFallback(context, runtime, "worldEventsMaintenance", () =>
              sweepExpiredCountryModifiers(db, newTurn)
            );
          // Readers already filter out expired modifiers.
          const expiredModifiers = budgetReady ? sweepWorldModifiers() : undefined;
          if (expiredModifiers) {
            pending.push(expiredModifiers);
            void expiredModifiers.catch(() => undefined);
          }
          // In-game year for era-gated events (same formula as fiscalYearBoundary).
          const eventsCurrentYear =
            (gameState.startingYear ?? STARTING_YEAR) + Math.floor((newTurn - 1) / TURNS_PER_YEAR);

          const [eventsResults, nppActionResult] = await waitForPoliticalWork([
            (async () => {
              // Expired country events can settle cash from the federal budget.
              await governorOrders;
              const playerRandomEventsResult = await runtime.runPhase("playerRandomEvents", () =>
                processPlayerRandomEventsTurn(db, newTurn, {
                  playerRandomEventsEnabled: gameState.playerRandomEventsEnabled,
                  ...preeConfigFlags(context.config),
                  currentYear: eventsCurrentYear,
                })
              );
              const worldEventsMaintenanceResult = await (expiredModifiers ??
                sweepWorldModifiers());
              const worldEventsSchedulerResult = await runtime.runPhase(
                "worldEventsScheduler",
                () =>
                  processWorldEventsTurn(db, newTurn, {
                    currentYear: eventsCurrentYear,
                    pauseCrisisOpenings: shouldPauseFoundingCrisisOpenings(
                      gameState.preIteration,
                      newTurn
                    ),
                  })
              );
              return {
                playerRandomEventsResult,
                worldEventsMaintenanceResult,
                worldEventsSchedulerResult,
              };
            })(),
            (async () => {
              // NPP investors use the same securities and corporate cash as settlement.
              await governorOrders;
              return runNppPhaseWithHourlyFallback(context, runtime, "nppActionProcessing", () =>
                processNppActions(db, newTurn)
              );
            })(),
            governorOrders,
          ] as const);
          if (eventsResults.playerRandomEventsResult) {
            phaseResults.playerRandomEvents = eventsResults.playerRandomEventsResult;
          }
          if (typeof eventsResults.worldEventsMaintenanceResult === "number") {
            phaseResults.worldEventsMaintenance = {
              expiredModifiers: eventsResults.worldEventsMaintenanceResult,
            };
          }
          if (eventsResults.worldEventsSchedulerResult) {
            phaseResults.worldEventsScheduler = eventsResults.worldEventsSchedulerResult;
          }
          if (nppActionResult && nppActionResult.nppsProcessed > 0) {
            phaseResults.nppActionProcessing = nppActionResult;
          }
          if (activityLoggingResult) {
            phaseResults.activityLogging = {
              summariesInserted: activityLoggingResult.summariesInserted,
            };
          }
        } catch (error) {
          signalCampaignReady(error);
          throw error;
        } finally {
          signalCampaignReady();
          await Promise.allSettled(pending);
        }
      },
    },
  ];
}

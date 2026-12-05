import { processBillLifecycle } from "@/lib/billLifecycle";
import { processStateBillTimers } from "@/lib/turn/billLifecycle/regionalEngine";
import { processCabinetNominationLifecycle } from "@/lib/cabinetNominationLifecycle";
import { processFomcNominationLifecycle } from "@/lib/fomcNominationLifecycle";
import { processScotusTurn } from "@/lib/turn/scotusTurn";
import { processUkJrSurpriseTurn } from "@/lib/turn/ukJrSurpriseTurn";
import { processUkLeadershipChallengeTurn } from "@/lib/turn/ukLeadershipChallengeTurn";
import { processUkPartyConferenceTurn } from "@/lib/turn/ukPartyConferenceTurn";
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

import { runParallelPhases } from "@/simulation/engine/turnPhaseRuntime";
import type { TurnPhaseAdapter } from "@/simulation/engine/types";
export function getBillsCampaignsAndActivityPhases(): TurnPhaseAdapter[] {
  return [
    {
      key: "billsCampaignsAndActivity",
      async execute(context, runtime) {
        const { realNow, phaseResults, newTurn, db, config, gameState } = context;
        // Registered countries only: the registry is keyed on the static country
        // list, and a country dissolved by a merge would otherwise keep running
        // its bill lifecycle (and, for one-party entries, its legitimacy and
        // escalation drift) for ever. Background countries are skipped too:
        // their bill-lifecycle phases never start.
        const billCountries = new Set(await getFullSimulationCountryIds(db));
        const billEntries = selectCountryBillEntries(COUNTRY_BILL_PHASES, billCountries);
        const countryBillResults = new Map<string, unknown>();
        const billLifecycleContext = {
          db,
          currentTurn: newTurn,
          preset: gameState.preset,
        };
        const billPhaseResults = await Promise.all([
          runtime.runPhase("billLifecycle", () =>
            processBillLifecycle(realNow, billLifecycleContext)
          ),
          runtime.runPhase("countryBillLifecycle", () =>
            runCountryBillEntries(billEntries, realNow, billLifecycleContext, countryBillResults)
          ),
          runtime.runPhase("stateBillTimers", () =>
            processStateBillTimers(realNow, undefined, billLifecycleContext)
          ),
          runtime.runPhase("cabinetNominations", () => processCabinetNominationLifecycle(realNow)),
          // SCOTUS: parallel with cabinetNominations; must precede socialAxisDrift
          // so a diverged case's synthesized statePolicies are visible same turn.
          runtime.runPhase("scotusTurn", () =>
            processScotusTurn(gameState.currentTurn, realNow, db)
          ),
          // UK JR surprise flavor, same parallel group as SCOTUS; UK-only
          // mild uk_* enactments tagged uk_judicial_review_surprise.
          runtime.runPhase("ukJrSurpriseTurn", () =>
            processUkJrSurpriseTurn(gameState.currentTurn, db)
          ),
          // FOMC seat confirmations, a like-shaped Senate-confirmation lifecycle,
          // appended last so the index math above is unchanged.
          runtime.runPhase("fomcNominations", () => processFomcNominationLifecycle(realNow)),
          // UK party-leadership challenges: expire stale gatherings and resolve
          // closed ballots. UK-gated no-op elsewhere; appended last so the index
          // math above is unchanged.
          runtime.runPhase("ukLeadershipChallenges", () =>
            processUkLeadershipChallengeTurn(db, gameState.currentTurn, realNow)
          ),
          // UK party conferences: annual schedule/open/ratify/complete per party.
          // UK-gated no-op elsewhere; appended last so the index math above is
          // unchanged.
          runtime.runPhase("ukPartyConferences", () =>
            processUkPartyConferenceTurn(db, gameState.currentTurn, realNow)
          ),
        ]);
        const stateBillResultIndex = 2;
        const cabinetNominationResultIndex = stateBillResultIndex + 1;
        const scotusTurnResultIndex = cabinetNominationResultIndex + 1;
        const ukJrSurpriseResultIndex = scotusTurnResultIndex + 1;
        const billLifecycleResult = billPhaseResults[0] as Awaited<
          ReturnType<typeof processBillLifecycle>
        > | null;
        const stateBillTimersResult = billPhaseResults[stateBillResultIndex] as Awaited<
          ReturnType<typeof processStateBillTimers>
        > | null;
        const cabinetNominationResult = billPhaseResults[cabinetNominationResultIndex] as Awaited<
          ReturnType<typeof processCabinetNominationLifecycle>
        > | null;
        const scotusTurnResult = billPhaseResults[scotusTurnResultIndex] as Awaited<
          ReturnType<typeof processScotusTurn>
        > | null;
        const ukJrSurpriseResult = billPhaseResults[ukJrSurpriseResultIndex] as Awaited<
          ReturnType<typeof processUkJrSurpriseTurn>
        > | null;
        const fomcNominationResult = billPhaseResults[ukJrSurpriseResultIndex + 1] as Awaited<
          ReturnType<typeof processFomcNominationLifecycle>
        > | null;
        phaseResults.fomcNominations = fomcNominationResult ?? null;
        const ukLeadershipResult = billPhaseResults[ukJrSurpriseResultIndex + 2] as Awaited<
          ReturnType<typeof processUkLeadershipChallengeTurn>
        > | null;
        phaseResults.ukLeadershipChallenges = ukLeadershipResult ?? {
          expired: 0,
          resolved: 0,
          removed: 0,
        };
        const ukConferenceResult = billPhaseResults[ukJrSurpriseResultIndex + 3] as Awaited<
          ReturnType<typeof processUkPartyConferenceTurn>
        > | null;
        phaseResults.ukPartyConferences = ukConferenceResult ?? {
          scheduled: 0,
          opened: 0,
          completed: 0,
          ratified: 0,
          expired: 0,
          payoffs: 0,
        };

        phaseResults.billLifecycle = billLifecycleResult ?? {
          billsProcessed: 0,
          billsPassed: 0,
          billsFailed: 0,
          billsVetoed: 0,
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

        const phaseResultsRecord = phaseResults as Record<string, unknown>;
        for (const entry of billEntries)
          phaseResultsRecord[entry.phaseName] =
            countryBillResults.get(entry.phaseName) ?? entry.emptyResult;

        const resetLawReconciliation = await runtime.runPhase(
          "resetLawEnactmentReconciliation",
          () => reconcileResetLawEnactments(db, newTurn, gameState)
        );
        if (resetLawReconciliation) {
          phaseResultsRecord.resetLawEnactmentReconciliation = resetLawReconciliation;
        }

        // Social drift reads enacted policy; office seeding reads sitting executives.
        const [socialAxisDriftResult, officeStateSeedResult] = await runParallelPhases(
          runtime,
          ["socialAxisDrift", () => processSocialAxisDrift(db, gameState.currentTurn)],
          ["officeStateSeed", () => seedOfficeStates(db, newTurn)]
        );
        if (socialAxisDriftResult) phaseResults.socialAxisDrift = socialAxisDriftResult;
        if (officeStateSeedResult) phaseResults.officeStateSeed = officeStateSeedResult;

        // Regenerate AP only after missing office rows exist. Executive orders
        // can change the policies that social drift has finished reading.
        const [
          governorAPRegenResult,
          governorOrdersResult,
          governorAddressExpiryResult,
          governorEndorsementsResult,
          executiveEndorsementsResult,
          playerEndorsementSweepResult,
        ] = await runParallelPhases(
          runtime,
          ["governorAPRegen", () => processGovernorAPRegen(db, newTurn)],
          ["governorExecutiveOrders", () => processGovernorExecutiveOrders(db, newTurn)],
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
        if (governorOrdersResult) {
          phaseResults.governorExecutiveOrders = governorOrdersResult;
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
          const { processFieldOfficeUpkeep } = await import("@/lib/campaigns/fieldOffices/upkeep");
          return processFieldOfficeUpkeep(db, newTurn);
        });

        // In-game year for era-gated events (same formula as fiscalYearBoundary).
        const eventsCurrentYear =
          (gameState.startingYear ?? STARTING_YEAR) + Math.floor((newTurn - 1) / TURNS_PER_YEAR);

        const [eventsResults, nppActionResult, activityLoggingResult] = await Promise.all([
          (async () => {
            const playerRandomEventsResult = await runtime.runPhase("playerRandomEvents", () =>
              processPlayerRandomEventsTurn(db, newTurn, {
                playerRandomEventsEnabled: gameState.playerRandomEventsEnabled,
                ...preeConfigFlags(context.config),
                currentYear: eventsCurrentYear,
              })
            );
            const worldEventsMaintenanceResult = await runtime.runPhase(
              "worldEventsMaintenance",
              () => sweepExpiredCountryModifiers(db, newTurn)
            );
            const worldEventsSchedulerResult = await runtime.runPhase("worldEventsScheduler", () =>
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
          runNppPhaseWithHourlyFallback(context, runtime, "nppActionProcessing", () =>
            processNppActions(db, newTurn)
          ),
          runtime.runPhase("activityLogging", () => processActivityLogging(db, newTurn, config)),
        ]);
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
      },
    },
  ];
}

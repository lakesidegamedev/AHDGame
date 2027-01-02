import { processStatePartyElections } from "@/lib/elections/party/statePartyElections";
import { processNationalPartyElections } from "@/lib/elections/party/nationalPartyElections";
import { processNationalCommitteeElections } from "@/lib/elections/party/nationalCommitteeElections";
import { processNPPTurn } from "@/lib/turn/nppBehavior";
import { processPartyRenewal } from "@/lib/parties/partyRenewal";
import { processChallengerGeneration } from "@/lib/turn/npp/challengerSupply";
import {
  runNppBillSponsorshipForTurn,
  runNppPhaseWithHourlyFallback,
} from "@/lib/turn/subhour/nppSubhourTick";

import { processGovernorLegislationQueue } from "@/lib/turn/governorLegislationQueue";

import { processPartyActionGeneration } from "@/lib/turn/partyActionGeneration";
import { processPartyTierTurn } from "@/lib/turn/partyTierTurn";

import { applyDecayToAllStates, processPartyGOTV } from "@/lib/turn/demographicTurnoutTurn";
import { processPartyOrgTurn } from "@/lib/turn/partyOrg/turnProcessing";
import { cleanupEmptyParties } from "@/lib/turn/partyOrg/emptyPartyCleanup";
import { processCaucusRelationshipMaintenance } from "@/lib/turn/partyOrg/caucusRelationshipMaintenance";
import { expireCharters } from "@/lib/turn/charters/expireCharters";
import { processRegDriftDecay } from "@/lib/turn/partyOrg/regDriftDecay";
import { processPressureDecay } from "@/lib/turn/politicalStrength/pressureDecay";
import { processCampaignBoostDecay } from "@/lib/turn/campaignBoostDecay";
import { processPriorityRegionDecay } from "@/lib/turn/politicalStrength/priorityRegionDecay";
import { processSupportDecay } from "@/lib/elections/campaigns/supportDecay";
import { processSupportAccrualTick } from "@/lib/elections/campaigns/supportAccrual";
import { resolveExpiredDisbandVotes } from "@/lib/turn/coalitionDisbandCheck";
import { processCaretakerPartyChairs } from "@/lib/parties/caretakerChairTurn";

import { runParallelPhases } from "@/simulation/engine/turnPhaseRuntime";
import type { TurnPhaseAdapter } from "@/simulation/engine/types";
export function getDemographicsAndPartySetupPhases(): TurnPhaseAdapter[] {
  return [
    {
      key: "demographicsAndPartySetup",
      async execute(context, runtime) {
        const { stateMap, newTurn, gameNow, phaseResults, realNow, db } = context;
        const decayedStates = await runtime.runPhase("turnoutDecay", () =>
          applyDecayToAllStates(undefined, newTurn, db)
        );
        const gotvResults = await runtime.runPhase("partyGOTV", () =>
          processPartyGOTV(
            undefined,
            undefined,
            undefined,
            undefined,
            stateMap,
            undefined,
            undefined,
            newTurn,
            db,
            {
              expectedWorldId: context.gameState?.worldEpochId,
              resetWorldId: context.gameState?.resetWorldId,
              preset: context.gameState?.preset,
            }
          )
        );
        await runtime.runPhase("partyOrgTurn", () => processPartyOrgTurn(newTurn, realNow));

        // Registration and priority regions use separate state-party fields.
        // Boost decay writes election boosts, while support decay reads only active race IDs.
        const cadence = context.config?.simSandbox || context.gameState?.fastMode ? 1 : 4;
        const runRegDrift = () =>
          newTurn % cadence === 3 % cadence
            ? runtime.runPhase("regDriftDecay", () =>
                processRegDriftDecay(
                  newTurn,
                  realNow,
                  undefined,
                  cadence,
                  context.lawLeversByCountry,
                  context.lawLeversByState
                )
              )
            : runtime
                .markPhaseSkipped("regDriftDecay", "conditional", "Skipped by scaled cadence.")
                .then(() => null);
        // Pressure and priority decay retain their hourly rates until their
        // rules accept an elapsed-turn multiplier.
        const [
          regDriftDecayResult,
          pressureDecayResult,
          priorityRegionDecayResult,
          ,
          supportDecayResult,
        ] = await Promise.all([
          runRegDrift(),
          runtime.runPhase("pressureDecay", () => processPressureDecay(newTurn, realNow)),
          runtime.runPhase("priorityRegionDecay", () => processPriorityRegionDecay()),
          runtime.runPhase("campaignBoostDecay", () => processCampaignBoostDecay(newTurn, realNow)),
          runtime.runPhase("supportDecay", () => processSupportDecay(newTurn, realNow)),
        ]);
        if (regDriftDecayResult) {
          phaseResults.regDriftDecay = regDriftDecayResult;
        }
        if (pressureDecayResult) {
          phaseResults.pressureDecay = pressureDecayResult;
        }
        if (priorityRegionDecayResult) {
          phaseResults.priorityRegionDecay = priorityRegionDecayResult;
        }
        if (supportDecayResult) {
          phaseResults.supportDecay = supportDecayResult;
        }

        // Accrue support after decay. Tier updates only read and write party data.
        const [supportAccrualResult, partyTierResult] = await Promise.all([
          runtime.runPhase("supportAccrual", () => processSupportAccrualTick(newTurn, realNow)),
          newTurn % cadence === 2 % cadence
            ? runtime.runPhase("partyTierTurn", () => processPartyTierTurn(newTurn, realNow))
            : runtime
                .markPhaseSkipped("partyTierTurn", "conditional", "Skipped by scaled cadence.")
                .then(() => null),
        ]);
        if (supportAccrualResult) {
          phaseResults.supportAccrual = supportAccrualResult;
        }
        if (partyTierResult) {
          phaseResults.partyTierTurn = partyTierResult;
        }

        phaseResults.turnoutProcessing = {
          statesDecayed: decayedStates?.length ?? 0,
          gotvBudgetsProcessed: gotvResults?.budgets?.length ?? 0,
          canvassingProcessed: 0,
        };

        if (decayedStates && gotvResults) {
          console.log(
            `[Turn] Demographic turnout processed: ${decayedStates.length} states decayed, ${gotvResults.budgets.length} party budgets processed`
          );
        }

        const [
          stateElectionResults,
          nationalElectionResults,
          committeeElectionResults,
          partyActionResults,
        ] = await Promise.all([
          runtime.runPhase("statePartyElections", () =>
            processStatePartyElections(newTurn, gameNow)
          ),
          runtime.runPhase("nationalPartyElections", () =>
            processNationalPartyElections(newTurn, gameNow)
          ),
          runtime.runPhase("nationalCommitteeElections", () =>
            processNationalCommitteeElections(newTurn, gameNow)
          ),
          runtime.runPhase("partyActionGeneration", () =>
            processPartyActionGeneration(gameNow, undefined, newTurn)
          ),
        ]);

        phaseResults.partyElections = {
          stateElectionsCompleted: stateElectionResults?.electionsCompleted ?? 0,
          nationalElectionsCompleted: nationalElectionResults?.electionsCompleted ?? 0,
          committeeElectionsCompleted: committeeElectionResults?.electionsCompleted ?? 0,
        };

        if (partyActionResults) {
          phaseResults.partyActions = {
            totalActionsGenerated: partyActionResults.totalActionsGenerated,
          };
        }

        // NPP caretaker chairs (suggestion 529): seat, vote, answer coalition
        // business and, in a post-election window, start coalitions.
        const caretakerChairResult = await runtime.runPhase("nppCaretakerPartyChairs", () =>
          processCaretakerPartyChairs(db, newTurn, gameNow)
        );
        if (
          caretakerChairResult &&
          (caretakerChairResult.seated > 0 ||
            caretakerChairResult.proposalVotesCast > 0 ||
            caretakerChairResult.inviteResponses > 0 ||
            caretakerChairResult.priorityVotesCast > 0 ||
            caretakerChairResult.disbandVotesCast > 0 ||
            caretakerChairResult.coalitionsCreated > 0)
        ) {
          phaseResults.nppCaretakerPartyChairs = caretakerChairResult;
        }

        // Phase 6: expire stale charters BEFORE emptyPartyCleanup so the
        // chartered-party immunity check reads up-to-date status (an
        // already-expired charter no longer protects its party).
        const expireChartersResult = await runtime.runPhase("expireCharters", () =>
          expireCharters(newTurn, gameNow)
        );
        if (
          expireChartersResult &&
          (expireChartersResult.expiredFromPending > 0 ||
            expireChartersResult.expiredFromReplacement > 0)
        ) {
          phaseResults.expireCharters = expireChartersResult;
        }

        const emptyPartyResult = await runtime.runPhase("emptyPartyCleanup", () =>
          cleanupEmptyParties()
        );
        if (emptyPartyResult && emptyPartyResult.deletedParties.length > 0) {
          phaseResults.emptyPartyCleanup = {
            partiesDeleted: emptyPartyResult.deletedParties.length,
            stateOrgsDeleted: emptyPartyResult.deletedStatePartyOrgs,
          };
        }

        // Coalition votes change party affiliations with coalitions. Caucus
        // maintenance changes NPP relationships and faction membership.
        const [, nppRelationshipMaintenanceResult] = await runParallelPhases(
          runtime,
          ["coalitionDisbandVotes", () => resolveExpiredDisbandVotes(gameNow)],
          ["nppRelationshipMaintenance", () => processCaucusRelationshipMaintenance(gameNow)]
        );
        if (nppRelationshipMaintenanceResult) {
          phaseResults.nppRelationshipMaintenance = nppRelationshipMaintenanceResult;
        }

        // Fire any queued governor legislation BEFORE nppBehavior so NPPs can
        // vote on the just-introduced bill in the same turn.
        const governorQueueResult = await runtime.runPhase("governorLegislationQueue", () =>
          processGovernorLegislationQueue(db, newTurn)
        );
        if (governorQueueResult) {
          phaseResults.governorLegislationQueue = governorQueueResult;
        }

        // The fallback vote pass must see new bills and filed challengers.
        await Promise.all([
          runNppPhaseWithHourlyFallback(context, runtime, "nppBillSponsorship", () =>
            runNppBillSponsorshipForTurn(db, gameNow, realNow, newTurn)
          ),
          runNppPhaseWithHourlyFallback(context, runtime, "generateChallengers", () =>
            processChallengerGeneration(gameNow)
          ),
        ]);

        const nppResult = await runNppPhaseWithHourlyFallback(context, runtime, "nppBehavior", () =>
          processNPPTurn(gameNow, {
            billDeadlineNow: realNow,
            currentTurn: newTurn,
            currentYear: context.currentYear,
          })
        );
        if (nppResult) {
          phaseResults.nppBehavior = {
            nppsEntered: nppResult.entered,
            billVotesCast: nppResult.votescast,
            speakerVotesCast: nppResult.speakerVotes,
          };
        }

        // Party renewal (#5704): after a national general election, NPP-run
        // parties may splinter, found or fold. Gated by the game-state flag.
        const renewalResult = await runNppPhaseWithHourlyFallback(
          context,
          runtime,
          "nppPartyRenewal",
          () => processPartyRenewal(db, newTurn)
        );
        if (renewalResult) phaseResults.nppPartyRenewal = renewalResult;
      },
    },
  ];
}

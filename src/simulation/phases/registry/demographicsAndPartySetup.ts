import { processStatePartyElections } from "@/lib/elections/party/statePartyElections";
import { processNationalPartyElections } from "@/lib/elections/party/nationalPartyElections";
import { processNationalCommitteeElections } from "@/lib/elections/party/nationalCommitteeElections";
import { processNPPTurn } from "@/lib/turn/nppBehavior";
import { processPartyRenewal } from "@/lib/parties/partyRenewal";
import { processChallengerGeneration } from "@/lib/turn/npp/challengerSupply";
import { processNppBillSponsorship } from "@/lib/turn/npp/billSponsorship";

import { processGovernorLegislationQueue } from "@/lib/turn/governorLegislationQueue";

import { processPartyActionGeneration } from "@/lib/turn/partyActionGeneration";
import { processPartyTierTurn } from "@/lib/turn/partyTierTurn";

import { applyDecayToAllStates, processPartyGOTV } from "@/lib/turn/demographicTurnoutTurn";
import {
  processPartyOrgTurn,
  cleanupEmptyParties,
  processCaucusRelationshipMaintenance,
} from "@/lib/turn/partyOrg";
import { expireCharters } from "@/lib/turn/charters/expireCharters";
import { processRegDriftDecay } from "@/lib/turn/partyOrg/regDriftDecay";
import { processPressureDecay } from "@/lib/turn/politicalStrength/pressureDecay";
import { processCampaignBoostDecay } from "@/lib/turn/campaignBoostDecay";
import { processPriorityRegionDecay } from "@/lib/turn/politicalStrength/priorityRegionDecay";
import { processSupportDecay } from "@/lib/elections/campaigns/supportDecay";
import { processSupportAccrualTick } from "@/lib/elections/campaigns/supportAccrual";
import { resolveExpiredDisbandVotes } from "@/lib/turn/coalitionDisbandCheck";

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
            db
          )
        );
        await runtime.runPhase("partyOrgTurn", () => processPartyOrgTurn(newTurn, realNow));

        // Registration and priority regions use separate state-party fields.
        // Boost decay writes election boosts, while support decay reads only active race IDs.
        const [
          regDriftDecayResult,
          pressureDecayResult,
          priorityRegionDecayResult,
          ,
          supportDecayResult,
        ] = await runParallelPhases(
          runtime,
          ["regDriftDecay", () => processRegDriftDecay(newTurn, realNow)],
          ["pressureDecay", () => processPressureDecay(newTurn, realNow)],
          ["priorityRegionDecay", () => processPriorityRegionDecay()],
          ["campaignBoostDecay", () => processCampaignBoostDecay(newTurn, realNow)],
          ["supportDecay", () => processSupportDecay(newTurn, realNow)]
        );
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
        const [supportAccrualResult, partyTierResult] = await runParallelPhases(
          runtime,
          ["supportAccrual", () => processSupportAccrualTick(newTurn, realNow)],
          ["partyTierTurn", () => processPartyTierTurn(newTurn, realNow)]
        );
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

        // NPP autonomous bill sponsorship and challenger filing both run BEFORE
        // nppBehavior: NPPs vote on the just-introduced bills in the same turn,
        // and nppBehavior reloads context afterward so it sees the filed
        // candidates. The two are independent of each other and run together.
        // Sponsorship reads only office holders (and their NPP docs) and writes
        // only `bills` inserts. Challenger filing reads elections, candidacies,
        // free NPPs and statePartyOrg and inserts electionCandidates and new
        // NPPs; a fresh challenger never holds an office, so it can never enter
        // the sponsor pool. Some direct chamber families are outside
        // RACE_PRIORITY, while low-priority races can be starved by the shared
        // NPP pool, which is why bench challengers are filed directly here.
        await Promise.all([
          runtime.runPhase("nppBillSponsorship", async () => {
            // Load a lightweight NPP context scoped to the current turn so we have
            // nppOfficials + nppMap without the full voting/election machinery.
            const { loadNPPContext } = await import("@/lib/turn/npp/context");
            const sponsorCtx = await loadNPPContext(gameNow, {
              billDeadlineNow: realNow,
              currentTurn: newTurn,
            });
            const billsProposed = await processNppBillSponsorship(sponsorCtx);
            if (billsProposed > 0) {
              console.log(`[Turn] NPP bill sponsorship: ${billsProposed} bills introduced`);
            }
            return { billsProposed };
          }),
          runtime.runPhase("generateChallengers", () => processChallengerGeneration(gameNow)),
        ]);

        const nppResult = await runtime.runPhase("nppBehavior", () =>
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
        const renewalResult = await runtime.runPhase("nppPartyRenewal", () =>
          processPartyRenewal(db, newTurn)
        );
        if (renewalResult) phaseResults.nppPartyRenewal = renewalResult;
      },
    },
  ];
}

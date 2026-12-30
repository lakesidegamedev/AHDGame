import {
  loadCampaignCurrencyRates,
  loadCampaignPriceLevel,
} from "@/lib/campaigns/campaignCurrency";
import * as Sentry from "@sentry/nextjs";
import { getDb } from "@/lib/mongodb";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { recordAuditBulk } from "@/lib/audit/recordAudit";
import type { ActionAuditInput } from "@/lib/db/types/actionAuditLog";
import { ObjectId } from "mongodb";
import type { Document, UpdateFilter } from "mongodb";
import type { Campaign, Election, ElectionCandidate } from "@/lib/db/types";
import { calculateCampaignIncome } from "@/lib/campaigns/income";
import { campaignActionsPerTurn, cappedCampaignActionGrant } from "@/lib/campaigns/actions";
import { diminishPassiveFavorabilityGain } from "@/lib/actions";
import {
  calculateMaintenanceCosts,
  calculateMediaMaintenanceAfterDowngrade,
} from "@/lib/campaigns/maintenance";
import { getOpsBranchMagnitude } from "@/lib/campaigns/upgradeCosts";
import { getMediaFavPerTurn, getOppoDrainPerTurn } from "@/lib/campaigns/opsEffects";
import {
  SUPPORT_RALLY_FULL_VALUE,
  SUPPORT_RALLY_TOUR_TICK_ACTION_COST,
} from "@/lib/elections/engine/electionFormulaFactors";
import { buildRallyAccrualEntry } from "@/lib/elections/campaigns/supportAccrual";
import { computeAutoDowngrade } from "@/lib/campaigns/autoDowngrade";
import { calculateCampaignStrengthLeaderPullbacks } from "@/lib/campaigns/campaignStrength";
import { isCampaignEligibleElection } from "@/lib/campaigns/isCampaignEligible";
import { presidentialRulesetFor } from "@/lib/elections/presidentialRuleset";
import { selfHealMissingCampaigns } from "@/lib/campaigns/selfHealCampaigns";
import {
  campaignAnchorToLocal,
  campaignLocalRate,
  getCampaignCurrency,
} from "@/lib/campaigns/campaignCurrency";
import {
  PRIMARY_CAMPAIGN_TICK_CAP,
  PRIMARY_CAMPAIGN_NATIONAL_FAV_BONUS,
} from "@/lib/elections/engine/constants";
import { loadTxThresholds, emitTxBulk } from "@/lib/financialTxLog/emit";
import type { FinancialTxLogEntry } from "@/lib/db/types/financialTxLog";
import { buildActiveVisibleNppEndorsementFilter } from "@/lib/nppEndorsements";
import { CAMPAIGN_ACTIVITY_HISTORY_CAP } from "@/lib/campaigns/constants/activityHistory";
import { logger } from "../observability/logger";
import { fundPoliticalMediaOrder } from "@/lib/politicalMedia/journal";
import type { PoliticalMediaPayer } from "@/lib/politicalMedia/journal";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { playerEndorsementsCollection } from "@/lib/db/repositories/playerEndorsements";
import { nppEndorsementsCollection } from "@/lib/db/repositories/nppEndorsements";
import { governorEndorsementsCollection } from "@/lib/db/repositories/governorEndorsements";
import { executiveEndorsementsCollection } from "@/lib/db/repositories/executiveEndorsements";

export interface CampaignTurnResults {
  campaignsProcessed: number;
  totalFundsGenerated: number;
  totalActionsGenerated: number;
  totalMaintenancePaid: number;
  campaignsAutoDowngraded: number;
}

interface OppositionResearchTrace {
  campaign: Campaign;
  targetId: ObjectId;
  baseDrain: number;
  shield: number;
  seasonMultiplier: number;
  researchDelta: number;
}

export async function processCampaignTurn(turnNumber: number): Promise<CampaignTurnResults> {
  return Sentry.startSpan(
    { name: "turn.campaignTurn", op: "turn.phase", attributes: { turn: turnNumber } },
    async () => {
      const db = await getDb();
      const campaignRates = await loadCampaignCurrencyRates(db);
      const priceLevel = await loadCampaignPriceLevel(db);
      const preset = await getGameStatePresetOrDefault(db);

      let campaignsProcessed = 0;
      let totalFundsGenerated = 0;
      let totalActionsGenerated = 0;
      let totalMaintenancePaid = 0;
      let campaignsAutoDowngraded = 0;
      const fundraiseTxEntries: Omit<FinancialTxLogEntry, "_id" | "expiresAt" | "flagged">[] = [];

      try {
        // Self-heal backstop: guarantee every active player candidate in a
        // Campaign-eligible election has a live campaign before processing income /
        // maintenance. Repairs candidates left without a campaign by legacy entry
        // paths, seeded rosters, re-entry after archival, or an out-of-band wipe —
        // so the Campaign Manager never dead-ends on "Campaign not found".
        try {
          const healed = await selfHealMissingCampaigns(db, new Date());
          if (healed > 0) {
            logger.info("Campaign Turn", "Restored missing campaigns", { healed });
          }
        } catch (err) {
          logger.error("Campaign Turn", "Self-heal sweep failed", err);
        }

        // Campaign treasuries are stored in each campaign's local currency, but the
        // income / maintenance constants are anchor. Campaign funds are DECOUPLED
        // from live forex ; conversion uses the frozen world currency basis
        // scale (campaignLocalRate / campaignAnchorToLocal), never the live
        // exchangeRates. This keeps income/cost ratios stable as markets drift.

        // Player's base actions-per-turn — used as the baseline for campaign action
        // generation so an active player rolls a correspondingly more active campaign.
        // Campaign pool is separate from the player's own action pool; endorsements
        // only boost this campaign pool, never the player's.
        const gameConfig = await gameConfigCollection<{
          _id: string;
          baseActionsPerTurn?: number;
          politicalMediaMarketEnabled?: boolean;
        }>(db).findOne({ _id: "default" });
        const politicalMediaMarketEnabled = gameConfig?.politicalMediaMarketEnabled === true;
        // Passed through raw. `campaignActionsPerTurn` owns the floor and the
        // halving for NPP-run campaigns, so the desk applies the same ones.
        const rawBaseActionsPerTurn = gameConfig?.baseActionsPerTurn ?? 4;

        // Only process campaigns tied to active, Campaign-Manager-eligible
        // (presidential) elections. A campaign left in a down-ballot race from
        // before Campaign Manager became presidential-only earns no income, pays
        // no upkeep and gets no actions; completed elections should have had their
        // campaigns archived at resolution, and this also guards stragglers.
        const activeElections = (
          await electionsCollection<Document>(db)
            .find(
              { status: "active" },
              {
                projection: {
                  _id: 1,
                  endTime: 1,
                  endTurn: 1,
                  primaryEndTime: 1,
                  primaryEndTurn: 1,
                  electionType: 1,
                  countryId: 1,
                  rulesetVersion: 1,
                  russianPresidentialRound: 1,
                },
              }
            )
            .toArray()
        ).filter((e) => isCampaignEligibleElection(e as Partial<Election>));
        const activeElectionIds = activeElections.map((e) => e._id);
        const electionDataMap = new Map(
          activeElections.map((e) => [
            e._id.toString(),
            {
              endTime: e.endTime as Date,
              endTurn: (e.endTurn as number | undefined) ?? null,
              primaryEndTime: (e.primaryEndTime as Date | undefined) ?? null,
              primaryEndTurn: (e.primaryEndTurn as number | undefined) ?? null,
              electionType: e.electionType as string,
              countryId: e.countryId,
              rulesetVersion: (e.rulesetVersion as number | undefined) ?? null,
            },
          ])
        );

        const campaigns = await campaignsCollection(db)
          // activityHistory is write-only for the turn engine: it pushes
          // insolvency downgrades and never reads the array back. Excluding it
          // keeps the hourly read flat as the history deepens, rather than
          // dragging every campaign's whole ledger through the turn.
          .find({ electionId: { $in: activeElectionIds } }, { projection: { activityHistory: 0 } })
          .toArray();

        // Primary state attacks are NOT applied here. A local attack is scoped
        // to the state it was bought in and lands through the stagger's own
        // per-state favourability delta; reading it here as well would move
        // every state in the country from a purchase that named one.

        // Strategic Operations v2 — incoming opposition-research shield.
        // A candidate defended by a campaign whose Media > Rapid Response
        // branch (mediaSpendingTree.c, effectType oppoShieldPct) is unlocked
        // takes reduced opposition-research favorability damage. Keyed by the
        // defended candidateId so the oppo-debuff step (below) can look it up
        // cross-campaign. Highest shield wins if a character somehow has two.
        const oppoShieldByCharacterId = new Map<string, number>();
        for (const c of campaigns) {
          const tree = c.mediaSpendingTree;
          if (!tree?.starter || tree.c <= 0) continue;
          const shield = getOpsBranchMagnitude("mediaSpending", "c", tree.c);
          const key = c.candidateId.toString();
          oppoShieldByCharacterId.set(key, Math.max(oppoShieldByCharacterId.get(key) ?? 0, shield));
        }

        // Opposition research only lands on a target still standing in the race.
        // A candidate off the ballot keeps an inactive electionCandidates row,
        // the same rule loadOppositionTargets offers in the picker, so the drain
        // must not keep hitting someone who is no longer standing.
        const activeOppoTargetKeys = new Set<string>();
        const oppoTargetPairs: Array<{ electionId: ObjectId; characterId: ObjectId }> = [];
        for (const c of campaigns) {
          if (c.oppositionTargetId) {
            oppoTargetPairs.push({
              electionId: c.electionId,
              characterId: c.oppositionTargetId,
            });
          }
        }
        if (oppoTargetPairs.length > 0) {
          const activeTargetRows = await electionCandidatesCollection(db)
            .find({
              $or: oppoTargetPairs.map((p) => ({
                electionId: p.electionId,
                characterId: p.characterId,
                status: "active",
              })),
            })
            .project<{ _id: ObjectId; electionId: ObjectId; characterId: ObjectId }>({
              _id: 1,
              electionId: 1,
              characterId: 1,
            })
            .toArray();
          for (const row of activeTargetRows) {
            activeOppoTargetKeys.add(`${row.electionId.toString()}:${row.characterId.toString()}`);
          }
        }

        // Batch-fetch travel + primary-campaign state from ElectionCandidate for all campaigns.
        // travelState is used during general-phase travel presence bonus; primaryCampaignState
        // and primaryCampaignTicks drive the primary-phase in-state bonus.
        const electionCandidateTravelMap = new Map<string, string | null>();
        // Running-mate surrogate travel: keyed by election:nominee, holds the
        // ticket's runningMateTravelState (set on the nominee's candidate row).
        const electionCandidateRunningMateTravelMap = new Map<string, string | null>();
        const electionCandidatePrimaryMap = new Map<
          string,
          { primaryCampaignState: string | null; primaryCampaignTicks: number; _id: ObjectId }
        >();
        // B1.3 — per-candidate rally-tour state. Active tour means the
        // per-turn processor queues a fresh rally event for that candidate
        // every turn. Includes the current support so we can compute the
        // immediate bump synchronously.
        const electionCandidateRallyMap = new Map<
          string,
          { _id: ObjectId; rallyTourActive: boolean; support: number }
        >();
        const suspendedCampaignKeys = new Set<string>();
        if (campaigns.length > 0) {
          const candidatePairs = campaigns
            .filter((c) => !c.candidateIsNPP)
            .map((c) => ({ electionId: c.electionId, characterId: c.candidateId }));

          if (candidatePairs.length > 0) {
            const electionCandidateDocs = await electionCandidatesCollection(db)
              .find({
                $or: candidatePairs.map((p) => ({
                  electionId: p.electionId,
                  characterId: p.characterId,
                  status: "active",
                })),
              })
              .project({
                _id: 1,
                electionId: 1,
                characterId: 1,
                travelState: 1,
                runningMateTravelState: 1,
                primaryCampaignState: 1,
                primaryCampaignTicks: 1,
                rallyTourActive: 1,
                support: 1,
                campaignSuspended: 1,
              })
              .toArray();

            for (const doc of electionCandidateDocs) {
              const key = `${doc.electionId.toString()}:${doc.characterId.toString()}`;
              if (doc.campaignSuspended) {
                suspendedCampaignKeys.add(key);
              }
              electionCandidateTravelMap.set(key, doc.travelState ?? null);
              electionCandidateRunningMateTravelMap.set(key, doc.runningMateTravelState ?? null);
              electionCandidatePrimaryMap.set(key, {
                _id: doc._id,
                primaryCampaignState: doc.primaryCampaignState ?? null,
                primaryCampaignTicks: doc.primaryCampaignTicks ?? 0,
              });
              electionCandidateRallyMap.set(key, {
                _id: doc._id,
                rallyTourActive: doc.rallyTourActive === true,
                support: typeof doc.support === "number" ? doc.support : 50,
              });
            }
          }
        }

        const campaignStrengthPullbacks = calculateCampaignStrengthLeaderPullbacks(
          campaigns
            .filter((campaign) => {
              if (campaign.candidateIsNPP) return true;
              const key = `${campaign.electionId.toString()}:${campaign.candidateId.toString()}`;
              return !suspendedCampaignKeys.has(key);
            })
            .map((campaign) => ({
              id: campaign._id.toString(),
              electionId: campaign.electionId.toString(),
              campaignStrength: campaign.campaignStrength,
              status: campaign.status,
            }))
        );

        const now = new Date();
        const campaignOps: {
          updateOne: { filter: { _id: ObjectId }; update: UpdateFilter<Campaign> };
        }[] = [];
        const politicalMediaOrders: Array<{
          orderId: string;
          countryId: string;
          targetStateId: string;
          payer: PoliticalMediaPayer;
          effect:
            | { kind: "none" }
            | {
                kind: "favorability";
                targetCollection: "characters" | "npps";
                targetDocumentId: string;
                targetDocumentIdIsObjectId: boolean;
                amount: number;
              };
        }> = [];
        /**
         * ElectionCandidate bulkWrite ops for incrementing primaryCampaignTicks
         * (capped at PRIMARY_CAMPAIGN_TICK_CAP). Accumulated alongside campaign
         * updates and flushed in a single bulkWrite at the end.
         */
        const candidateOps: {
          updateOne: { filter: { _id: ObjectId }; update: UpdateFilter<ElectionCandidate> };
        }[] = [];
        const oppositionResearch: OppositionResearchTrace[] = [];
        const passiveEffectsData: {
          /** Absent on the one pass-level entry: the state-attack drain. */
          campaign?: Campaign;
          favorabilityChanges: Map<string, { collection: string; amount: number }>;
        }[] = [];

        // Bulk-fetch all candidates upfront to avoid N+1 queries
        const characterIds = campaigns.filter((c) => !c.candidateIsNPP).map((c) => c.candidateId);
        const nppIds = campaigns.filter((c) => c.candidateIsNPP).map((c) => c.candidateId);
        const [characterDocs, nppDocs] = await Promise.all([
          characterIds.length > 0
            ? charactersCollection<Document>(db)
                .find({ _id: { $in: characterIds } })
                .toArray()
            : Promise.resolve([]),
          nppIds.length > 0
            ? nppsCollection<Document>(db)
                // `policies` is ~94% of an NPP document and is not read here.
                .find({ _id: { $in: nppIds } }, { projection: { policies: 0 } })
                .toArray()
            : Promise.resolve([]),
        ]);
        const candidateMap = new Map<string, (typeof characterDocs)[number]>();
        for (const doc of characterDocs) candidateMap.set(doc._id.toString(), doc);
        for (const doc of nppDocs) candidateMap.set(doc._id.toString(), doc);

        // Batch-fetch endorsement counts to avoid N+1 in the loop
        const campaignElectionIds = campaigns.map((c) => c.electionId);
        const campaignCandidateIds = campaigns.map((c) => c.candidateId);

        // playerEndorsements.candidateId is the electionCandidates row _id, not
        // the character/NPP identity id campaigns key off (ticket #868). Resolve
        // each campaign's candidate row once so the aggregate below can join
        // correctly, then translate results back to the identity-id eKey space
        // shared with the NPP/governor/executive endorsement maps.
        const candidateRows = await electionCandidatesCollection(db)
          .find({
            electionId: { $in: campaignElectionIds },
            characterId: { $in: campaignCandidateIds },
            status: "active",
          })
          .project<{ _id: ObjectId; electionId: ObjectId; characterId: ObjectId }>({
            _id: 1,
            electionId: 1,
            characterId: 1,
          })
          .toArray();
        const identityKeyByRowId = new Map(
          candidateRows.map((row) => [
            row._id.toString(),
            `${row.electionId.toString()}:${row.characterId.toString()}`,
          ])
        );
        const candidateRowIds = candidateRows.map((row) => row._id);

        const [
          nppEndorsementCounts,
          playerEndorsementCounts,
          governorEndorsementCounts,
          executiveEndorsementCounts,
        ] = await Promise.all([
          nppEndorsementsCollection<Document>(db)
            .aggregate<{ _id: { electionId: ObjectId; candidateId: ObjectId }; count: number }>([
              {
                // Active AND visible: the shared filter hides legacy
                // `source: "organic"` rows, and it is the same filter the
                // campaign desk counts with, so the two agree on which
                // endorsements exist. What is then done with them is decided
                // once, in `campaignActionsPerTurn`, which both callers use.
                $match: buildActiveVisibleNppEndorsementFilter({
                  electionId: { $in: campaignElectionIds },
                  candidateId: { $in: campaignCandidateIds },
                }),
              },
              {
                $group: {
                  _id: { electionId: "$electionId", candidateId: "$candidateId" },
                  count: { $sum: 1 },
                },
              },
            ])
            .toArray(),
          candidateRowIds.length > 0
            ? playerEndorsementsCollection<Document>(db)
                .aggregate<{
                  _id: { electionId: ObjectId; candidateId: ObjectId };
                  count: number;
                }>([
                  {
                    $match: {
                      electionId: { $in: campaignElectionIds },
                      candidateId: { $in: candidateRowIds },
                      isActive: true,
                    },
                  },
                  {
                    $group: {
                      _id: { electionId: "$electionId", candidateId: "$candidateId" },
                      count: { $sum: 1 },
                    },
                  },
                ])
                .toArray()
            : Promise.resolve([]),
          governorEndorsementsCollection<Document>(db)
            .aggregate<{ _id: { electionId: ObjectId; candidateId: ObjectId }; count: number }>([
              {
                $match: {
                  electionId: { $in: campaignElectionIds },
                  candidateId: { $in: campaignCandidateIds },
                  isActive: true,
                },
              },
              {
                $group: {
                  _id: { electionId: "$electionId", candidateId: "$candidateId" },
                  count: { $sum: 1 },
                },
              },
            ])
            .toArray(),
          executiveEndorsementsCollection<Document>(db)
            .aggregate<{ _id: { electionId: ObjectId; candidateId: ObjectId }; count: number }>([
              {
                $match: {
                  electionId: { $in: campaignElectionIds },
                  candidateId: { $in: campaignCandidateIds },
                  isActive: true,
                },
              },
              {
                $group: {
                  _id: { electionId: "$electionId", candidateId: "$candidateId" },
                  count: { $sum: 1 },
                },
              },
            ])
            .toArray(),
        ]);

        const endorsementKey = (eId: ObjectId, cId: ObjectId) => `${eId}:${cId}`;
        const nppEndorsementMap = new Map(
          nppEndorsementCounts.map((e) => [
            endorsementKey(e._id.electionId, e._id.candidateId),
            e.count,
          ])
        );
        const playerEndorsementMap = new Map(
          playerEndorsementCounts
            .map((e): [string, number] | null => {
              const identityKey = identityKeyByRowId.get(e._id.candidateId.toString());
              return identityKey ? [identityKey, e.count] : null;
            })
            .filter((entry): entry is [string, number] => entry !== null)
        );
        const governorEndorsementMap = new Map(
          governorEndorsementCounts.map((e) => [
            endorsementKey(e._id.electionId, e._id.candidateId),
            e.count,
          ])
        );
        const executiveEndorsementMap = new Map(
          executiveEndorsementCounts.map((e) => [
            endorsementKey(e._id.electionId, e._id.candidateId),
            e.count,
          ])
        );

        for (const campaign of campaigns) {
          try {
            const candidateCollection = campaign.candidateIsNPP ? "npps" : "characters";
            const candidate = candidateMap.get(campaign.candidateId.toString());

            if (!candidate) {
              logger.warn("Campaign Turn", "Skipping campaign with a missing candidate", {
                campaignId: String(campaign._id),
                candidateId: String(campaign.candidateId),
              });
              continue;
            }

            // An archived campaign belongs to a candidate out of the race (withdrew,
            // lost a primary, was removed). It is retained for history and
            // reactivation, but must not keep drawing income, actions,
            // maintenance, or refreshing its fog-of-war while not running.
            if (campaign.status === "archived") {
              continue;
            }

            const suspendedKey = `${campaign.electionId.toString()}:${campaign.candidateId.toString()}`;
            if (suspendedCampaignKeys.has(suspendedKey)) {
              continue;
            }

            const electionData = electionDataMap.get(campaign.electionId.toString());
            /*
             * Final-stretch multiplier: all campaign passive effects double in the
             * last 4 turns of an election. This models the real-world "closing
             * argument" surge — GOTV calls, last-minute ads, and opposition drops
             * all intensify as polls approach closing. The window matches the vote
             * engine's 25% closing surge (`turnVoteWeight`) so passives and votes
             * intensify in lockstep.
             *
             * Turn-first (drift-immune) with a Date fallback: keying off `endTurn`
             * keeps the window aligned with the turn-based race resolution
             * (`currentTurn >= endTurn`) even when the game clock has drifted away
             * from the stale `endTime` projection stamped at spawn.
             */
            const seasonMultiplier = (() => {
              if (typeof electionData?.endTurn === "number") {
                return electionData.endTurn - turnNumber <= 4 ? 2 : 1;
              }
              if (!electionData?.endTime) return 1;
              const hoursRemaining = Math.ceil(
                (electionData.endTime.getTime() - now.getTime()) / (60 * 60 * 1000)
              );
              return hoursRemaining <= 4 ? 2 : 1;
            })();

            // Anchor income; converted to the campaign's local currency for the
            // treasury write below. `fundsAnchorForCalc` lets the anchor-denominated
            // auto-downgrade math compare against the local-stored balance.
            const income = calculateCampaignIncome(campaign);
            const campaignCountryId = electionData?.countryId ?? "US";
            // Frozen base local rate — never the live exchangeRates.
            const campaignRate = campaignLocalRate(campaignCountryId, campaignRates, preset);
            const fundsAnchorForCalc = campaign.funds / (campaignRate * priceLevel);

            // Look up pre-fetched endorsement counts
            const eKey = endorsementKey(campaign.electionId, campaign.candidateId);
            /*
             * Accrual rules (which endorsement sources count, in which races, at
             * what weight, off which baseline) live in `campaignActionsPerTurn`
             * so the campaign desk promises exactly what this pays. Deriving
             * them here separately is what let the panel advertise 15 actions a
             * turn while this credited 8.
             *
             * Politician endorsements are arranged rather than organic, so they
             * are farmable in a way player endorsements are not; the square-root
             * curve is what bounds that, not a cap.
             */
            // Also read further down for the in-state travel bonus.
            const isPresidential = electionData?.electionType === "president";
            const actionIncome = campaignActionsPerTurn({
              nppEndorsements: nppEndorsementMap.get(eKey) ?? 0,
              playerEndorsements: playerEndorsementMap.get(eKey) ?? 0,
              governorEndorsements: governorEndorsementMap.get(eKey) ?? 0,
              executiveEndorsements: executiveEndorsementMap.get(eKey) ?? 0,
              isPresidential,
              candidateIsNPP: campaign.candidateIsNPP === true,
              baseActionsPerTurn: rawBaseActionsPerTurn,
            });
            // Banked actions are capped at CAMPAIGN_ACTION_BANK_TURNS of this
            // campaign's own income. Read off the pre-turn balance: a spend
            // racing this write only lowers it, so the cap still holds.
            const actions = cappedCampaignActionGrant(campaign.actions ?? 0, actionIncome);

            // Calculate maintenance costs at the campaign's current (pre-downgrade)
            // levels. Passive favorability effects below still use these levels —
            // the player paid for them this turn and gets one last gasp before the
            // auto-downgrade kicks in.
            const preDowngradeMaintenance = calculateMaintenanceCosts(campaign);

            /*
             * Auto-downgrade on insolvency: when projected funds (funds + income)
             * can't cover per-turn maintenance, drop the most expensive current-
             * level maintenance tier one step at a time until the campaign is
             * solvent (or both Ground Game and Media Spending hit level 0). This
             * prevents the silent unbounded bleed that previously let campaigns
             * drain tens of millions into the red via raw $inc with no floor.
             */
            const downgrade = computeAutoDowngrade(campaign, {
              funds: fundsAnchorForCalc,
              income,
            });
            const effectiveMaintenance =
              downgrade.downgrades.length > 0 ? downgrade.newMaintenance : preDowngradeMaintenance;
            // Convert anchor income / maintenance to the campaign's local currency
            // for the treasury write (funds is stored local).
            const incomeLocal = campaignAnchorToLocal(
              income * priceLevel,
              campaignCountryId,
              campaignRates,
              preset
            );
            const maintenanceLocal = campaignAnchorToLocal(
              effectiveMaintenance * priceLevel,
              campaignCountryId,
              campaignRates,
              preset
            );
            const mediaMaintenanceAnchor = calculateMediaMaintenanceAfterDowngrade(
              campaign,
              downgrade.downgrades
            );
            const campaignTarget = campaign as Campaign & {
              targetState?: unknown;
              targetStateId?: unknown;
            };
            const targetStateId =
              (typeof campaignTarget.targetStateId === "string" && campaignTarget.targetStateId) ||
              (typeof campaignTarget.targetState === "string" && campaignTarget.targetState) ||
              (typeof candidate.primaryCampaignState === "string" &&
                candidate.primaryCampaignState) ||
              (typeof candidate.homeState === "string" && candidate.homeState) ||
              "";
            const deferredMediaMaintenanceLocal =
              politicalMediaMarketEnabled && mediaMaintenanceAnchor > 0 && targetStateId
                ? campaignAnchorToLocal(
                    mediaMaintenanceAnchor * priceLevel,
                    campaignCountryId,
                    campaignRates,
                    preset
                  )
                : 0;

            const campaignSet: Record<string, unknown> = { updatedAt: now };
            if (downgrade.downgrades.length > 0) {
              // setFields encodes branch demotions (`groundGameTree.a`) or legacy
              // level demotions (`mediaSpendingLevel`) — merge them verbatim.
              Object.assign(campaignSet, downgrade.setFields);
              campaignsAutoDowngraded++;
            }

            // Clear a stale opposition link so the campaign record self-heals once
            // the target is no longer active in this election.
            const oppoTargetKey = campaign.oppositionTargetId
              ? `${campaign.electionId.toString()}:${campaign.oppositionTargetId.toString()}`
              : null;
            const oppoTargetIsActive =
              oppoTargetKey !== null && activeOppoTargetKeys.has(oppoTargetKey);

            const campaignUpdate: UpdateFilter<Campaign> = {
              $inc: {
                funds: incomeLocal - maintenanceLocal + deferredMediaMaintenanceLocal,
                actions: actions,
                totalFundsGenerated: incomeLocal,
                totalActionsGenerated: actions,
                // Money driver reads decaying recent spend (spendStock + this
                // turn's accumulator), not lifetime balance and not the
                // treasury. Maintenance is the "passive" portion of per-turn
                // spend; upgrade purchases (via campaignCommands.ts) add the
                // "active" portion. The reset sweep folds spendThisTurn into
                // spendStock after voteAccumulation, so only the accumulator
                // grows here.
                spendThisTurn: maintenanceLocal,
              },
              $set: campaignSet,
            };
            if (campaign.oppositionTargetId && !oppoTargetIsActive) {
              campaignUpdate.$unset = {
                oppositionTargetId: "",
                oppositionTargetName: "",
              };
            }
            const campaignStrengthPullback =
              campaignStrengthPullbacks.get(campaign._id.toString()) ?? 0;
            if (campaignStrengthPullback > 0) {
              campaignUpdate.$inc = {
                ...((campaignUpdate.$inc ?? {}) as Record<string, number>),
                campaignStrength: -campaignStrengthPullback,
              };
            }

            if (downgrade.downgrades.length > 0) {
              const downgradeActivities: Campaign["activityHistory"][number][] =
                downgrade.downgrades.map((d) => ({
                  type: "downgrade" as const,
                  category: d.category,
                  newLevel: d.toLevel,
                  costFunds: 0,
                  costActions: 0,
                  reason: "insolvency" as const,
                  timestamp: now,
                  turnNumber,
                }));
              campaignUpdate.$push = {
                activityHistory: {
                  $each: downgradeActivities,
                  $slice: -CAMPAIGN_ACTIVITY_HISTORY_CAP,
                },
              };
            }

            // B1.3 — rally-tour tick. If this candidate has rallyTourActive
            // and the campaign can afford one tick's action cost (pre-income
            // basis, consistent with the maintenance check), queue a fresh
            // rally accrual entry and apply the immediate Support bump.
            const tourKey = `${campaign.electionId.toString()}:${campaign.candidateId.toString()}`;
            const rallyState = electionCandidateRallyMap.get(tourKey);
            if (rallyState?.rallyTourActive && !campaign.candidateIsNPP) {
              const tourTickCost = SUPPORT_RALLY_TOUR_TICK_ACTION_COST;
              if (campaign.actions >= tourTickCost) {
                const scaledR = SUPPORT_RALLY_FULL_VALUE;
                const { immediateBump, entry } = buildRallyAccrualEntry(scaledR);
                const nextSupport = Math.max(0, Math.min(100, rallyState.support + immediateBump));

                // Subtract the tour cost from the campaign's actions $inc
                // (effectively shifting the net income line by -tickCost).
                campaignUpdate.$inc = {
                  ...((campaignUpdate.$inc ?? {}) as Record<string, number>),
                  actions:
                    (((campaignUpdate.$inc ?? {}) as Record<string, number>).actions ?? 0) -
                    tourTickCost,
                };

                // Push the rally accrual + apply immediate Support bump to
                // the candidate row in one atomic update.
                candidateOps.push({
                  updateOne: {
                    filter: { _id: rallyState._id },
                    update: {
                      $set: { support: nextSupport },
                      $push: { supportAccrual: entry },
                    },
                  },
                });
              }
            }

            campaignOps.push({
              updateOne: {
                filter: { _id: campaign._id },
                update: campaignUpdate,
              },
            });

            // Accumulate fundraising tx entry for player campaigns
            if (!campaign.candidateIsNPP && income > 0) {
              const charName =
                typeof candidate.name === "string" ? candidate.name : String(candidate._id);
              fundraiseTxEntries.push({
                type: "fundraise_credit",
                turn: turnNumber,
                createdAt: now,
                subjectType: "character",
                subjectId: campaign.candidateId,
                subjectName: charName,
                amount: incomeLocal,
                currencyCode: getCampaignCurrency(electionData?.countryId ?? "US", preset),
                meta: { source: "fundraise", campaignId: String(campaign._id) },
              });
            }

            // Collect passive effects data
            const favorabilityChanges = new Map<string, { collection: string; amount: number }>();

            // Passive favorability effects (media, opposition research, travel presence,
            // primary in-state bonus) fire for every campaign processed here, since
            // only eligible (presidential) elections reach this loop. Travel presence
            // and the primary in-state bonus additionally gate on isPresidential below.
            const applyCampaignPassives = electionData != null;

            // Media Spending: +0.5% favorability per level per turn (2× during final 4 hours).
            // Strategic Operations v2: read favorability/turn from the media tree
            // (starter + Broadcast + Television), with legacy-level fallback.
            const mediaFavPerTurn = getMediaFavPerTurn(campaign);
            if (
              applyCampaignPassives &&
              mediaFavPerTurn > 0 &&
              deferredMediaMaintenanceLocal <= 0
            ) {
              const favorabilityBoost = mediaFavPerTurn * seasonMultiplier;
              const key = campaign.candidateId.toString();
              favorabilityChanges.set(key, {
                collection: candidateCollection,
                amount: favorabilityBoost,
              });
            }

            if (deferredMediaMaintenanceLocal > 0 && targetStateId) {
              politicalMediaOrders.push({
                orderId: `campaign-media-${campaign._id.toString()}-${turnNumber}`,
                countryId: campaignCountryId,
                targetStateId,
                payer: {
                  collection: "campaigns",
                  documentId: campaign._id,
                  path: "funds",
                  currencyCode: getCampaignCurrency(campaignCountryId, preset),
                  localPerAnchor: campaignRate * priceLevel,
                  amountLocal: deferredMediaMaintenanceLocal,
                },
                effect:
                  applyCampaignPassives && mediaFavPerTurn > 0
                    ? {
                        kind: "favorability",
                        targetCollection: candidateCollection,
                        targetDocumentId: campaign.candidateId.toString(),
                        targetDocumentIdIsObjectId: true,
                        amount: mediaFavPerTurn * seasonMultiplier,
                      }
                    : { kind: "none" },
              });
            }

            // Opposition Research: -0.5% opponent favorability per level per turn
            // (2× during final 4 hours). Targeting requires opposition research
            // level > 0 and an oppositionTargetId.
            // Strategic Operations v2: recurring drain from the oppo tree
            // (starter + Dossier, amplified by Counter-Intel), reduced by the
            // target's Rapid Response shield (cross-campaign, precomputed above).
            const oppoDrainPerTurn = getOppoDrainPerTurn(campaign);
            if (
              applyCampaignPassives &&
              oppoDrainPerTurn > 0 &&
              campaign.oppositionTargetId &&
              oppoTargetIsActive
            ) {
              const key = campaign.oppositionTargetId.toString();
              const shield = oppoShieldByCharacterId.get(key) ?? 0;
              const favorabilityDebuff = -oppoDrainPerTurn * (1 - shield) * seasonMultiplier;
              if (!campaign.candidateIsNPP) {
                oppositionResearch.push({
                  campaign,
                  targetId: campaign.oppositionTargetId,
                  baseDrain: oppoDrainPerTurn,
                  shield,
                  seasonMultiplier,
                  researchDelta: favorabilityDebuff,
                });
              }
              favorabilityChanges.set(key, {
                collection: "unknown", // Will be determined when applying
                amount: favorabilityDebuff,
              });
            }

            // Travel Presence Bonus: +1.0% favorability/turn while campaigning in a state.
            // Phase 5.5 keeps this presidential-only — the travel system that records
            // candidate travelState only fires for presidential races (per the
            // existing PresidentialMapWithStateDetail / candidateTravelStates plumbing).
            // Senate / Gov / House / StateSenate campaigns don't have an equivalent
            // travel mechanic yet, so leaving this gated on isPresidential is correct.
            if (isPresidential && !campaign.candidateIsNPP) {
              const travelKey = `${campaign.electionId.toString()}:${campaign.candidateId.toString()}`;
              const travelState = electionCandidateTravelMap.get(travelKey);
              const runningMateTravelState = electionCandidateRunningMateTravelMap.get(travelKey);
              let travelPresenceBonus = 0;
              if (travelState) travelPresenceBonus += 1.0;
              // Running-mate surrogate presence: the VP campaigning in a state
              // adds the ruleset's vpTravelPresenceWeight to the SAME ticket
              // favorability the vote engine reads. At the v3 identity weight of
              // 1 this is a real +1 per VP-traveled state, the intended ship
              // value for a brand-new mechanic (no prior behavior to preserve),
              // and it cannot touch the live 1960 race because no running mate
              // can be selected there before the general opens.
              if (runningMateTravelState) {
                const ruleset = presidentialRulesetFor({
                  rulesetVersion: electionData?.rulesetVersion ?? undefined,
                });
                travelPresenceBonus += ruleset.vpTravelPresenceWeight * 1.0;
              }
              if (travelPresenceBonus > 0) {
                const key = campaign.candidateId.toString();
                const existingEntry = favorabilityChanges.get(key);
                favorabilityChanges.set(key, {
                  collection: candidateCollection,
                  amount: (existingEntry?.amount ?? 0) + travelPresenceBonus,
                });
              }
            }

            /*
             * Primary-phase campaigning bonus: presidential players camped in a state
             * during the primary (primaryEndTime not yet passed) get the same +1
             * favorability/turn as general-election travel, plus a ticking in-state
             * primary-score bonus that caps at PRIMARY_CAMPAIGN_TICK_CAP (5). The
             * tick bonus is consumed by primaryProjection (pre-stagger) and the
             * stagger-phase vote accumulator.
             */
            if (
              !campaign.candidateIsNPP &&
              electionData?.electionType === "president" &&
              // Still in the primary phase — turn-first (drift-immune) with Date fallback.
              (typeof electionData.primaryEndTurn === "number"
                ? turnNumber < electionData.primaryEndTurn
                : !!electionData.primaryEndTime &&
                  electionData.primaryEndTime.getTime() > now.getTime())
            ) {
              const primaryKey = `${campaign.electionId.toString()}:${campaign.candidateId.toString()}`;
              const primaryEntry = electionCandidatePrimaryMap.get(primaryKey);
              if (primaryEntry?.primaryCampaignState) {
                const key = campaign.candidateId.toString();
                const existingFav = favorabilityChanges.get(key);
                favorabilityChanges.set(key, {
                  collection: candidateCollection,
                  amount: (existingFav?.amount ?? 0) + PRIMARY_CAMPAIGN_NATIONAL_FAV_BONUS,
                });
                // Increment tick (capped at cap). Tick reset to 0 on state change
                // happens in the primary-campaign API route, not here.
                if (primaryEntry.primaryCampaignTicks < PRIMARY_CAMPAIGN_TICK_CAP) {
                  candidateOps.push({
                    updateOne: {
                      filter: { _id: primaryEntry._id },
                      update: { $inc: { primaryCampaignTicks: 1 } },
                    },
                  });
                }
              }
            }

            if (favorabilityChanges.size > 0) {
              passiveEffectsData.push({ campaign, favorabilityChanges });
            }

            // Update statistics
            campaignsProcessed++;
            totalFundsGenerated += incomeLocal;
            totalActionsGenerated += actions;
            totalMaintenancePaid += maintenanceLocal;
          } catch (error) {
            logger.error("Campaign Turn", `Error processing campaign ${campaign._id}`, error);
            // Continue processing other campaigns
          }
        }

        // Execute bulkWrite for campaigns
        if (campaignOps.length > 0) {
          await campaignsCollection(db).bulkWrite(campaignOps);
        }

        for (const intent of politicalMediaOrders) {
          try {
            const result = await fundPoliticalMediaOrder(db, {
              orderId: intent.orderId,
              source: "campaign_maintenance",
              createdTurn: turnNumber,
              countryId: intent.countryId,
              targetStateId: intent.targetStateId,
              payer: intent.payer,
              details: { effect: intent.effect },
            });
            if (result.status === "rejected") {
              logger.warn(
                "Campaign Turn",
                `Political media order ${intent.orderId} was not funded: ${result.error ?? "payer rejected"}`
              );
            }
          } catch (error) {
            logger.error(
              "Campaign Turn",
              `Political media order ${intent.orderId} funding failed`,
              error
            );
          }
        }

        // Flush primaryCampaignTicks increments in one bulkWrite. The cap is
        // enforced at schedule-time above (only queue an op if current < cap),
        // so the stored value cannot exceed PRIMARY_CAMPAIGN_TICK_CAP.
        if (candidateOps.length > 0) {
          await electionCandidatesCollection(db).bulkWrite(candidateOps);
        }

        // Apply passive effects using bulkWrite
        await applyPassiveEffectsBulk(passiveEffectsData, db, turnNumber, oppositionResearch);

        logger.info("Campaign Turn", "Processed campaigns", { campaignsProcessed });

        if (fundraiseTxEntries.length > 0) {
          const thresholds = await loadTxThresholds(db);
          await emitTxBulk(db, fundraiseTxEntries, thresholds);
        }

        return {
          campaignsProcessed,
          totalFundsGenerated,
          totalActionsGenerated,
          totalMaintenancePaid,
          campaignsAutoDowngraded,
        };
      } catch (error) {
        logger.error("Campaign Turn", "Fatal error fetching campaigns", error);
        throw error; // Re-throw fatal errors
      }
    }
  );
}

async function applyPassiveEffectsBulk(
  passiveEffectsData: {
    campaign?: Campaign;
    favorabilityChanges: Map<string, { collection: string; amount: number }>;
  }[],
  db: ReturnType<typeof getDb> extends Promise<infer T> ? T : never,
  turn: number,
  oppositionResearch: readonly OppositionResearchTrace[]
): Promise<void> {
  const buildClampedFavorabilityUpdate = (amount: number) => [
    {
      $set: {
        favorability: {
          $min: [100, { $max: [0, { $add: [{ $ifNull: ["$favorability", 0] }, amount] }] }],
        },
      },
    },
  ];

  // Aggregate all favorability changes by collection and target
  const characterUpdates = new Map<string, number>();
  const nppUpdates = new Map<string, number>();
  const unknownTargets = new Map<string, number>(); // For opposition targets

  for (const { campaign: _campaign, favorabilityChanges } of passiveEffectsData) {
    for (const [targetId, { collection, amount }] of favorabilityChanges.entries()) {
      if (collection === "characters") {
        characterUpdates.set(targetId, (characterUpdates.get(targetId) ?? 0) + amount);
      } else if (collection === "npps") {
        nppUpdates.set(targetId, (nppUpdates.get(targetId) ?? 0) + amount);
      } else if (collection === "unknown") {
        // Opposition targets - need to determine collection
        unknownTargets.set(targetId, (unknownTargets.get(targetId) ?? 0) + amount);
      }
    }
  }

  // Resolve unknown targets (opposition research targets) — bulk lookup
  const characterTargetIds = new Set<string>();
  if (unknownTargets.size > 0) {
    const unknownIds = [...unknownTargets.keys()].map((id) => new ObjectId(id));
    const foundChars = await charactersCollection(db)
      .find({ _id: { $in: unknownIds } }, { projection: { _id: 1 } })
      .toArray();
    for (const target of foundChars) characterTargetIds.add(target._id.toString());
    for (const [targetId, amount] of unknownTargets.entries()) {
      if (characterTargetIds.has(targetId)) {
        characterUpdates.set(targetId, (characterUpdates.get(targetId) ?? 0) + amount);
      } else {
        nppUpdates.set(targetId, (nppUpdates.get(targetId) ?? 0) + amount);
      }
    }
  }

  // Diminishing returns on the SUMMED positive passive gain, so media + travel
  // + primary bonus together have an equilibrium below the cap instead of
  // out-running the bounded 2.0/turn decay forever. Negative nets (opposition
  // research) pass through untouched — an attack should not weaken near the
  // cap. Needs each target's current favorability, fetched in one round trip
  // per collection. See `diminishPassiveFavorabilityGain`.
  const applyDiminishing = async (
    collection: "characters" | "npps",
    updates: Map<string, number>
  ): Promise<Map<string, number>> => {
    const positives = [...updates.entries()].filter(([, amt]) => amt > 0);
    if (positives.length === 0) return updates;
    const docs = await db
      .collection<{ _id: ObjectId; favorability?: number }>(collection)
      .find(
        { _id: { $in: positives.map(([id]) => new ObjectId(id)) } },
        { projection: { favorability: 1 } }
      )
      .toArray();
    const favById = new Map(docs.map((d) => [d._id.toString(), d.favorability ?? 50]));
    const out = new Map(updates);
    for (const [id, amt] of positives) {
      out.set(id, diminishPassiveFavorabilityGain(amt, favById.get(id) ?? 50));
    }
    return out;
  };

  const characterUpdatesFinal = await applyDiminishing("characters", characterUpdates);
  const nppUpdatesFinal = await applyDiminishing("npps", nppUpdates);

  // A bulk result identifies the matched targets only when every operation matched.
  function auditResearchBatch(
    type: "character" | "npp",
    updates: Map<string, number>,
    matchedCount: number
  ) {
    const entries: ActionAuditInput[] = [];
    for (const { campaign, targetId, ...effect } of oppositionResearch) {
      const id = targetId.toHexString();
      const targetType = characterTargetIds.has(id) ? "character" : "npp";
      const requestedFavorabilityDelta = updates.get(id);
      if (targetType !== type || requestedFavorabilityDelta === undefined) continue;
      entries.push({
        source: "turn",
        action: "campaign.oppositionResearch",
        category: "election",
        turn,
        subject: { type: "campaign", id: campaign._id },
        counterparty: { type, id: targetId },
        refs: { electionId: campaign.electionId },
        outcome: matchedCount === updates.size ? "ok" : "error",
        ...(matchedCount === updates.size
          ? {}
          : { reason: "favorability batch had unmatched targets" }),
        meta: { ...effect, requestedFavorabilityDelta },
      });
    }
    if (entries.length > 0) recordAuditBulk(entries);
  }

  // Build bulkWrite operations
  if (characterUpdatesFinal.size > 0) {
    const charOps = [...characterUpdatesFinal.entries()].map(([targetId, amount]) => ({
      updateOne: {
        filter: { _id: new ObjectId(targetId) },
        update: buildClampedFavorabilityUpdate(amount),
      },
    }));
    const result = await charactersCollection(db).bulkWrite(charOps);
    auditResearchBatch("character", characterUpdatesFinal, result.matchedCount);
  }

  if (nppUpdatesFinal.size > 0) {
    const nppOps = [...nppUpdatesFinal.entries()].map(([targetId, amount]) => ({
      updateOne: {
        filter: { _id: new ObjectId(targetId) },
        update: buildClampedFavorabilityUpdate(amount),
      },
    }));
    const result = await nppsCollection<Document>(db).bulkWrite(nppOps);
    auditResearchBatch("npp", nppUpdatesFinal, result.matchedCount);
  }
}

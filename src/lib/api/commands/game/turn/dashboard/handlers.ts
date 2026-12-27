import { loadNationalGdpPerCapita } from "@/lib/campaigns/nationalGdpBasis";
import { loadCampaignPriceLevel } from "@/lib/campaigns/campaignCurrency";
import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getGameTime, type GameTimeContext } from "@/lib/time/gameTime";
import { isPrimaryEnded } from "@/lib/elections/phases";
import { calculateFullFundDistribution, type FundDistribution } from "@/lib/utils/fundGeneration";
import {
  getCampaignActionCost,
  getAdvertiseActionCost,
  getDonorActionCost,
  REST_ACTION_COST,
  getPollActionCost,
} from "@/lib/actions";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { getTotalPersonalLiquidWealth } from "@/lib/currency/characterFunds";
import { FAVORABILITY_NATURAL_DECAY_THRESHOLD } from "@shared/constants/formulas";
import { resolveOfficeActionBonusForType } from "@/lib/actions/officeBonusRegistry";
import { unionContributionIncomePerTurn } from "@/lib/unions/unionContributionIncome";
import {
  projectFavorabilityDecay,
  projectInfamyDecay,
  projectInfluenceDecay,
} from "@/lib/utils/decayProjections";
import type { Character } from "@/lib/db/types/character";
import type { PortfolioHistory } from "@/lib/db/types/portfolioHistory";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import type { Document } from "mongodb";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { portfolioHistoryCollection } from "@/lib/db/repositories/portfolioHistory";
import { nextScheduledTurnAfter, resolveTurnCronMinute } from "@/lib/cron/turnCronMinute";

const MIN_BASE_ACTIONS_PER_TURN = 4;

// GET /api/game/turn/dashboard — Returns aggregated character stats, action costs, fund projections, and nearest election for the status bar.
// Auth: requireBasicAuth
// Errors: 401, 404
/**
 * GET /api/game/turn/dashboard
 *
 * Returns all data the StatusBar / Turn Dashboard widget needs in a single call:
 * - Character stats (actions, funds, politicalInfluence, favorability, infamy)
 * - Action cost tiers for each action type at current stat levels
 * - Projected fund income per turn (base + donor + office - taxes)
 * - Decay projections for next turn
 * - Nearest upcoming/active election with countdown info
 * - Game state (turn, date, next turn timer)
 */
async function handleGET() {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const db = await getDb();

    const [gameState, character, forexEnabled] = await Promise.all([
      gameStateCollection(db).findOne(
        { _id: "current" },
        {
          projection: {
            _id: 1,
            currentTurn: 1,
            currentYear: 1,
            isActive: 1,
            fastMode: 1,
            pausedAt: 1,
            preset: 1,
          },
        }
      ),
      charactersCollection(db).findOne({ userId: new ObjectId(authUser.userId) }),
      isForexEnabled(),
    ]);
    const forexRates: Record<string, number> | undefined = forexEnabled
      ? Object.fromEntries(
          (await exchangeRatesCollection(db).find({}).toArray()).map((r) => [
            r.currencyCode,
            r.rate,
          ])
        )
      : undefined;

    if (!gameState) {
      return errorResponse(404, "Game state not initialized");
    }

    // Next scheduled fire from the shared schedule helper, so the countdown
    // matches the cron a world on TURN_CRON_MINUTE=30 actually runs.
    const now = new Date();
    const nextCron = nextScheduledTurnAfter(now, resolveTurnCronMinute(), gameState.fastMode);

    // If no character, return minimal game state
    if (!character) {
      return NextResponse.json({
        forexEnabled,
        gameState: {
          currentTurn: gameState.currentTurn,
          currentYear: gameState.currentYear,
          isActive: gameState.isActive,
          nextScheduledTurn: gameState.isActive ? nextCron.toISOString() : null,
          pausedAt: gameState.pausedAt ?? null,
        },
        character: null,
      });
    }

    // Fetch config, home state, party data, nearest election, corp, and portfolio in parallel
    const [
      config,
      homeState,
      party,
      statePartyOrg,
      nearestElection,
      corpDoc,
      portfolioSnapshots,
      unionContribution,
    ] = await Promise.all([
      gameConfigCollection(db).findOne({ _id: "default" }),
      statesCollection(db).findOne({ _id: character.homeState, countryId: character.countryId }),
      character.party && Number.isFinite(Number(character.party))
        ? politicalPartiesCollection(db).findOne({
            sequentialId: Number(character.party),
            countryId: character.countryId,
          })
        : null,
      character.party
        ? statePartyOrgCollection(db).findOne({
            stateId: character.homeState,
            partyId: character.party,
          })
        : null,
      // Find the nearest election the player is a candidate in, or the nearest active election
      findNearestElection(db, character, await getGameTime()),
      // hasCorp: is this character the CEO of an active corporation?
      corporationsCollection(db).findOne(
        { ceoId: character._id, ceoVacant: { $ne: true }, imfInstitution: { $ne: true } },
        { projection: { _id: 1 } }
      ),
      // Two most recent snapshots — used to compute portfolioChangePercent
      portfolioHistoryCollection(db)
        .find({ characterId: character._id })
        .sort({ turn: -1 })
        .limit(2)
        .project({ totalValue: 1 })
        .toArray() as Promise<Pick<PortfolioHistory, "_id" | "totalValue">[]>,
      unionContributionIncomePerTurn(db, character._id),
    ]);

    // --- Action cost tiers ---
    const pi = character.politicalInfluence ?? 0;
    const fav = character.favorability ?? 50;
    const donor = character.donorBaseLevel ?? 0;
    const actionCosts = {
      campaign: getCampaignActionCost(pi),
      advertise: getAdvertiseActionCost(fav),
      fundraise: getDonorActionCost(donor, "fundraise"),
      buildDonorBase: getDonorActionCost(donor, "buildDonorBase"),
      poll: getPollActionCost("small"),
      pollLarge: getPollActionCost("large"),
      rest: REST_ACTION_COST,
    };

    // --- Fund income projection ---
    const statePopulation = homeState?.population ?? 1_000_000;
    const stateTaxRate = statePartyOrg?.stateTaxRate ?? 0;
    const nationalTaxRate = party?.nationalTaxRate ?? 0;

    // Income math uses the world's reset preset so historical worlds project in their own denomination; absent preset falls back to modern.
    const fundDistribution: FundDistribution = calculateFullFundDistribution(
      statePopulation,
      donor,
      character.currentOffice,
      stateTaxRate,
      nationalTaxRate,
      homeState?.gdp,
      character.countryId,
      undefined,
      gameState?.preset,
      await loadCampaignPriceLevel(db),
      homeState?.gdp === undefined
        ? undefined
        : await loadNationalGdpPerCapita(db, character.countryId ?? "US")
    );

    // --- Decay projections (what happens next turn) ---
    const influenceProjection = projectInfluenceDecay(
      pi,
      character.politicalInfluenceDecayMultiplier ?? 1
    );
    const favorabilityProjection = projectFavorabilityDecay(fav);
    const infamy = character.infamy ?? 0;
    const infamyProjection = projectInfamyDecay(infamy);

    // --- Office action bonus ---
    const officeActionBonus = resolveOfficeActionBonusForType(
      character.currentOffice?.type,
      config?.officeActionBonus,
      character.countryId
    );
    /*
     * Chair bonus is independent of currentOffice: the role lives on
     * centralBanks.chairCharacterId and stacks with any elected seat.
     */
    const chairBankRow = await centralBanksCollection(db).findOne(
      { chairCharacterId: character._id },
      { projection: { _id: 1 } }
    );
    const chairActionBonus = chairBankRow ? (config?.chairActionBonus ?? 3) : 0;
    const baseActionsPerTurn = Math.max(config?.baseActionsPerTurn ?? 0, MIN_BASE_ACTIONS_PER_TURN);
    // Chamber leadership and Supreme Court AP, as granted at the last refresh.
    const roleActionBonus = character.roleActionBonus ?? 0;

    return NextResponse.json({
      forexEnabled,
      gameState: {
        currentTurn: gameState.currentTurn,
        currentYear: gameState.currentYear,
        isActive: gameState.isActive,
        nextScheduledTurn: gameState.isActive ? nextCron.toISOString() : null,
        pausedAt: gameState.pausedAt ?? null,
      },
      character: {
        name: character.name,
        actions: character.actions,
        // LOCAL home-currency balance (canonical source of truth).
        funds: character.currencyBalances?.campaign ?? character.funds ?? 0,
        cashOnHand: getTotalPersonalLiquidWealth(character, forexEnabled, forexRates),
        politicalInfluence: pi,
        favorability: fav,
        infamy,
        donorBaseLevel: donor,
        currentOffice: character.currentOffice,
        party: character.party,
        nationalInfluence: character.nationalInfluence ?? 0,
        hasCorp: corpDoc !== null,
        portfolioValue: portfolioSnapshots[0]?.totalValue ?? 0,
        portfolioChangePercent:
          portfolioSnapshots.length >= 2 && (portfolioSnapshots[1].totalValue ?? 0) > 0
            ? Math.round(
                (((portfolioSnapshots[0].totalValue ?? 0) - portfolioSnapshots[1].totalValue) /
                  portfolioSnapshots[1].totalValue) *
                  10000
              ) / 100
            : null,
      },
      actionCosts,
      fundIncome: {
        baseGeneration: fundDistribution.baseGeneration,
        donorBaseBonus: fundDistribution.donorBaseBonus,
        officeBonus: fundDistribution.officeBonus,
        unionContribution,
        totalGeneration: fundDistribution.totalGeneration + unionContribution,
        stateTax: fundDistribution.stateTaxAmount,
        nationalTax: fundDistribution.nationalTaxAmount,
        netPerTurn: fundDistribution.characterReceives + unionContribution,
      },
      actionsPerTurn: {
        base: baseActionsPerTurn,
        officeBonus: officeActionBonus,
        chairBonus: chairActionBonus,
        roleBonus: roleActionBonus,
        total: baseActionsPerTurn + officeActionBonus + chairActionBonus + roleActionBonus,
      },
      decayProjections: {
        politicalInfluence: {
          ...influenceProjection,
        },
        favorability: {
          ...favorabilityProjection,
          threshold: FAVORABILITY_NATURAL_DECAY_THRESHOLD,
        },
        infamy: {
          ...infamyProjection,
        },
      },
      nearestElection,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);

/**
 * Find the nearest election relevant to this character.
 * Priority: elections the player is a candidate in, then any active/upcoming election.
 */
async function findNearestElection(
  db: Awaited<ReturnType<typeof getDb>>,
  character: Character,
  gameTime: GameTimeContext
): Promise<{
  id: string;
  electionType: string;
  state: string;
  status: string;
  endTime: string | null;
  primaryEndTime: string | null;
  inPrimary: boolean;
  isCandidate: boolean;
} | null> {
  // Check if the player is a candidate in any active election
  const candidacy = await electionCandidatesCollection<Document>(db).findOne({
    characterId: character._id,
    status: "active",
  });

  if (candidacy) {
    const election = await electionsCollection(db).findOne({
      _id: candidacy.electionId,
      status: { $in: ["upcoming", "active"] },
    });

    if (election) {
      const inPrimary =
        election.status === "active" && !isPrimaryEnded(election, gameTime.currentTurn, gameTime);

      return {
        id: election._id.toString(),
        electionType: election.electionType,
        state: election.state,
        status: election.status,
        endTime: election.endTime ? new Date(election.endTime).toISOString() : null,
        primaryEndTime: election.primaryEndTime
          ? new Date(election.primaryEndTime).toISOString()
          : null,
        inPrimary,
        isCandidate: true,
      };
    }
  }

  // Fallback: nearest active election in the player's home state or nationally
  const election = await electionsCollection(db).findOne(
    {
      status: { $in: ["upcoming", "active"] },
      $or: [{ state: character.homeState }, { state: "National" }],
    },
    { sort: { endTime: 1 } }
  );

  if (!election) return null;

  const inPrimary =
    election.status === "active" && !isPrimaryEnded(election, gameTime.currentTurn, gameTime);

  return {
    id: election._id.toString(),
    electionType: election.electionType,
    state: election.state,
    status: election.status,
    endTime: election.endTime ? new Date(election.endTime).toISOString() : null,
    primaryEndTime: election.primaryEndTime
      ? new Date(election.primaryEndTime).toISOString()
      : null,
    inPrimary,
    isCandidate: false,
  };
}

import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { CAMPAIGN_ACTION_LIMITS, checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { resolveElectionRouteParam } from "@/lib/elections/electionParamResolution";
import { getGameTime } from "@/lib/time/gameTime";
import { getHomeCurrency, loadCharacterFxRate } from "@/lib/currency/characterFunds";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import {
  RACE_RALLY_ACTION_COST,
  RACE_RALLY_FAV_BUMP,
  RACE_RALLY_FUNDS_COST,
  RALLY_SPREAD_TURNS,
  SUPPORT_RALLY_FULL_VALUE,
} from "@/lib/elections/engine/electionFormulaFactors";
import { buildRallyAccrualEntry } from "@/lib/elections/campaigns/supportAccrual";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/elections/[id]/rally
 * Hold a direct campaign rally in any active election (primary or general,
 * down-ballot or national). Throttled to once per turn per candidacy.
 * Spends personal actions + campaign funds, adds immediate Support momentum,
 * queues a 4-turn Support drip, and grants a modest favorability lift.
 * Auth: requireAuthWithCharacter (active non-suspended candidate in this race)
 * Errors: 400, 401, 403, 404, 409, 429
 */
export async function POST(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const limit = checkRateLimit(
      `election:${auth.user.userId}`,
      CAMPAIGN_ACTION_LIMITS.maxRequests,
      CAMPAIGN_ACTION_LIMITS.windowMs
    );
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const { id: electionId } = await params;
    const db = await getDb();
    const resolved = await resolveElectionRouteParam(db, electionId);
    if (!resolved.ok) {
      return resolved.reason === "invalid_id"
        ? errorResponse(400, "Invalid election ID")
        : errorResponse(404, "Election not found");
    }

    const election = resolved.election;
    if (election.status !== "active") {
      return errorResponse(400, "Rallies can only be held in an active election");
    }

    const gameTime = await getGameTime();
    const currentTurn = gameTime.currentTurn;
    const character = auth.user.character;

    const candidates = electionCandidatesCollection(db);
    const candidate = await candidates.findOne({
      electionId: election._id,
      characterId: character._id,
      status: "active",
    });
    if (!candidate) {
      return errorResponse(403, "You are not an active candidate in this election");
    }
    if (candidate.campaignSuspended) {
      return errorResponse(400, "Suspended campaigns cannot hold rallies");
    }
    if (typeof candidate.lastRallyTurn === "number" && candidate.lastRallyTurn >= currentTurn) {
      return errorResponse(409, "You already held a rally for this race this turn");
    }

    const characters = charactersCollection(db);
    const freshChar = await characters.findOne(
      { _id: character._id },
      { projection: { actions: 1, funds: 1, favorability: 1, currencyBalances: 1, countryId: 1 } }
    );
    if (!freshChar) {
      return errorResponse(404, "Character not found");
    }

    const forexEnabled = await isForexEnabled();
    const { rate: homeFxRate } = forexEnabled
      ? await loadCharacterFxRate(db, getHomeCurrency(freshChar))
      : { rate: 1 };
    const costFundsLocal = Math.round(
      forexEnabled ? RACE_RALLY_FUNDS_COST * homeFxRate : RACE_RALLY_FUNDS_COST
    );
    const campaignFundsField = forexEnabled ? "currencyBalances.campaign" : "funds";
    const availableFunds = forexEnabled
      ? (freshChar.currencyBalances?.campaign ?? freshChar.funds ?? 0)
      : (freshChar.funds ?? 0);

    if ((freshChar.actions ?? 0) < RACE_RALLY_ACTION_COST) {
      return errorResponse(
        400,
        `Not enough actions. Holding a rally costs ${RACE_RALLY_ACTION_COST} actions.`
      );
    }
    if (availableFunds < costFundsLocal) {
      return errorResponse(
        400,
        `Not enough campaign funds. Holding a rally costs $${costFundsLocal.toLocaleString("en-US")}.`
      );
    }

    const { immediateBump, entry } = buildRallyAccrualEntry(SUPPORT_RALLY_FULL_VALUE);

    // Atomically claim the once-per-turn rally slot first so concurrent clicks
    // cannot double-charge or double-boost.
    const claimedCandidate = await candidates.findOneAndUpdate(
      {
        _id: candidate._id,
        status: "active",
        campaignSuspended: { $ne: true },
        $or: [{ lastRallyTurn: { $exists: false } }, { lastRallyTurn: { $lt: currentTurn } }],
      },
      [
        {
          $set: {
            lastRallyTurn: currentTurn,
            support: {
              $min: [100, { $max: [0, { $add: [{ $ifNull: ["$support", 50] }, immediateBump] }] }],
            },
            supportAccrual: {
              $concatArrays: [{ $ifNull: ["$supportAccrual", []] }, [entry]],
            },
          },
        },
      ],
      { returnDocument: "after" }
    );

    if (!claimedCandidate) {
      return errorResponse(409, "You already held a rally for this race this turn");
    }

    // Debit actions + funds and grant modest favorability lift. If the atomic
    // debit fails (concurrent spend), roll back the rally claim cleanly.
    const charFilter: Record<string, unknown> = {
      _id: character._id,
      actions: { $gte: RACE_RALLY_ACTION_COST },
      [campaignFundsField]: { $gte: costFundsLocal },
    };
    const nextFav = Math.min(100, (freshChar.favorability ?? 50) + RACE_RALLY_FAV_BUMP);
    const debitedChar = await characters.findOneAndUpdate(
      charFilter,
      {
        $inc: {
          actions: -RACE_RALLY_ACTION_COST,
          [campaignFundsField]: -costFundsLocal,
        },
        $set: { favorability: nextFav },
      },
      {
        returnDocument: "after",
        projection: { actions: 1, funds: 1, currencyBalances: 1, favorability: 1 },
      }
    );

    if (!debitedChar) {
      // Revert the candidate rally claim because the player no longer had funds/actions.
      await candidates.updateOne({ _id: candidate._id }, [
        {
          $set: {
            support: {
              $min: [100, { $max: [0, { $add: [{ $ifNull: ["$support", 50] }, -immediateBump] }] }],
            },
            lastRallyTurn: candidate.lastRallyTurn ?? null,
          },
        },
      ]);
      return errorResponse(400, "Not enough actions or campaign funds to hold a rally");
    }

    const remainingFunds = forexEnabled
      ? (debitedChar.currencyBalances?.campaign ?? debitedChar.funds ?? 0)
      : (debitedChar.funds ?? 0);
    const dripTotal = SUPPORT_RALLY_FULL_VALUE - immediateBump;

    return NextResponse.json({
      success: true,
      support: claimedCandidate.support ?? 50,
      immediateBump,
      dripTotal,
      dripTurns: RALLY_SPREAD_TURNS,
      favorability: debitedChar.favorability ?? nextFav,
      remainingActions: debitedChar.actions ?? 0,
      remainingFunds,
      lastRallyTurn: currentTurn,
      message: `Rally held: +${immediateBump} Support now (+${dripTotal} over ${RALLY_SPREAD_TURNS} turns) and +${RACE_RALLY_FAV_BUMP} favorability.`,
    });
  } catch (error) {
    return handleRouteError(error, "Hold race rally");
  }
}

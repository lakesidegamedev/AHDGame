import { NextResponse } from "next/server";
import type { Db } from "mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { CAMPAIGN_ACTION_LIMITS, checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { resolveElectionRouteParam } from "@/lib/elections/electionParamResolution";
import { getGameTime } from "@/lib/time/gameTime";
import { getHomeCurrency, loadCharacterFxRate } from "@/lib/currency/characterFunds";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { loadCampaignPriceLevel } from "@/lib/campaigns/campaignCurrency";
import { loadNationalGdpPerCapita } from "@/lib/campaigns/nationalGdpBasis";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import {
  RALLY_SPREAD_TURNS,
  SUPPORT_RALLY_FULL_VALUE,
} from "@/lib/elections/engine/electionFormulaFactors";
import { buildRallyAccrualEntry } from "@/lib/elections/campaigns/supportAccrual";
import {
  computeRaceRallyBackfireChance,
  quoteRaceRallyCost,
  RACE_RALLY_BACKFIRE_FAV_PENALTY,
  RACE_RALLY_BACKFIRE_SUPPORT_PENALTY,
  rallyBackfireHeadline,
  rallySuccessHeadline,
} from "@/lib/elections/raceRally";
import { logWireEvent } from "@/lib/wireEvent";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { statesCollection } from "@/lib/db/repositories/states";
import { parseSeatId } from "@/lib/seats/seatId";

async function loadRallyContext(
  db: Db,
  electionId: string,
  characterId: import("mongodb").ObjectId
) {
  const resolved = await resolveElectionRouteParam(db, electionId);
  if (!resolved.ok) {
    return {
      ok: false as const,
      response:
        resolved.reason === "invalid_id"
          ? errorResponse(400, "Invalid election ID")
          : errorResponse(404, "Election not found"),
    };
  }
  const election = resolved.election;
  if (election.status !== "active") {
    return {
      ok: false as const,
      response: errorResponse(400, "Rallies can only be held in an active election"),
    };
  }

  const [gameTime, candidate, freshChar, preset, priceLevel, forexEnabled] = await Promise.all([
    getGameTime(),
    electionCandidatesCollection(db).findOne({
      electionId: election._id,
      characterId,
      status: "active",
    }),
    charactersCollection(db).findOne(
      { _id: characterId },
      {
        projection: {
          name: 1,
          actions: 1,
          funds: 1,
          favorability: 1,
          currencyBalances: 1,
          countryId: 1,
          stats: 1,
          homeState: 1,
        },
      }
    ),
    getGameStatePresetOrDefault(db),
    loadCampaignPriceLevel(db),
    isForexEnabled(),
  ]);

  if (!candidate) {
    return {
      ok: false as const,
      response: errorResponse(403, "You are not an active candidate in this election"),
    };
  }
  if (!freshChar) {
    return { ok: false as const, response: errorResponse(404, "Character not found") };
  }

  const countryId = election.countryId ?? "US";
  const regionId =
    (election.seatId ? parseSeatId(election.seatId).localRegionId : null) ??
    election.state ??
    freshChar.homeState ??
    null;
  const [stateDoc, fx, nationalGdpPerCapita] = await Promise.all([
    regionId
      ? statesCollection(db).findOne(
          { _id: regionId, countryId },
          { projection: { name: 1, gdp: 1, population: 1 } }
        )
      : Promise.resolve(null),
    forexEnabled
      ? loadCharacterFxRate(db, getHomeCurrency(freshChar, preset))
      : Promise.resolve({ rate: 1 }),
    loadNationalGdpPerCapita(db, countryId),
  ]);

  const support = typeof candidate.support === "number" ? candidate.support : 50;
  const cost = quoteRaceRallyCost({
    support,
    stateGdpMillions: stateDoc?.gdp ?? null,
    statePopulation: stateDoc?.population ?? null,
    countryId,
    preset,
    priceLevel,
    nationalGdpPerCapita: stateDoc?.gdp != null ? nationalGdpPerCapita : undefined,
    fxRate: fx.rate,
  });
  const risk = computeRaceRallyBackfireChance({
    stats: freshChar.stats,
    currentTurn: gameTime.currentTurn,
    lastRallyTurn: candidate.lastRallyTurn,
    rallyStreak: candidate.rallyStreak,
  });

  return {
    ok: true as const,
    election,
    candidate,
    freshChar,
    gameTime,
    forexEnabled,
    preset,
    regionLabel: stateDoc?.name ?? regionId ?? election.countryId ?? "the race",
    cost,
    risk,
  };
}

/**
 * GET /api/elections/[id]/campaigns?rallyQuote=1
 * Returns the authenticated candidate's live scaled rally cost and backfire risk.
 */
export async function handleGetRallyQuote(db: Db, electionId: string) {
  const auth = await requireAuthWithCharacter();
  if (!auth.ok) return auth.response;

  const ctx = await loadRallyContext(db, electionId, auth.user.character._id);
  if (!ctx.ok) return ctx.response;

  const alreadyRalliedThisTurn =
    typeof ctx.candidate.lastRallyTurn === "number" &&
    ctx.candidate.lastRallyTurn >= ctx.gameTime.currentTurn;
  const support = typeof ctx.candidate.support === "number" ? ctx.candidate.support : 50;
  const pendingSupportDrip = Array.isArray(ctx.candidate.supportAccrual)
    ? Math.round(
        ctx.candidate.supportAccrual.reduce(
          (sum, entry) =>
            sum +
            (Number.isFinite(entry.amountPerTurn) && Number.isFinite(entry.turnsRemaining)
              ? entry.amountPerTurn * Math.max(0, entry.turnsRemaining)
              : 0),
          0
        ) * 10
      ) / 10
    : 0;

  return NextResponse.json({
    rallyQuote: {
      actionCost: ctx.cost.actionCost,
      fundsCostLocal: ctx.cost.fundsCostLocal,
      currencyCode: getHomeCurrency(ctx.freshChar, ctx.preset),
      backfireChancePct: ctx.risk.backfireChancePct,
      fatigueStreak: ctx.risk.effectiveStreak,
      alreadyRalliedThisTurn,
      regionLabel: ctx.regionLabel,
      support,
      pendingSupportDrip,
    },
  });
}

/**
 * POST /api/elections/[id]/campaigns (with { action: "rally" })
 * Holds a direct campaign rally with state-scaled cost, charisma/debate/energy
 * + fatigue-driven backfire chance, and media wire reporting on backfires.
 */
export async function handlePostRaceRally(
  request: Request,
  db: Db,
  electionId: string,
  rng: () => number = Math.random
) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const limit = checkRateLimit(
      `election:${auth.user.userId}`,
      CAMPAIGN_ACTION_LIMITS.maxRequests,
      CAMPAIGN_ACTION_LIMITS.windowMs
    );
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const body = await request.json().catch(() => ({}));
    if (body?.action !== "rally") {
      return errorResponse(400, "Unsupported campaign action");
    }

    const ctx = await loadRallyContext(db, electionId, auth.user.character._id);
    if (!ctx.ok) return ctx.response;

    const { election, candidate, freshChar, gameTime, forexEnabled, regionLabel, cost, risk } = ctx;
    const currentTurn = gameTime.currentTurn;

    if (candidate.campaignSuspended) {
      return errorResponse(400, "Suspended campaigns cannot hold rallies");
    }
    if (typeof candidate.lastRallyTurn === "number" && candidate.lastRallyTurn >= currentTurn) {
      return errorResponse(409, "You already held a rally for this race this turn");
    }

    const campaignFundsField = forexEnabled ? "currencyBalances.campaign" : "funds";
    const availableFunds = forexEnabled
      ? (freshChar.currencyBalances?.campaign ?? freshChar.funds ?? 0)
      : (freshChar.funds ?? 0);

    if ((freshChar.actions ?? 0) < cost.actionCost) {
      return errorResponse(
        400,
        `Not enough actions. Holding a rally costs ${cost.actionCost} actions.`
      );
    }
    if (availableFunds < cost.fundsCostLocal) {
      return errorResponse(
        400,
        `Not enough campaign funds. Holding a rally here costs $${cost.fundsCostLocal.toLocaleString("en-US")}.`
      );
    }

    const backfired = rng() < risk.backfireChance;
    const { immediateBump, entry } = buildRallyAccrualEntry(SUPPORT_RALLY_FULL_VALUE);
    const supportDelta = backfired ? -RACE_RALLY_BACKFIRE_SUPPORT_PENALTY : immediateBump;

    const candidates = electionCandidatesCollection(db);
    const candidateUpdate = backfired
      ? [
          {
            $set: {
              lastRallyTurn: currentTurn,
              rallyStreak: risk.nextStreak,
              support: {
                $min: [100, { $max: [0, { $add: [{ $ifNull: ["$support", 50] }, supportDelta] }] }],
              },
            },
          },
        ]
      : [
          {
            $set: {
              lastRallyTurn: currentTurn,
              rallyStreak: risk.nextStreak,
              support: {
                $min: [100, { $max: [0, { $add: [{ $ifNull: ["$support", 50] }, supportDelta] }] }],
              },
              supportAccrual: {
                $concatArrays: [{ $ifNull: ["$supportAccrual", []] }, [entry]],
              },
            },
          },
        ];

    const claimedCandidate = await candidates.findOneAndUpdate(
      {
        _id: candidate._id,
        status: "active",
        campaignSuspended: { $ne: true },
        $or: [{ lastRallyTurn: { $exists: false } }, { lastRallyTurn: { $lt: currentTurn } }],
      },
      candidateUpdate,
      { returnDocument: "after" }
    );
    if (!claimedCandidate) {
      return errorResponse(409, "You already held a rally for this race this turn");
    }

    const characters = charactersCollection(db);
    const charFilter: Record<string, unknown> = {
      _id: freshChar._id,
      actions: { $gte: cost.actionCost },
      [campaignFundsField]: { $gte: cost.fundsCostLocal },
    };
    const nextFav = backfired
      ? Math.max(0, (freshChar.favorability ?? 50) - RACE_RALLY_BACKFIRE_FAV_PENALTY)
      : (freshChar.favorability ?? 50);

    const charUpdate: Record<string, unknown> = {
      $inc: {
        actions: -cost.actionCost,
        [campaignFundsField]: -cost.fundsCostLocal,
      },
    };
    if (backfired) {
      charUpdate.$set = { favorability: nextFav };
    }

    const debitedChar = await characters.findOneAndUpdate(charFilter, charUpdate, {
      returnDocument: "after",
      projection: { actions: 1, funds: 1, currencyBalances: 1, favorability: 1 },
    });

    if (!debitedChar) {
      await candidates.updateOne({ _id: candidate._id }, [
        {
          $set: {
            support: {
              $min: [100, { $max: [0, { $add: [{ $ifNull: ["$support", 50] }, -supportDelta] }] }],
            },
            lastRallyTurn: candidate.lastRallyTurn ?? null,
            rallyStreak: candidate.rallyStreak ?? 0,
          },
        },
      ]);
      return errorResponse(400, "Not enough actions or campaign funds to hold a rally");
    }

    const charName = freshChar.name ?? candidate.characterName ?? "A candidate";
    const headline = backfired
      ? rallyBackfireHeadline(charName, regionLabel, risk.effectiveStreak)
      : rallySuccessHeadline(charName, regionLabel);
    void logWireEvent("campaign_rally", headline, {
      electionId: election._id.toString(),
      href: `/elections/${election._id.toString()}`,
    });

    const remainingFunds = forexEnabled
      ? (debitedChar.currencyBalances?.campaign ?? debitedChar.funds ?? 0)
      : (debitedChar.funds ?? 0);
    const dripTotal = backfired ? 0 : SUPPORT_RALLY_FULL_VALUE - immediateBump;

    return NextResponse.json({
      success: true,
      backfired,
      backfireChancePct: risk.backfireChancePct,
      support: claimedCandidate.support ?? 50,
      supportDelta,
      dripTotal,
      dripTurns: backfired ? 0 : RALLY_SPREAD_TURNS,
      favorability: debitedChar.favorability ?? nextFav,
      remainingActions: debitedChar.actions ?? 0,
      remainingFunds,
      lastRallyTurn: currentTurn,
      headline,
      message: backfired
        ? `Rally backfired (${risk.backfireChancePct}% risk): ${supportDelta} Campaign Support, -${RACE_RALLY_BACKFIRE_FAV_PENALTY} favorability. Media picked up the stumble.`
        : `Rally succeeded: +${immediateBump} Campaign Support now (+${dripTotal} over ${RALLY_SPREAD_TURNS} turns).`,
    });
  } catch (error) {
    return handleRouteError(error, { route: "POST /api/elections/[id]/campaigns" });
  }
}

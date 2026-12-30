import { NextResponse } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { HEX_OBJECT_ID_REGEX } from "@/lib/utils/objectIdHex";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { CAMPAIGN_ACTION_LIMITS, checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { resolveElectionRouteParam } from "@/lib/elections/electionParamResolution";
import { isPrimaryEnded } from "@/lib/elections/phases";
import { getGameTime } from "@/lib/time/gameTime";
import { getElectoralVoteUnits } from "@/lib/constants/states";
import { randomUUID } from "node:crypto";
import { applyStateAttackSpend } from "@/lib/elections/stateAttackSpend";
import { getOpsBranchMagnitude } from "@/lib/campaigns/upgradeCosts";
import { loadCampaignFxRate } from "@/lib/currency/campaignFxRate";
import { liveActionFilter } from "@/lib/elections/primaryStateActions";
import { emitStateAttackWire } from "@/lib/elections/raceWireEmit";
import {
  PRIMARY_LOCAL_ATTACK_COST_ACTIONS,
  PRIMARY_LOCAL_ATTACK_COST_FUNDS,
  PRIMARY_LOCAL_ATTACK_FAV_POINTS,
  PRIMARY_STATE_ATTACK_DURATION_TURNS,
  PRIMARY_VOTE_SUPPRESSION_COST_ACTIONS,
  PRIMARY_VOTE_SUPPRESSION_COST_FUNDS,
  PRIMARY_VOTE_SUPPRESSION_PCT,
} from "@/lib/elections/engine/constants";
import type { Campaign } from "@/lib/db/types/campaign";
import type { Character } from "@/lib/db/types/character";
import type { ElectionCandidate } from "@/lib/db/types/election";
import type { GameState } from "@/lib/db/types/gameState";
import type { PrimaryStateAction, PrimaryStateActionKind } from "@/lib/db/types/primaryStateAction";
import type { State } from "@/lib/db/types/state";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { primaryStateActionsCollection } from "@/lib/db/repositories/primaryStateActions";

/**
 * What each kind costs and does, so the gate, the debit and the stored row all
 * read one table instead of three scattered constants.
 *
 * `costFunds` is anchor-denominated and converted into the campaign's own
 * currency below, exactly as the Presence build route does.
 */
const ATTACK_TERMS: Record<
  PrimaryStateActionKind,
  { costFunds: number; costActions: number; magnitude: number; shielded: boolean }
> = {
  localFavorability: {
    costFunds: PRIMARY_LOCAL_ATTACK_COST_FUNDS,
    costActions: PRIMARY_LOCAL_ATTACK_COST_ACTIONS,
    magnitude: PRIMARY_LOCAL_ATTACK_FAV_POINTS,
    shielded: true,
  },
  voteSuppression: {
    costFunds: PRIMARY_VOTE_SUPPRESSION_COST_FUNDS,
    costActions: PRIMARY_VOTE_SUPPRESSION_COST_ACTIONS,
    magnitude: PRIMARY_VOTE_SUPPRESSION_PCT,
    shielded: true,
  },
};

const schema = z.object({
  targetCandidateId: z.string().regex(HEX_OBJECT_ID_REGEX, "Invalid candidate ID format"),
  stateId: z.string().length(2),
  kind: z.enum(["localFavorability", "voteSuppression"]),
});

interface RouteParams {
  params: Promise<{ id: string }>;
}

// POST /api/elections/[id]/state-attack — open a local attack on one rival in
// one state for the rest of its duration. Charges the character's actions and
// the campaign's funds.
// Auth: requireAuthWithCharacter (must be an active candidate in the primary)
// Errors: 400, 401, 403, 404, 409, 429
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    // This one IS an action, so it shares the action budget, unlike the GET.
    const limit = checkRateLimit(
      `election:${auth.user.userId}`,
      CAMPAIGN_ACTION_LIMITS.maxRequests,
      CAMPAIGN_ACTION_LIMITS.windowMs
    );
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { targetCandidateId, stateId, kind } = parsed.data;
    const terms = ATTACK_TERMS[kind];

    const { id: electionParam } = await params;
    const db = await getDb();

    const gameState = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { preset: 1 } }
    );
    const validStates = new Set(getElectoralVoteUnits(gameState?.preset).map((u) => u.stateId));
    if (!validStates.has(stateId)) {
      return errorResponse(400, "Invalid US state code");
    }

    const resolved = await resolveElectionRouteParam(db, electionParam);
    if (!resolved.ok) {
      return resolved.reason === "invalid_id"
        ? errorResponse(400, "Invalid election ID")
        : errorResponse(404, "Election not found");
    }
    const election = resolved.election;

    if (election.electionType !== "president" || !countryHasFeature("usApi", election.countryId)) {
      return errorResponse(400, "State attacks are only available in US presidential primaries");
    }
    if (election.status !== "active") {
      return errorResponse(400, "Election is not active");
    }

    const gameTime = await getGameTime();
    const currentTurn = gameTime.currentTurn;
    if (isPrimaryEnded(election, currentTurn, gameTime)) {
      return errorResponse(400, "State attacks are only available during the primary phase");
    }

    const character = auth.user.character;

    const actor = await electionCandidatesCollection(db).findOne({
      electionId: election._id,
      characterId: character._id,
      status: "active",
    });
    if (!actor) {
      return errorResponse(403, "You are not an active candidate in this election");
    }
    if (actor._id.toString() === targetCandidateId) {
      return errorResponse(400, "You cannot attack yourself");
    }

    const target = await electionCandidatesCollection(db).findOne({
      _id: new ObjectId(targetCandidateId),
      electionId: election._id,
      status: "active",
    });
    if (!target) {
      return errorResponse(404, "That candidate is not in this race");
    }
    // A primary is intra-party, and the projection an attack feeds is built per
    // party, so an attack across the party line has nowhere to land.
    if (target.party !== actor.party) {
      return errorResponse(400, "You can only attack a rival in your own primary");
    }

    const already = await primaryStateActionsCollection(db).findOne({
      ...liveActionFilter(election._id, currentTurn),
      actorCandidateId: actor._id,
      targetCandidateId: target._id,
      stateId,
      kind,
    });
    if (already) {
      return errorResponse(409, "You already have an attack running on them there");
    }

    const campaign = await campaignsCollection(db).findOne({
      electionId: election._id,
      candidateId: character._id,
    });
    if (!campaign) {
      return errorResponse(403, "You have no campaign in this race");
    }
    // The constant is anchor-denominated and the war chest is in the campaign's
    // own currency, so the price is converted before it is compared, exactly as
    // the Presence build route does.
    const costFundsLocal =
      terms.costFunds * (await loadCampaignFxRate(db, character, gameState?.preset));
    if ((campaign.funds ?? 0) < costFundsLocal) {
      return errorResponse(
        400,
        `Not enough campaign funds. A local attack costs $${Math.round(costFundsLocal).toLocaleString("en-US")}.`
      );
    }
    const freshChar = await charactersCollection(db).findOne(
      { _id: character._id },
      { projection: { actions: 1 } }
    );
    if (!freshChar || freshChar.actions < terms.costActions) {
      return errorResponse(400, `Not enough actions. That costs ${terms.costActions}.`);
    }

    // The target's Rapid Response, stamped onto the row now so a later retune
    // of their tree cannot rewrite an attack already paid for.
    const targetCampaign = await campaignsCollection(db).findOne({
      electionId: election._id,
      candidateId: target.characterId,
    });
    const shieldTree = targetCampaign?.mediaSpendingTree;
    const shieldApplied =
      terms.shielded && shieldTree?.starter && shieldTree.c > 0
        ? getOpsBranchMagnitude("mediaSpending", "c", shieldTree.c)
        : 0;

    // Read before the money moves. Everything after the debit is reporting; a
    // lookup that throws there would 500 on an attack the player has already
    // paid for.
    const stateName =
      (await statesCollection(db).findOne({ _id: stateId }, { projection: { name: 1 } }))?.name ??
      stateId;

    const now = new Date();
    const row: Omit<PrimaryStateAction, "_id"> = {
      electionId: election._id,
      actorCandidateId: actor._id,
      targetCandidateId: target._id,
      targetCharacterId: target.characterId,
      stateId,
      kind,
      magnitude: terms.magnitude,
      shieldApplied,
      appliedTurn: currentTurn,
      expiresTurn: currentTurn + PRIMARY_STATE_ATTACK_DURATION_TURNS,
      createdAt: now,
    };

    // Crash-safe spend: the actions and funds debits are keyed idempotent legs
    // and the attack row a deterministic insert, so a crash between sequential
    // writes reconciles instead of charging for an attack that never landed.
    // `Idempotency-Key` replays the stored outcome without charging again.
    const headerKey = request.headers.get("Idempotency-Key");
    if (headerKey !== null && (headerKey.length === 0 || headerKey.length > 128)) {
      return errorResponse(400, "Invalid Idempotency-Key header");
    }
    try {
      await applyStateAttackSpend(db, {
        characterId: character._id,
        campaignId: campaign._id,
        costActions: terms.costActions,
        costFundsLocal,
        action: row,
        fingerprint: `${actor._id.toHexString()}:${target._id.toHexString()}:${stateId}:${kind}:${currentTurn}`,
        ...(headerKey !== null ? { idempotencyKey: headerKey } : { idempotencyKey: randomUUID() }),
      });
    } catch (error) {
      const message = (error as Error).message;
      if (message === "INSUFFICIENT_RESOURCES") {
        return errorResponse(409, "Your actions or campaign funds changed. Please try again.");
      }
      throw error;
    }

    void emitStateAttackWire(
      election._id,
      kind,
      character.name,
      target.characterName ?? "a rival",
      stateName
    );

    return NextResponse.json({
      success: true,
      message: `Opened on ${target.characterName ?? "your rival"} in ${stateName}. It runs for ${PRIMARY_STATE_ATTACK_DURATION_TURNS} turns.`,
      expiresTurn: row.expiresTurn,
      shieldApplied,
      actionsCost: terms.costActions,
      fundsCost: costFundsLocal,
      electionType: election.electionType,
      phase: "primary",
    });
  } catch (error) {
    return handleRouteError(error, { request, route: "/api/elections/[id]/state-attack" });
  }
}

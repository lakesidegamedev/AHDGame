import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import { parseJsonBody } from "@/lib/api/validate";
import { parentBondPayoffSchema } from "@/lib/api/schemas/corporations";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import {
  corporationQueryFromParamId,
  resolveCorporation,
  requireCeo,
} from "@/lib/api/corporations/resolveQuery";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import {
  acquirerOwnershipPercent,
  HOSTILE_TAKEOVER_OWNERSHIP_THRESHOLD_PERCENT,
} from "@/lib/corporations/corporateOwnership";
import {
  corporationWithReservedHoldings,
  loadReservedCorporatePositions,
} from "@/lib/corporations/reservedCorporateHoldings";
import { executeParentBondPayoff } from "@/lib/corporations/subsidiaries/commands/payoffSubsidiaryBonds";
import { getGameStateCore } from "@/lib/gameState";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/parent-bond-payoff
 * Parent corporation pays off all outstanding bonds of a target subsidiary
 * from parent (or subsidiary-first) liquid capital.
 * Auth: requireBasicAuth (CEO of parent corp only)
 * Errors: 400, 401, 403, 404, 429, 503
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`parent-bond-payoff:${auth.user.userId}`, 5, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const parsed = await parseJsonBody(request, parentBondPayoffSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    return await withAtomicEconomicCommand(await getDb(), async (db) => {
      const pausedGuard = await requireCorporationActionsEnabled(db);
      if (pausedGuard) return pausedGuard;

      const turnGuard = await rejectDuringTurn(db);
      if (turnGuard) return turnGuard;

      const resolvedTarget = await resolveCorporation(db, id);
      if (!resolvedTarget.ok) return resolvedTarget.response;
      const target = resolvedTarget.corporation;

      const parentQuery = corporationQueryFromParamId(parsed.data.parentCorporationId);
      if (!parentQuery) {
        return errorResponse(400, "Invalid parent corporation ID");
      }
      const parent = await corporationsCollection(db).findOne(parentQuery);
      if (!parent) {
        return errorResponse(404, "Parent corporation not found");
      }

      const ceoCheck = requireCeo(parent, auth.user);
      if (ceoCheck) return ceoCheck;

      if (parent._id.equals(target._id)) {
        return errorResponse(400, "A corporation cannot pay off its own bonds via this route");
      }

      if (target.countryOwnerId) {
        return errorResponse(
          400,
          "National corporations cannot have bonds paid off by a parent corporation"
        );
      }

      if (target.imfBailoutActive) {
        return errorResponse(
          400,
          "Target is under IMF restructuring; bonds are managed by the IMF facility"
        );
      }

      const targetReserved = await loadReservedCorporatePositions(db, target._id);
      const pct = acquirerOwnershipPercent(
        parent._id,
        corporationWithReservedHoldings(target, targetReserved)
      );
      if (pct <= HOSTILE_TAKEOVER_OWNERSHIP_THRESHOLD_PERCENT) {
        return errorResponse(
          400,
          `Your corporation must hold more than ${HOSTILE_TAKEOVER_OWNERSHIP_THRESHOLD_PERCENT}% of outstanding shares to pay off bonds (${pct.toFixed(2)}% currently).`
        );
      }

      const gameStateForCure = await getGameStateCore(db);
      const cureTurn = gameStateForCure?.currentTurn ?? 0;
      if (cureTurn <= 0) {
        return errorResponse(
          503,
          "Game state unavailable; parent-bond-payoff cannot be processed."
        );
      }

      const payoff = await executeParentBondPayoff(db, {
        parent,
        target,
        fundingSource: parsed.data.fundingSource ?? "parent",
        turn: cureTurn,
        now: new Date(),
      });

      if (!payoff.ok) {
        return errorResponse(payoff.status, payoff.error);
      }

      return NextResponse.json({
        success: true,
        paid: payoff.paid,
        paidByParent: payoff.paidByParent,
        paidBySubsidiary: payoff.paidBySubsidiary,
        bondsMatured: payoff.bondsMatured,
        parentCorporationId: payoff.parentCorporationId,
        targetCorporationId: payoff.targetCorporationId,
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

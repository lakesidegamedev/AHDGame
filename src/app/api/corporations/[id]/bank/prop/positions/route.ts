import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, notFound, errorResponse, statusResponse } from "@/lib/api/errors";
import {
  resolveCorporation,
  requireCeoOrDirectingParent,
} from "@/lib/api/corporations/resolveQuery";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { isBankPropTradingEnabled } from "@/lib/banking/featureFlag";
import { closePosition, openPosition, quoteForexPosition } from "@/lib/banking/propTrading";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const positionSchema = z.object({
  asset: z.enum(["equity", "bond", "indexUnit", "forex"]),
  ref: z.string().min(1).max(64),
  units: z.number().finite().positive(),
  quoteOnly: z.boolean().optional(),
  maxCost: z.number().finite().nonnegative().optional(),
  minProceeds: z.number().finite().nonnegative().optional(),
});

const closeSchema = positionSchema.extend({ quoteOnly: z.literal(false).optional() });

// POST /api/corporations/[id]/bank/prop/positions — Open a prop-book position (CEO).
// Auth: requireAuth (CEO)
// Errors: 400, 401, 403, 404
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/corporations/[id]/bank/prop/positions:${auth.user.userId}`,
      20,
      60_000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    if (!(await isBankPropTradingEnabled())) {
      throw notFound("Not found");
    }

    const { id } = await params;
    const parsed = await parseJsonBody(request, positionSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const resolved = await resolveCorporation(db, id, { userId: 1, ceoVacant: 1 });
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const ceoAuth = await requireCeoOrDirectingParent(db, corporation, auth.user);
    if (!ceoAuth.ok) return ceoAuth.response;

    if (parsed.data.quoteOnly) {
      const quote = await quoteForexPosition(db, corporation._id, parsed.data);
      return statusResponse(quote.ok ? 200 : 400, quote);
    }

    const result = await openPosition(db, corporation._id, parsed.data);
    if (!result.ok) {
      return errorResponse(400, result.error);
    }

    return NextResponse.json({
      success: true,
      position: result.position,
      cost: result.cost,
      fee: result.fee,
      cashReserves: result.cashReserves,
      propBookMarkValue: result.propBookMarkValue,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

// DELETE /api/corporations/[id]/bank/prop/positions — Close prop-book units (CEO).
// Auth: requireAuth (CEO)
// Errors: 400, 401, 403, 404
export async function DELETE(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/corporations/[id]/bank/prop/positions:${auth.user.userId}`,
      20,
      60_000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    if (!(await isBankPropTradingEnabled())) {
      throw notFound("Not found");
    }

    const { id } = await params;
    const parsed = await parseJsonBody(request, closeSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const resolved = await resolveCorporation(db, id, { userId: 1, ceoVacant: 1 });
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const ceoAuth = await requireCeoOrDirectingParent(db, corporation, auth.user);
    if (!ceoAuth.ok) return ceoAuth.response;

    const result = await closePosition(db, corporation._id, parsed.data);
    if (!result.ok) {
      return errorResponse(400, result.error);
    }

    return NextResponse.json({
      success: true,
      proceeds: result.proceeds,
      fee: result.fee,
      realizedPnl: result.realizedPnl,
      cashReserves: result.cashReserves,
      propBookMarkValue: result.propBookMarkValue,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

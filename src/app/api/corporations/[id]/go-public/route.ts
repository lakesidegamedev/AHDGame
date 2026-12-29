import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { goPublicSchema } from "@/lib/api/schemas/corporations";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { subsidiaryIssuanceBlockReason } from "@/lib/corporations/subsidiaries/issuanceGuard";
import { getGameStateCore } from "@/lib/gameState";
import { goPublic } from "@/lib/corporations/commands/capitalOperations/goPublic";
import { logWireEvent, wireHeadlineCorpIpo } from "@/lib/wireEvent";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { resolvePrimaryUnderwritingOffer } from "@/lib/banking/underwritingOffer";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/go-public
 * Convert a private corporation to public via late IPO.
 * CEO only. Floats `floatPct` % of post-IPO total shares to the public market
 * at the current sharePrice; proceeds flow into corp treasury. A 96-turn cooldown
 * applies after privatization. A first IPO has no cooldown.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/corporations/[id]/go-public:${auth.user.userId}`,
      5,
      60_000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const parsed = await parseJsonBody(request, goPublicSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const corpGuard = await requireCorporationActionsEnabled(db);
    if (corpGuard) return corpGuard;

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const ceoCheck = requireCeo(corporation, auth.user);
    if (ceoCheck) return ceoCheck;

    const subBlock = subsidiaryIssuanceBlockReason(corporation);
    if (subBlock) return errorResponse(403, subBlock);

    const gameState = await getGameStateCore();
    const currentTurn = gameState?.currentTurn ?? 0;
    const underwriting = corporation.primaryUnderwritingMandate
      ? await resolvePrimaryUnderwritingOffer(
          db,
          await loadBankingPolicy(db),
          corporation,
          (resolveCorpLiquidCurrencyCode(corporation) ??
            "USD") as import("@/lib/constants/currencies").CurrencyCode,
          "equity",
          currentTurn
        )
      : null;

    const result = await goPublic({
      db,
      corporation,
      floatPct: parsed.data.floatPct,
      currentTurn,
      superShareMultiplier: parsed.data.superShareMultiplier,
      boardMode: parsed.data.boardMode,
      underwriting: underwriting ?? undefined,
    });

    if (!result.ok) {
      return errorResponse(result.status, result.error);
    }

    logWireEvent("corporation_ipo", wireHeadlineCorpIpo(corporation.name, parsed.data.floatPct), {
      href: `/corporation/${corporation.sequentialId ?? corporation._id}`,
    });

    return NextResponse.json({
      newShares: result.newShares,
      requestedShares: result.requestedShares,
      pendingShares: result.pendingShares,
      proceeds: result.proceeds,
      totalSharesAfter: result.totalSharesAfter,
      ...(result.grossPlacedLocal !== undefined
        ? {
            grossPlacedLocal: result.grossPlacedLocal,
            underwritingFeeLocal: result.underwritingFeeLocal,
            issuerNetLocal: result.issuerNetLocal,
          }
        : {}),
      ...(result.placementNotice ? { placementNotice: result.placementNotice } : {}),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

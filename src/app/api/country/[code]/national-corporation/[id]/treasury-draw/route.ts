// POST /api/country/[code]/national-corporation/[id]/treasury-draw
// The seated CEO draws capital from the people's budget into the corp, up to the
// minister-set per-turn cap. Spec P6g §5.2.
// Auth: requireAuthWithCharacter + seated-CEO check. Errors: 400, 401, 403, 404, 429
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { drawFromTreasury } from "@/lib/nationalization/treasury";
import { snapshotCorporationCurrency } from "@/lib/ledger/balanceSnapshot";
import { computeDrawAllowance } from "@/lib/nationalization/ceoFinance";
import { DEFAULT_TREASURY_DRAW_CAP } from "@/lib/nationalization/constants";
import { corporationQueryFromParamId } from "@/lib/api/corporations/resolveQuery";
import { requireSeatedCeo } from "@/lib/nationalization/ceoRouteGuard";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

const schema = z.object({ amount: z.number().positive() });

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/national-corporation/[id]/treasury-draw:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const idQuery = corporationQueryFromParamId(id);
    if (!idQuery) {
      return errorResponse(400, "Invalid corporation ID");
    }

    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const target = await corporationsCollection(db).findOne(
      { ...idQuery, countryOwnerId: countryId },
      {
        projection: {
          _id: 1,
          countryOwnerId: 1,
          ownershipState: 1,
          ceoVacant: 1,
          ceoId: 1,
          treasuryDrawCap: 1,
          treasuryDrawTurn: 1,
          treasuryDrawnThisTurn: 1,
          liquidCurrencyCode: 1,
        },
      }
    );
    if (!target || !isStateOwned(target)) {
      return errorResponse(404, "National Corporation not found for this country.");
    }
    const ceoGate = requireSeatedCeo(target, auth.user.character._id);
    if (ceoGate) return ceoGate;

    const amount = Math.round(parsed.data.amount);
    const cap = target.treasuryDrawCap ?? DEFAULT_TREASURY_DRAW_CAP;
    const currentTurn = await getCurrentTurn(db);
    const sameTurn = target.treasuryDrawTurn === currentTurn;
    const allowance = computeDrawAllowance({
      cap,
      drawnThisTurn: target.treasuryDrawnThisTurn ?? 0,
      sameTurn,
    });
    if (amount > allowance) {
      return errorResponse(400, `Draw exceeds this turn's remaining allowance (${allowance}).`);
    }

    const now = new Date();
    // The draw is unconditional — it may push the reserve negative (national
    // debt). The per-turn allowance above is the only hard limit; a minister who
    // wants to forbid draws sets treasuryDrawCap to 0.
    const result = await drawFromTreasury(
      db,
      {
        countryId,
        corpId: target._id,
        amountLocal: amount,
        corpCurrency: snapshotCorporationCurrency(target),
        actorId: auth.user.character._id,
      },
      now
    );

    if (!result.ok) return errorResponse(400, result.error);

    return NextResponse.json({
      success: true,
      drawn: result.amount,
      corporationCredit: result.corporationAmount,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

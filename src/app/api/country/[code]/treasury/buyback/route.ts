import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { assertSameOrigin } from "@/lib/api/assertSameOrigin";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  canAuthorizeSovereignBuyback,
  executeSovereignBondBuyback,
  loadSovereignBuybackOverview,
} from "@/lib/bonds/sovereignBuyback";

interface RouteContext {
  params: Promise<{ code: string }>;
}

const buybackBodySchema = z.object({
  bondId: z.string().min(1).max(64),
  units: z.number().int().positive(),
});

function resolveCountryId(code: string): CountryId | null {
  const upper = code.toUpperCase();
  return upper in COUNTRY_CONFIGS ? (upper as CountryId) : null;
}

/**
 * GET /api/country/[code]/treasury/buyback
 * Returns eligible sovereign bond tranches, canonical treasury cash, reserve
 * floor, per-turn retirement headroom, and whether the viewer can execute.
 */
export async function GET(_request: Request, context: RouteContext) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { code } = await context.params;
    const countryId = resolveCountryId(code);
    if (!countryId) return errorResponse(404, "Country not found");

    const db = await getDb();
    const overview = await loadSovereignBuybackOverview(db, countryId, {
      characterId: auth.user.character?._id ?? null,
      isAdmin: auth.user.isAdmin === true,
    });
    if (!overview) return errorResponse(404, "National budget not found");

    return NextResponse.json(overview);
  } catch (error) {
    return handleRouteError(error);
  }
}

/**
 * POST /api/country/[code]/treasury/buyback
 * Retires outstanding sovereign bond units early from canonical Treasury cash,
 * crediting all bondholders proportionally inside an atomic Mongo transaction.
 */
export async function POST(request: Request, context: RouteContext) {
  try {
    const originError = assertSameOrigin(request);
    if (originError) return originError;
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const rl = checkRateLimit(
      `api/country/[code]/treasury/buyback:${auth.user.userId}`,
      20,
      60_000
    );
    if (!rl.ok) return rateLimitResponse(rl.retryAfter);

    const { code } = await context.params;
    const countryId = resolveCountryId(code);
    if (!countryId) return errorResponse(404, "Country not found");

    const parsed = await parseJsonBody(request, buybackBodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const isAdmin = auth.user.isAdmin === true;
    const character = auth.user.character;
    if (!character && !isAdmin) {
      return errorResponse(403, "Character required to authorize Treasury buybacks.");
    }

    const db = await getDb();
    const authorized = await canAuthorizeSovereignBuyback(
      db,
      countryId,
      character?._id ?? null,
      isAdmin
    );
    if (!authorized) {
      return errorResponse(
        403,
        "Only the Finance Minister, Treasury Secretary, or Head of Government may execute sovereign debt buybacks."
      );
    }

    return await withAtomicEconomicCommand(db, async (txDb) => {
      const turnGuard = await rejectDuringTurn(txDb);
      if (turnGuard) return turnGuard;

      const outcome = await executeSovereignBondBuyback(txDb, {
        countryId,
        bondId: parsed.data.bondId,
        units: parsed.data.units,
        actorName: character?.name ?? auth.user.username ?? "Treasury",
        actorCharacterId: character?._id,
        isAdmin,
      });
      if (!outcome.ok) {
        return errorResponse(outcome.status, outcome.error);
      }
      return NextResponse.json({ success: true, receipt: outcome.receipt });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

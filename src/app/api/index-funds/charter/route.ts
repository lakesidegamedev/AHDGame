// POST /api/index-funds/charter - a finance corporation charters a sponsored fund (A5).
// Auth: requireBasicAuth, CEO of the sponsoring corporation
// Errors: 400, 401, 403, 404, 409, 429

import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { corporationQueryFromParamId, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { isOperatingSectorType } from "@/lib/constants/corporations";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { charterFund } from "@/lib/indexFunds/sponsorship/charterFund";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

const schema = z.object({
  sponsorCorporationId: z.string(),
  name: z.string().trim().min(4).max(60),
  tickerSymbol: z.string().trim().min(3).max(8),
  scope: z.enum(["country", "global"]),
  countryId: z.string().optional(),
  kind: z.enum(["broad", "sector"]),
  sectorType: z.string().optional(),
  expenseRatioAnnual: z.number(),
  seedCapitalAnchor: z.number(),
  pickedStocks: z
    .array(
      z.object({
        corporationId: z.string().regex(/^[a-f0-9]{24}$/),
        weightBps: z.number().int().min(1).max(1500),
      })
    )
    .min(1)
    .max(10)
    .optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`fund-charter:${auth.user.userId}`, 5, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const db = await getDb();
    const corpGuard = await requireCorporationActionsEnabled(db);
    if (corpGuard) return corpGuard;

    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const body = parsed.data;

    if (body.countryId && !COUNTRY_CONFIGS[body.countryId as never])
      return errorResponse(400, "Unknown country");
    if (body.sectorType && !isOperatingSectorType(body.sectorType))
      return errorResponse(400, "Unknown industry");

    const query = corporationQueryFromParamId(body.sponsorCorporationId);
    if (!query) return errorResponse(400, "Invalid corporation id");
    const sponsor = await corporationsCollection(db).findOne(query, {
      projection: {
        _id: 1,
        userId: 1,
        ceoId: 1,
        ceoType: 1,
        ceoVacant: 1,
        caretakerCeo: 1,
        countryId: 1,
        liquidCapital: 1,
        liquidCurrencyCode: 1,
        "bankCharter.status": 1,
        "bankCharter.type": 1,
      },
    });
    if (!sponsor) return errorResponse(404, "Corporation not found");

    const ceoCheck = requireCeo(sponsor, auth.user);
    if (ceoCheck) return ceoCheck;

    const result = await charterFund(db, {
      sponsor,
      name: body.name,
      tickerSymbol: body.tickerSymbol,
      scope: body.scope,
      ...(body.countryId ? { countryId: body.countryId as never } : {}),
      kind: body.kind,
      ...(body.sectorType ? { sectorType: body.sectorType as never } : {}),
      expenseRatioAnnual: body.expenseRatioAnnual,
      seedCapitalAnchor: body.seedCapitalAnchor,
      currentTurn: await getCurrentTurn(db),
      pickedStocks: body.pickedStocks,
    });
    if (!result.ok) return errorResponse(result.status, result.error);

    return NextResponse.json({
      success: true,
      fundId: result.fundId.toString(),
      slug: result.slug,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

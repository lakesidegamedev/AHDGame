import { flushServerPosthog } from "@/lib/analytics/serverPosthog";
/**
 * GET   /api/congress/bills/[id] — full bill detail.
 * POST  /api/congress/bills/[id] — bill actions.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { getAuthUser } from "@/lib/auth";
import { resolveBillCountryId } from "@/lib/congress/resolveBillCountryId";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse, statusResponse } from "@/lib/api/errors";
import { checkRateLimit, CONGRESS_LIMITS, rateLimitResponse } from "@/lib/api/rateLimit";
import { logRequest } from "@/lib/api/requestLog";
import { billActionSchema } from "@/lib/api/schemas/congress";
import { getNationalBillDetail } from "@/lib/legislature/queries/nationalBillQueries";
import { performNationalBillAction } from "@/lib/legislature/commands/nationalBillActions";
import type { Bill } from "@/lib/db/types/legislation";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { billsCollection } from "@/lib/db/repositories/bills";

// GET /api/congress/bills/[id] — Returns full detail for a single bill including vote breakdowns.
// Auth: public
// Errors: 400, 404
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return errorResponse(400, "Invalid bill ID");
    }

    const [db, authUser] = await Promise.all([getDb(), getAuthUser().catch(() => null)]);
    const bill = await getNationalBillDetail(db, id, authUser);
    if (!bill) {
      return errorResponse(404, "Bill not found");
    }

    return NextResponse.json(bill);
  } catch (error) {
    return handleRouteError(error);
  }
}

// POST /api/congress/bills/[id] — Perform a national bill action.
// Auth: requireBasicAuth
// Errors: 400, 401, 403, 404, 409, 429
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const start = Date.now();
    const path = new URL(request.url).pathname;
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      logRequest("POST", path, 400, Date.now() - start);
      return errorResponse(400, "Invalid bill ID");
    }

    const auth = await requireBasicAuth();
    if (!auth.ok) {
      logRequest("POST", path, 401, Date.now() - start);
      return auth.response;
    }

    const limit = checkRateLimit(
      `congress:${auth.user.userId}`,
      CONGRESS_LIMITS.maxRequests,
      CONGRESS_LIMITS.windowMs
    );
    if (!limit.ok) {
      logRequest("POST", path, 429, Date.now() - start);
      return rateLimitResponse(limit.retryAfter);
    }

    const db = await getDb();
    const character = await charactersCollection(db).findOne(
      {
        userId: new ObjectId(auth.user.userId),
      },
      {
        projection: {
          _id: 1,
          name: 1,
          party: 1,
          policies: 1,
          actions: 1,
          politicalInfluence: 1,
          stats: 1,
        },
      }
    );
    if (!character) {
      logRequest("POST", path, 400, Date.now() - start);
      return errorResponse(400, "No character");
    }

    const bill = await billsCollection(db).findOne({ _id: new ObjectId(id) });
    if (!bill) {
      logRequest("POST", path, 404, Date.now() - start);
      return errorResponse(404, "Bill not found");
    }

    const parsed = await parseJsonBody(request, billActionSchema);
    if (!parsed.success) {
      logRequest("POST", path, parsed.status, Date.now() - start);
      return errorResponse(parsed.status, parsed.error);
    }

    const countryId = await resolveBillCountryId(db, bill);
    const result = await performNationalBillAction(db, {
      authUser: auth.user,
      character,
      bill,
      countryId,
      input: parsed.data,
    });

    await flushServerPosthog();
    logRequest("POST", path, result.status, Date.now() - start);
    return statusResponse(result.status, result.body);
  } catch (error) {
    return handleRouteError(error);
  }
}

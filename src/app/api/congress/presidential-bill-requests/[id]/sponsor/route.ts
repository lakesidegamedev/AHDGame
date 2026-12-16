import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { proposeBillSchema } from "@/lib/api/schemas/congress";
import { checkRateLimit, CONGRESS_LIMITS, rateLimitResponse } from "@/lib/api/rateLimit";
import { getDb } from "@/lib/mongodb";
import { sponsorPresidentialRequest } from "@/lib/congress/presidentialRequests/service";
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const limit = checkRateLimit(
      `congress:${auth.user.userId}`,
      CONGRESS_LIMITS.maxRequests,
      CONGRESS_LIMITS.windowMs
    );
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid request");
    const parsed = await parseJsonBody(request, proposeBillSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    if (!["house", "senate", "joint"].includes(parsed.data.chamber))
      return errorResponse(400, "Invalid chamber");
    const result = await sponsorPresidentialRequest(
      await getDb(),
      auth.user,
      new ObjectId(id),
      parsed.data
    );
    return NextResponse.json(
      result.status === 201
        ? { id: result.body.billId, message: "Bill proposed; voting is now open." }
        : result.body,
      { status: result.status }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

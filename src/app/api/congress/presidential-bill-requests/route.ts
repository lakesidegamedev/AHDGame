import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { proposeBillSchema } from "@/lib/api/schemas/congress";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getDb } from "@/lib/mongodb";
import { presidentialBillRequestsCollection } from "@/lib/db/repositories/presidentialBillRequests";
import { createPresidentialRequest } from "@/lib/congress/presidentialRequests/service";
import { z } from "zod";

const OPEN_PAGE_SIZE = 30;

export async function GET(request: Request) {
  try {
    const before = new URL(request.url).searchParams.get("before");
    if (before && !ObjectId.isValid(before)) return errorResponse(400, "Invalid request cursor.");
    const db = await getDb();
    const collection = presidentialBillRequestsCollection(db);
    const [open, sponsored] = await Promise.all([
      collection
        .find({ status: "open", ...(before ? { _id: { $lt: new ObjectId(before) } } : {}) })
        .sort({ _id: -1 })
        .limit(OPEN_PAGE_SIZE + 1)
        .toArray(),
      before ? [] : collection.find({ status: "sponsored" }).sort({ _id: -1 }).limit(50).toArray(),
    ]);
    const openPage = open.slice(0, OPEN_PAGE_SIZE);
    const requests = [...openPage, ...sponsored];
    return NextResponse.json({
      nextOpen: open.length > OPEN_PAGE_SIZE ? String(openPage[openPage.length - 1]._id) : null,
      requests: requests.map((r) => ({
        id: String(r._id),
        title: r.title,
        summary: r.summary,
        presidentName: r.presidentName,
        status: r.status,
        billId: r.billId ? String(r.billId) : null,
        sponsorName: r.sponsorName ?? null,
      })),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const limit = checkRateLimit(`presidential-bill-request:${auth.user.userId}`, 10, 60000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const parsed = await parseJsonBody(
      request,
      z.object({ title: z.string().max(200), summary: z.string().max(2000) })
    );
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const validated = proposeBillSchema.safeParse({
      title: parsed.data.title.trim(),
      summary: parsed.data.summary.trim(),
      chamber: "house",
      category: "custom",
      provisions: [],
    });
    if (!validated.success)
      return errorResponse(400, validated.error.issues[0]?.message ?? "Invalid request");
    const result = await createPresidentialRequest(
      await getDb(),
      auth.user,
      validated.data.title.trim(),
      validated.data.summary.trim()
    );
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    return handleRouteError(error);
  }
}

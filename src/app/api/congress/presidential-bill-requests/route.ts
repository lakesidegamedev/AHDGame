import { NextResponse } from "next/server";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { proposeBillSchema } from "@/lib/api/schemas/congress";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getDb } from "@/lib/mongodb";
import { presidentialBillRequestsCollection } from "@/lib/db/repositories/presidentialBillRequests";
import { createPresidentialRequest } from "@/lib/congress/presidentialRequests/service";
import { z } from "zod";

export async function GET() {
  try {
    const db = await getDb();
    const collection = presidentialBillRequestsCollection(db);
    const [open, sponsored] = await Promise.all([
      collection.find({ status: "open" }).sort({ createdAt: -1 }).toArray(),
      collection.find({ status: "sponsored" }).sort({ createdAt: -1 }).limit(50).toArray(),
    ]);
    const requests = [...open, ...sponsored];
    return NextResponse.json({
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

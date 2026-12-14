import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { withNoStore } from "@/lib/api/withNoStore";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { changeMediaWriter, listMediaBylines } from "@/lib/news/mediaBylines";

// GET /api/news/bylines lists the active writer's media companies.
// Auth: requireBasicAuth
// Errors: 401
async function handleGET() {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    return NextResponse.json({
      companies: await listMediaBylines(await getDb(), auth.user.userId),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
export const GET = withNoStore(handleGET);

const changeSchema = z.object({
  action: z.enum(["appoint", "remove"]),
  publisherId: z.string().length(24),
  characterId: z.string().length(24),
});

// POST /api/news/bylines changes a company's writer permissions.
// Auth: requireBasicAuth
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const rate = checkRateLimit(`news:bylines:${auth.user.userId}`, 30, 60000);
    if (!rate.ok) return rateLimitResponse(rate.retryAfter);
    const parsed = await parseJsonBody(request, changeSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    return NextResponse.json({
      companies: await changeMediaWriter(await getDb(), auth.user.userId, parsed.data),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

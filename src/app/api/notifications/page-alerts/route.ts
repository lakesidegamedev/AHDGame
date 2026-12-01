import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { z } from "zod";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { BULK_READ_MAX_IDS } from "@/lib/inbox/bulkRead";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { withNoStore } from "@/lib/api/withNoStore";
import { getDb } from "@/lib/mongodb";
import { clearPageAlerts, loadPageAlerts } from "@/lib/notifications/loadPageAlerts";

export const GET = withNoStore(async () => {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const alerts = await loadPageAlerts(await getDb(), new ObjectId(auth.user.userId));
    return NextResponse.json({ alerts });
  } catch (error) {
    return handleRouteError(error);
  }
});

const clearSchema = z.object({
  page: z.string().startsWith("/").max(512),
  ids: z.array(schemas.objectId).min(1).max(BULK_READ_MAX_IDS),
});

export const PATCH = withNoStore(async (request: Request) => {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const rate = checkRateLimit(`api/notifications:${auth.user.userId}`, 30, 60000);
    if (!rate.ok) return rateLimitResponse(rate.retryAfter);
    const parsed = await parseJsonBody(request, clearSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    await clearPageAlerts(
      await getDb(),
      new ObjectId(auth.user.userId),
      parsed.data.page,
      parsed.data.ids
    );
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

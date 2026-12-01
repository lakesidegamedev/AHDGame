import { ObjectId, type Db } from "mongodb";
import { NextResponse } from "next/server";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { z } from "zod";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { BULK_READ_MAX_IDS } from "@/lib/inbox/bulkRead";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { withNoStore } from "@/lib/api/withNoStore";
import { getDb } from "@/lib/mongodb";
import {
  clearPageAlerts,
  deletePageAlert,
  loadPageAlerts,
} from "@/lib/notifications/loadPageAlerts";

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

const pagePath = z.string().startsWith("/").max(512);
const clearSchema = z.object({
  page: pagePath.optional(),
  ids: z.array(schemas.objectId).min(1).max(BULK_READ_MAX_IDS),
});

const deleteSchema = z.object({ page: pagePath, id: schemas.objectId }).strict();

function pageAlertMutation<T>(
  schema: z.ZodType<T>,
  action: (db: Db, userId: ObjectId, data: T) => Promise<void>
) {
  return withNoStore(async (request: Request) => {
    try {
      const auth = await requireBasicAuth();
      if (!auth.ok) return auth.response;
      const rate = checkRateLimit(`api/notifications:${auth.user.userId}`, 30, 60000);
      if (!rate.ok) return rateLimitResponse(rate.retryAfter);
      const parsed = await parseJsonBody(request, schema);
      if (!parsed.success) return errorResponse(parsed.status, parsed.error);
      await action(await getDb(), new ObjectId(auth.user.userId), parsed.data);
      return NextResponse.json({ success: true });
    } catch (error) {
      return handleRouteError(error);
    }
  });
}

export const PATCH = pageAlertMutation(clearSchema, (db, userId, { page, ids }) =>
  clearPageAlerts(db, userId, page, ids)
);
export const DELETE = pageAlertMutation(deleteSchema, (db, userId, { page, id }) =>
  deletePageAlert(db, userId, page, id)
);

import { withAdminRoute } from "@/lib/api/withAdminAuth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createAdminLog } from "@/lib/adminLog";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

const patchSchema = z.object({
  enabled: z.boolean(),
});

// GET /api/admin/config/line-of-credit — LOC feature flag (player central-bank loans)
// Auth: requireAdmin
// Errors: 403
export const GET = withAdminRoute(async (_auth) => {
  const db = await getDb();
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { lineOfCreditEnabled: 1 } }
  );

  const enabled = config?.lineOfCreditEnabled !== false;

  return NextResponse.json({ enabled });
});

// PATCH /api/admin/config/line-of-credit — Enable or disable player line-of-credit
// Auth: requireAdmin
// Errors: 400, 403
export const PATCH = withAdminRoute(async (auth, request: Request) => {
  const parsed = await parseJsonBody(request, patchSchema);
  if (!parsed.success) {
    return errorResponse(parsed.status, parsed.error);
  }

  const { enabled } = parsed.data;

  const db = await getDb();
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { personalLocClosed: 1 } }
  );
  if (config?.personalLocClosed) {
    return errorResponse(
      409,
      "Personal central bank borrowing is permanently closed. Remaining balances are serviced automatically."
    );
  }
  const result = await gameConfigCollection(db).updateOne(
    { _id: "default", personalLocClosed: { $ne: true } },
    { $set: { lineOfCreditEnabled: enabled } },
    { upsert: !config }
  );
  if (!result.matchedCount && !result.upsertedCount) {
    return errorResponse(
      409,
      "Check the game configuration. A closed credit facility cannot be changed here."
    );
  }

  await createAdminLog({
    category: "system",
    action: enabled ? "line_of_credit_enabled" : "line_of_credit_disabled",
    username: auth.admin.username,
    adminUsername: auth.admin.username,
    details: enabled
      ? "Player line-of-credit (central bank loans) is enabled."
      : "Player line-of-credit (central bank loans) is disabled.",
  });

  return NextResponse.json({ success: true, enabled });
});

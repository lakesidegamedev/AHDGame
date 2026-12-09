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

// GET /api/admin/config/inflation-regime — Toggle switch for Inflation & Hyperinflation V2
// Auth: requireAdmin
// Errors: 403
export const GET = withAdminRoute(async (_auth) => {
  const db = await getDb();
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { inflationRegimeV2Enabled: 1 } }
  );

  return NextResponse.json({
    enabled: config?.inflationRegimeV2Enabled === true,
  });
});

// PATCH /api/admin/config/inflation-regime — Enable or revert to legacy V1 inflation
// Auth: requireAdmin
// Errors: 400, 403
export const PATCH = withAdminRoute(async (auth, request: Request) => {
  const parsed = await parseJsonBody(request, patchSchema);
  if (!parsed.success) {
    return errorResponse(parsed.status, parsed.error);
  }

  const { enabled } = parsed.data;
  const db = await getDb();
  await gameConfigCollection(db).updateOne(
    { _id: "default" },
    { $set: { inflationRegimeV2Enabled: enabled } },
    { upsert: true }
  );

  await createAdminLog({
    category: "system",
    action: enabled ? "inflation_regime_v2_enabled" : "inflation_regime_v2_disabled",
    username: auth.admin.username,
    adminUsername: auth.admin.username,
    details: enabled
      ? "Inflation & Hyperinflation V2 regime enabled (shortages, unanchoring expectations, convex M2/FX)."
      : "Inflation & Hyperinflation V2 regime disabled (reverted to legacy V1 inflation).",
  });

  return NextResponse.json({ success: true, enabled });
});

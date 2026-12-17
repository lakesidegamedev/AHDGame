import { withAdminRoute } from "@/lib/api/withAdminAuth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createAdminLog } from "@/lib/adminLog";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

const patchSchema = z
  .object({
    enabled: z.boolean().optional(),
    consumerExpectationsEnabled: z.boolean().optional(),
  })
  .refine((data) => data.enabled !== undefined || data.consumerExpectationsEnabled !== undefined, {
    message: "Provide enabled and/or consumerExpectationsEnabled",
  });

// GET /api/admin/config/inflation-regime - Toggle switches for Inflation V2 and Consumer Expectations
// Auth: requireAdmin
// Errors: 403
export const GET = withAdminRoute(async (_auth) => {
  const db = await getDb();
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { inflationRegimeV2Enabled: 1, consumerInflationExpectationsEnabled: 1 } }
  );

  return NextResponse.json({
    enabled: config?.inflationRegimeV2Enabled === true,
    consumerExpectationsEnabled: config?.consumerInflationExpectationsEnabled === true,
  });
});

// PATCH /api/admin/config/inflation-regime - Toggle Inflation V2 and/or Consumer Expectations
// Auth: requireAdmin
// Errors: 400, 403
export const PATCH = withAdminRoute(async (auth, request: Request) => {
  const parsed = await parseJsonBody(request, patchSchema);
  if (!parsed.success) {
    return errorResponse(parsed.status, parsed.error);
  }

  const { enabled, consumerExpectationsEnabled } = parsed.data;
  const db = await getDb();
  const updates: {
    inflationRegimeV2Enabled?: boolean;
    consumerInflationExpectationsEnabled?: boolean;
  } = {};
  if (enabled !== undefined) updates.inflationRegimeV2Enabled = enabled;
  if (consumerExpectationsEnabled !== undefined) {
    updates.consumerInflationExpectationsEnabled = consumerExpectationsEnabled;
  }

  await gameConfigCollection(db).updateOne({ _id: "default" }, { $set: updates }, { upsert: true });

  if (enabled !== undefined) {
    await createAdminLog({
      category: "system",
      action: enabled ? "inflation_regime_v2_enabled" : "inflation_regime_v2_disabled",
      username: auth.admin.username,
      adminUsername: auth.admin.username,
      details: enabled
        ? "Inflation & Hyperinflation V2 regime enabled (shortages, unanchoring expectations, convex M2/FX)."
        : "Inflation & Hyperinflation V2 regime disabled (reverted to legacy V1 inflation).",
    });
  }

  if (consumerExpectationsEnabled !== undefined) {
    await createAdminLog({
      category: "system",
      action: consumerExpectationsEnabled
        ? "consumer_inflation_expectations_enabled"
        : "consumer_inflation_expectations_disabled",
      username: auth.admin.username,
      adminUsername: auth.admin.username,
      details: consumerExpectationsEnabled
        ? "Consumer inflation expectations and macro price-instability penalties enabled."
        : "Consumer inflation expectations and macro price-instability penalties disabled.",
    });
  }

  const fresh = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { inflationRegimeV2Enabled: 1, consumerInflationExpectationsEnabled: 1 } }
  );

  return NextResponse.json({
    success: true,
    enabled: enabled ?? fresh?.inflationRegimeV2Enabled === true,
    consumerExpectationsEnabled:
      consumerExpectationsEnabled ?? fresh?.consumerInflationExpectationsEnabled === true,
  });
});

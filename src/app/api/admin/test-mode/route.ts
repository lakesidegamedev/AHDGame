import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createAdminLog } from "@/lib/adminLog";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import { authConfig } from "@/lib/config/auth";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

const patchSchema = z.object({
  enabled: z.boolean(),
});

/** GET — fetch current test mode status (admin only) */
export async function GET() {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const config = await gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          testMode: 1,
          testModeEnabledBy: 1,
          testModeEnabledAt: 1,
        },
      }
    );

    const hasSecret = !!authConfig.testSecret();

    return NextResponse.json({
      enabled: config?.testMode ?? false,
      enabledBy: config?.testModeEnabledBy ?? "",
      enabledAt: config?.testModeEnabledAt ?? "",
      hasSecret,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

/** PATCH — toggle test mode */
export async function PATCH(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, patchSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { enabled } = parsed.data;

    // Require TEST_SECRET env var to enable test mode
    if (enabled && !authConfig.testSecret()) {
      return errorResponse(
        400,
        "Cannot enable test mode: TEST_SECRET environment variable is not set."
      );
    }

    const db = await getDb();
    const now = new Date().toISOString();

    if (enabled) {
      await gameConfigCollection(db).updateOne(
        { _id: "default" },
        {
          $set: {
            testMode: true,
            testModeEnabledBy: auth.admin.username,
            testModeEnabledAt: now,
          },
        },
        { upsert: true }
      );
    } else {
      await gameConfigCollection(db).updateOne(
        { _id: "default" },
        {
          $set: { testMode: false },
          $unset: {
            testModeEnabledBy: "",
            testModeEnabledAt: "",
          },
        }
      );
    }

    await createAdminLog({
      category: "system",
      action: enabled ? "test_mode_enabled" : "test_mode_disabled",
      username: auth.admin.username,
      adminUsername: auth.admin.username,
      details: enabled
        ? "Test mode enabled — registration now requires TEST_SECRET"
        : "Test mode disabled — registration open to all",
    });

    return NextResponse.json({ success: true, enabled });
  } catch (error) {
    return handleRouteError(error);
  }
}

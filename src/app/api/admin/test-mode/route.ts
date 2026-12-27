import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createAdminLog } from "@/lib/adminLog";
import { authConfig } from "@/lib/config/auth";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

const patchSchema = z.object({
  enabled: z.boolean(),
});

/** GET — fetch current test mode or second-profile mode status (admin only) */
export async function GET(request?: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const mode = request ? new URL(request.url).searchParams.get("mode") : null;
    const db = await getDb();

    if (mode === "second-profile") {
      const config = await gameConfigCollection(db).findOne(
        { _id: "default" },
        {
          projection: {
            secondProfileEnabled: 1,
            secondProfileEnabledBy: 1,
            secondProfileEnabledAt: 1,
          },
        }
      );
      return NextResponse.json({
        enabled: config?.secondProfileEnabled === true,
        enabledBy: config?.secondProfileEnabledBy ?? "",
        enabledAt: config?.secondProfileEnabledAt ?? "",
      });
    }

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

/** PATCH — toggle test mode or second-profile mode */
export async function PATCH(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, patchSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { enabled } = parsed.data;
    const mode = new URL(request.url).searchParams.get("mode");
    const db = await getDb();
    const now = new Date().toISOString();

    if (mode === "second-profile") {
      if (enabled) {
        const gameState = await gameStateCollection<{ _id: string; regionMode?: "full" | "rp" }>(
          db
        ).findOne({ _id: "current" }, { projection: { regionMode: 1 } });
        if (gameState?.regionMode === "rp") {
          return errorResponse(
            409,
            "Second profile mode cannot be enabled while RP mode is active."
          );
        }
        await gameConfigCollection(db).updateOne(
          { _id: "default" },
          {
            $set: {
              secondProfileEnabled: true,
              secondProfileEnabledBy: auth.admin.username,
              secondProfileEnabledAt: now,
            },
          },
          { upsert: true }
        );
      } else {
        await gameConfigCollection(db).updateOne(
          { _id: "default" },
          {
            $set: { secondProfileEnabled: false },
            $unset: {
              secondProfileEnabledBy: "",
              secondProfileEnabledAt: "",
            },
          }
        );
      }

      await createAdminLog({
        category: "system",
        action: enabled ? "second_profile_enabled" : "second_profile_disabled",
        username: auth.admin.username,
        adminUsername: auth.admin.username,
        details: enabled
          ? "Second profile mode enabled: players may create a second character in another country"
          : "Second profile mode disabled: accounts are limited to 1 character for new creation",
      });

      return NextResponse.json({ success: true, enabled });
    }

    // Require TEST_SECRET env var to enable test mode
    if (enabled && !authConfig.testSecret()) {
      return errorResponse(
        400,
        "Cannot enable test mode: TEST_SECRET environment variable is not set."
      );
    }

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

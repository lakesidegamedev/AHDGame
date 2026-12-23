import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createAdminLog } from "@/lib/adminLog";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

const patchSchema = z.object({
  enabled: z.boolean(),
});

/** GET - fetch second-profile mode status (admin only). */
export async function GET() {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const db = await getDb();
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
  } catch (error) {
    return handleRouteError(error);
  }
}

/** PATCH - toggle second-profile mode (allows 2 profiles per player in distinct countries). */
export async function PATCH(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, patchSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { enabled } = parsed.data;
    const db = await getDb();
    const now = new Date().toISOString();

    if (enabled) {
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
  } catch (error) {
    return handleRouteError(error);
  }
}

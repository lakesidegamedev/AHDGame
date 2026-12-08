import { withAdminRoute } from "@/lib/api/withAdminAuth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createAdminLog } from "@/lib/adminLog";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

const patchSchema = z.object({
  enabled: z.boolean(),
});

// GET /api/admin/party/first-joiner-chair — Current auto-chair-on-join setting (vacant national chair)
// Auth: requireAdmin
// Errors: 403
export const GET = withAdminRoute(async (_auth) => {
  const db = await getDb();
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { firstJoinerBecomesPartyChair: 1 } }
  );

  // Undefined matches legacy DBs — same behavior as before this toggle existed.
  const enabled = config?.firstJoinerBecomesPartyChair !== false;

  return NextResponse.json({ enabled });
});

// PATCH /api/admin/party/first-joiner-chair — Enable or disable auto-promote to party chair on join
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
    { $set: { firstJoinerBecomesPartyChair: enabled } },
    { upsert: true }
  );

  await createAdminLog({
    category: "system",
    action: enabled ? "first_joiner_party_chair_enabled" : "first_joiner_party_chair_disabled",
    username: auth.admin.username,
    adminUsername: auth.admin.username,
    details: enabled
      ? "Joining a default party with no national chair and no active chair election will assign the joiner as chair."
      : "Joining a party with no national chair will not assign a chair automatically.",
  });

  return NextResponse.json({ success: true, enabled });
});

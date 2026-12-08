import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { withAdminAuth } from "@/lib/api/withAdminAuth";
import { getDb } from "@/lib/mongodb";
import { checkIpFireAndForget } from "@/lib/ip/ipteoh";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { User } from "@/lib/db/types/user";
import { usersCollection } from "@/lib/db/repositories/users";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

// POST /api/admin/ip-backfill — Backfill IP details for users missing them.
// Auth: requireAdmin
// Body: { limit?: number } (default 10, max 50)
// Errors: 403, 503
export const POST = withAdminAuth(async (_auth) => {
  try {
    const db = await getDb();

    // Check if IP detection is enabled
    const config = await gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { ipDetectionEnabled: 1 } }
    );

    if (!config?.ipDetectionEnabled) {
      return errorResponse(503, "IP detection is not enabled. Enable it in admin config first.");
    }

    // Find users without ipDetails, oldest first (they were registered first)
    const users = await usersCollection(db)
      .find({ ipDetails: { $exists: false } })
      .sort({ createdAt: 1 })
      .limit(10)
      .toArray();

    if (users.length === 0) {
      return NextResponse.json({ message: "No users to backfill.", processed: 0 });
    }

    let processed = 0;
    let failed = 0;

    for (const user of users) {
      const ip = user.registrationIp || user.lastKnownIp;
      if (!ip) {
        failed++;
        continue;
      }

      const ipDetails = await checkIpFireAndForget(ip);
      if (ipDetails) {
        await usersCollection(db).updateOne({ _id: user._id }, { $set: { ipDetails } });
        processed++;
      } else {
        failed++;
      }

      // Rate limit: 1 second between requests
      if (users.indexOf(user) < users.length - 1) {
        await new Promise((r) => setTimeout(r, 1_000));
      }
    }

    return NextResponse.json({
      message: `Backfill complete. ${processed} updated, ${failed} failed.`,
      processed,
      failed,
      total: users.length,
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

import { withAdminRoute } from "@/lib/api/withAdminAuth";
import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api/errors";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { parseJsonBody } from "@/lib/api/validate";
import { z } from "zod";
import type { User } from "@/lib/db/types/user";
import { usersCollection } from "@/lib/db/repositories/users";
import { adminLogsCollection } from "@/lib/db/repositories/adminLogs";
import type { Document } from "mongodb";

const schema = z.object({
  userId: z.string().min(1),
});

// POST /api/admin/users/reset-founding-cooldown — Clear the corporation-founding cooldown on a user.
// Auth: requireAdmin
// Errors: 400, 403, 404
//
// The founding cooldown is deliberately per-USER, not per-character: it blocks
// the found -> drain -> abandon -> found rotation, and scoping it to the
// character would let a reroll dodge it. A player who founds a corp and retires
// keeps the cooldown on their new character, so staff need this escape hatch.
//
// Grant sparingly on production: waiving it hands back the exact exploit the
// cooldown exists to prevent. The common legitimate case is a freshly reset
// sandbox, where the 168-turn cooldown outlives the test world.
export const POST = withAdminRoute(async (auth, request: Request) => {
  const parsed = await parseJsonBody(request, schema);
  if (!parsed.success) {
    return errorResponse(parsed.status, parsed.error);
  }

  if (!ObjectId.isValid(parsed.data.userId)) {
    return errorResponse(400, "Invalid user ID");
  }

  const db = await getDb();
  const userId = new ObjectId(parsed.data.userId);
  const user = await usersCollection(db).findOne({ _id: userId });

  if (!user) {
    return errorResponse(404, "User not found");
  }

  if (user.lastCorporationFoundedTurn == null) {
    return NextResponse.json({ message: "No founding cooldown was active" });
  }

  await usersCollection(db).updateOne(
    { _id: userId },
    { $unset: { lastCorporationFoundedTurn: "" } }
  );

  await adminLogsCollection<Document>(db).insertOne({
    category: "system",
    action: "founding_cooldown_reset",
    username: user.username,
    adminUsername: auth.admin.username,
    details: `Cleared corporation-founding cooldown for ${user.username} (was set at turn ${user.lastCorporationFoundedTurn}).`,
    createdAt: new Date(),
  });

  return NextResponse.json({
    success: true,
    message: `Corporation-founding cooldown cleared for ${user.username}`,
  });
});

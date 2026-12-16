import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { z } from "zod";
import type { Achievement } from "@/lib/db/types/achievement";
import { invalidateDefinitionsCache } from "@/lib/achievements/cache";
import { achievementsCollection } from "@/lib/db/repositories/achievements";

const patchSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  icon: z.string().max(10).optional(),
  order: z.number().int().min(0).optional(),
});

interface RouteParams {
  params: Promise<{ id: string }>;
}

// PATCH /api/admin/achievements/[id] — Updates an achievement's name, description, icon, or sort order.
// Auth: requireAdmin
// Errors: 400, 403, 404
export async function PATCH(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return errorResponse(400, "Invalid achievement ID");
    }

    const parsed = await parseJsonBody(request, patchSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const update: Record<string, unknown> = { updatedAt: new Date(), ...parsed.data };

    const result = await achievementsCollection(db).updateOne(
      { _id: new ObjectId(id) },
      { $set: update }
    );

    if (result.matchedCount === 0) {
      return errorResponse(404, "Achievement not found");
    }

    invalidateDefinitionsCache();

    return NextResponse.json({ success: true, message: "Achievement updated." });
  } catch (error) {
    return handleRouteError(error);
  }
}

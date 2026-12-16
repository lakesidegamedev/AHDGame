// DELETE /api/admin/npps/[id]/actions
// Resets an NPP's actionPoints counter to 0 (does not delete action records).
// Auth: requireAdmin
// Errors: 403, 400, 404

import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { schemas } from "@/lib/api/validate";
import { handleRouteError, notFound, errorResponse } from "@/lib/api/errors";
import type { NPP } from "@/lib/db/types/npp";
import { nppsCollection } from "@/lib/db/repositories/npps";

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    if (!schemas.objectId.safeParse(id).success) return errorResponse(400, "Invalid NPP ID");
    const db = await getDb();
    const result = await nppsCollection(db).updateOne(
      { _id: new ObjectId(id) },
      { $set: { actionPoints: 0 } }
    );

    if (result.matchedCount === 0) throw notFound("NPP not found");

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}

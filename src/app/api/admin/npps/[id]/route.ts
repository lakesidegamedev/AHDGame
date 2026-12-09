// DELETE /api/admin/npps/[id]
// Permanently deletes the NPP, their elected office record, and active election candidacy.
// This is an irreversible admin action — use with caution.
// Auth: requireAdmin
// Errors: 403, 404

import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { schemas } from "@/lib/api/validate";
import { handleRouteError, notFound, errorResponse } from "@/lib/api/errors";
import type { NPP } from "@/lib/db/types/npp";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { Document } from "mongodb";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    if (!schemas.objectId.safeParse(id).success) return errorResponse(400, "Invalid NPP ID");

    const db = await getDb();
    const nppId = new ObjectId(id);

    const npp = await nppsCollection(db).findOne({ _id: nppId });
    if (!npp) throw notFound("NPP not found");

    // Hard-delete the NPP document and all direct references.
    // nppInfluence and congress vote records are left in place — they are
    // historical and don't affect live game state.
    await Promise.all([
      nppsCollection<Document>(db).deleteOne({ _id: nppId }),
      electedOfficialsCollection<Document>(db).deleteMany({ nppId }),
      electionCandidatesCollection<Document>(db).deleteMany({ nppId }),
    ]);

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}

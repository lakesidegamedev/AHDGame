import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import type { LegislationType } from "@/lib/db/types/legislation";
import { writeAdminSeedFile, ADMIN_SEED_FILE } from "@/lib/admin/seedFileGenerator";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";

// POST /api/admin/law-types/[id]/remove-permanent — Removes permanent status from a law type and regenerates the admin seed file.
// Auth: requireAdmin
// Errors: 403, 404
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const db = await getDb();

    // Check if law type exists
    const lawType = await legislationTypesCollection(db).findOne({ _id: id });

    if (!lawType) {
      return errorResponse(404, `Law type "${id}" not found`);
    }

    // Set isPermanent to false
    await legislationTypesCollection(db).updateOne(
      { _id: id },
      { $set: { isPermanent: false, updatedAt: new Date() } }
    );

    // Get remaining permanent types from DB
    const permanentTypes = await legislationTypesCollection(db)
      .find({ source: "admin", isPermanent: true })
      .toArray();

    // Regenerate and write the seed file
    await writeAdminSeedFile(permanentTypes);

    return NextResponse.json({
      message: `Law type "${id}" is no longer permanent`,
      permanentCount: permanentTypes.length,
      seedFilePath: ADMIN_SEED_FILE.replace(process.cwd(), "").replace(/^[/\\]/, ""),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { setPoliticalGroupDisbursement } from "@/lib/pacs/commands/groups";

const schema = z.object({ disbursementPct: z.number().finite() });

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid political group id");
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const db = await getDb();
    const result = await setPoliticalGroupDisbursement(
      db,
      auth.user.character,
      new ObjectId(id),
      parsed.data.disbursementPct
    );
    return NextResponse.json({
      success: true,
      disbursementPct: result.disbursementPct,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

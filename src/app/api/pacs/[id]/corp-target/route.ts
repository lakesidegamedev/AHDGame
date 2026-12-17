import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import {
  clearCorporationPoliticalTarget,
  setCorporationPoliticalTarget,
} from "@/lib/pacs/commands/corporation";

const setSchema = z.object({
  corporationId: z.string().min(1),
  mode: z.enum(["fixed", "percent"]),
  amount: z.number().int().positive().optional(),
  percent: z.number().finite().positive().optional(),
});

const clearSchema = z.object({ corporationId: z.string().min(1) });

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid political group id");
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, setSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const db = await getDb();
    const result = await setCorporationPoliticalTarget(
      db,
      auth.user.character,
      new ObjectId(id),
      parsed.data
    );
    return NextResponse.json({
      success: true,
      target: {
        corporationId: result.target.corporationId.toString(),
        groupId: result.target.groupId.toString(),
        mode: result.target.mode,
        amount: result.target.amount,
        percent: result.target.percent,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid political group id");
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, clearSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const db = await getDb();
    const result = await clearCorporationPoliticalTarget(
      db,
      auth.user.character,
      new ObjectId(id),
      parsed.data.corporationId
    );
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return handleRouteError(error);
  }
}

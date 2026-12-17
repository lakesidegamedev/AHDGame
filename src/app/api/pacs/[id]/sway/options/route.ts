import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getSwayOptionsForGroup } from "@/lib/pacs/commands/sway";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid political group id");
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const billId = new URL(request.url).searchParams.get("billId");
    if (!billId) return errorResponse(400, "billId is required");
    const db = await getDb();
    const result = await getSwayOptionsForGroup(db, auth.user.character, new ObjectId(id), billId);
    return NextResponse.json(result);
  } catch (error) {
    return handleRouteError(error);
  }
}

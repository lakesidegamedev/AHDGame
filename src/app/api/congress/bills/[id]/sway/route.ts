import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { listBillSwayOffers } from "@/lib/pacs/commands/sway";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid bill id");
    const viewer = await getAuthUserWithCharacter().catch(() => null);
    const db = await getDb();
    const result = await listBillSwayOffers(db, new ObjectId(id), viewer?.character?._id ?? null);
    return NextResponse.json(result);
  } catch (error) {
    return handleRouteError(error);
  }
}

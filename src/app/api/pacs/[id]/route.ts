import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getPoliticalGroupDetail } from "@/lib/pacs/queries";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid political group id");
    const viewer = await getAuthUserWithCharacter().catch(() => null);
    const db = await getDb();
    const detail = await getPoliticalGroupDetail(
      db,
      new ObjectId(id),
      viewer?.character?._id ?? null
    );
    return NextResponse.json(detail, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}

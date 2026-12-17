import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { findPoliticalGroup } from "@/lib/pacs/access";
import { listOpenBillsForCountry } from "@/lib/pacs/commands/sway";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid political group id");
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const db = await getDb();
    const group = await findPoliticalGroup(db, new ObjectId(id));
    const bills = await listOpenBillsForCountry(db, group.countryId);
    return NextResponse.json({ bills });
  } catch (error) {
    return handleRouteError(error);
  }
}

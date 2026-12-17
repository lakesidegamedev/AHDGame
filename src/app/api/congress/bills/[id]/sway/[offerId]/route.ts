import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { respondToSwayOffer } from "@/lib/pacs/commands/sway";

const schema = z.object({ action: z.enum(["accept", "reject"]) });

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; offerId: string }> }
) {
  try {
    const { id, offerId } = await params;
    if (!ObjectId.isValid(id) || !ObjectId.isValid(offerId)) {
      return errorResponse(400, "Invalid bill or offer id");
    }
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const db = await getDb();
    const result = await respondToSwayOffer(
      db,
      auth.user.character,
      new ObjectId(id),
      new ObjectId(offerId),
      parsed.data.action
    );
    return NextResponse.json({
      success: true,
      offer: {
        offerId: result.offer._id.toString(),
        status: result.offer.status,
        mode: result.offer.mode,
        direction: result.offer.direction,
        amount: result.offer.amount,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

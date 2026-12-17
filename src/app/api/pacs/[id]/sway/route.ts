import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createSwayOffer } from "@/lib/pacs/commands/sway";

const schema = z.object({
  billId: z.string().min(1),
  targetKind: z.enum(["character", "npp"]),
  targetId: z.string().min(1),
  direction: z.enum(["for", "against"]),
  mode: z.enum(["conditional", "upfront"]),
  amount: z.number().int().positive(),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid political group id");
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const headerKey = request.headers.get("Idempotency-Key");
    if (headerKey !== null && (headerKey.length === 0 || headerKey.length > 128)) {
      return errorResponse(400, "Invalid Idempotency-Key header");
    }
    const db = await getDb();
    const result = await createSwayOffer(db, auth.user.character, new ObjectId(id), {
      ...parsed.data,
      idempotencyKey: headerKey ?? undefined,
    });
    return NextResponse.json({
      success: true,
      duplicate: result.duplicate,
      offer: {
        offerId: result.offer._id.toString(),
        status: result.offer.status,
        amount: result.offer.amount,
        force: result.offer.force,
        targetKind: result.offer.targetKind,
        targetName: result.offer.targetName,
        direction: result.offer.direction,
        mode: result.offer.mode,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

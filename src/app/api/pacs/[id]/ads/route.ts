import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { purchasePacAd } from "@/lib/pacs/commands/ads";

const schema = z.object({
  candidateId: z.string().min(1),
  stateId: z.string().min(1).max(32),
  dimension: z.string().min(1).max(64),
  bucket: z.string().min(1).max(64),
  count: z.number().int().positive().max(50),
  direction: z.enum(["support", "oppose"]),
  citedBillId: z.string().min(1).max(64).optional(),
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
    const result = await purchasePacAd(db, auth.user.character, new ObjectId(id), {
      ...parsed.data,
      idempotencyKey: headerKey ?? undefined,
    });
    return NextResponse.json(result);
  } catch (error) {
    return handleRouteError(error);
  }
}

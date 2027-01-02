import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { contributeToPoliticalGroup } from "@/lib/pacs/commands/groups";
import { contributeSponsorFunds } from "@/lib/pacs/commands/sponsorGift";
import { requirePlayerTransfersEnabled } from "@/lib/api/requirePlayerTransfers";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";

const contributeSchema = z.object({
  contributor: z.enum(["character", "corporation", "sponsor"]),
  fundingSource: z.enum(["campaign", "personal"]).optional(),
  corporationId: z.string().min(1).optional(),
  amount: z.number().int().positive(),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid political group id");
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, contributeSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const headerKey = request.headers.get("Idempotency-Key");
    if (headerKey !== null && (headerKey.length === 0 || headerKey.length > 128)) {
      return errorResponse(400, "Invalid Idempotency-Key header");
    }
    const db = await getDb();
    const { contributor, ...rest } = parsed.data;
    if (contributor === "sponsor") {
      const limited = checkRateLimit(`api/pacs/sponsor-gift:${auth.user.userId}`, 20, 60_000);
      if (!limited.ok) return rateLimitResponse(limited.retryAfter);
      const transferGuard = await requirePlayerTransfersEnabled(db);
      if (transferGuard) return transferGuard;
      const gift = await contributeSponsorFunds(
        db,
        auth.user.character,
        new ObjectId(id),
        rest.amount
      );
      return NextResponse.json({ success: true, ...gift });
    }
    const result = await contributeToPoliticalGroup(db, auth.user.character, new ObjectId(id), {
      ...rest,
      contributor,
      idempotencyKey: headerKey ?? undefined,
    });
    return NextResponse.json({
      success: true,
      duplicate: result.duplicate,
      amount: result.amount,
      group: {
        id: result.group._id.toString(),
        treasury: result.group.treasury,
        unallocatedReceipts: result.group.unallocatedReceipts,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

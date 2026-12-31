import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { requireWorldAccessToken } from "@/lib/api/requireWorldAccessToken";
import { mintWorldAccessCodes } from "@/lib/auth/worldAccess";
import { getDb } from "@/lib/mongodb";

const mintSchema = z.object({
  count: z.number().int().min(1).max(100).optional(),
  maxUses: z.number().int().min(1).max(10000).optional(),
  grantsInviteQuota: z.number().int().min(0).max(20).optional(),
  customCode: z.string().min(4).max(40).optional(),
  note: z.string().max(200).optional(),
  creatorSeat: z.boolean().optional(),
  actor: z.string().min(1).max(100).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireWorldAccessToken(request);
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, mintSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const codes = await mintWorldAccessCodes(db, {
      ...parsed.data,
      actor: parsed.data.actor ?? "internal:api",
    });
    return NextResponse.json({ ok: true, codes }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes("already exists") || error.message.includes("Custom code"))
    ) {
      return errorResponse(400, error.message);
    }
    return handleRouteError(error);
  }
}

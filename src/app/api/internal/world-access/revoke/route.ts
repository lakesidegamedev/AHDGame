import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { requireWorldAccessToken } from "@/lib/api/requireWorldAccessToken";
import { revokeWorldAccess } from "@/lib/auth/worldAccess";
import { getDb } from "@/lib/mongodb";

const revokeSchema = z.object({
  code: z.string().min(1).max(64).optional(),
  userId: z.string().min(1).max(40).optional(),
  username: z.string().min(1).max(64).optional(),
  actor: z.string().min(1).max(100).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireWorldAccessToken(request);
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, revokeSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const result = await revokeWorldAccess(db, {
      ...parsed.data,
      actor: parsed.data.actor ?? "internal:api",
    });
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes("valid access code") || error.message.includes("24-character"))
    ) {
      return errorResponse(400, error.message);
    }
    return handleRouteError(error);
  }
}

import { NextResponse } from "next/server";
import { handleRouteError } from "@/lib/api/errors";
import { requireWorldAccessToken } from "@/lib/api/requireWorldAccessToken";
import { getWorldAccessStatus } from "@/lib/auth/worldAccess";
import { getDb } from "@/lib/mongodb";

export async function GET(request: Request) {
  try {
    const auth = await requireWorldAccessToken(request);
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(request.url);
    const limitRaw = Number(searchParams.get("limit") ?? "20");
    const db = await getDb();
    const status = await getWorldAccessStatus(db, {
      code: searchParams.get("code") ?? undefined,
      userId: searchParams.get("userId") ?? undefined,
      username: searchParams.get("username") ?? undefined,
      limit: Number.isFinite(limitRaw) ? limitRaw : 20,
    });
    return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}

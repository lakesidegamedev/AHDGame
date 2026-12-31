import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdminRoute } from "@/lib/api/withAdminAuth";
import { errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import {
  getWorldAccessStatus,
  grantDirectWorldAccess,
  mintWorldAccessCodes,
  revokeWorldAccess,
} from "@/lib/auth/worldAccess";

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("mint"),
    count: z.number().int().min(1).max(100).optional(),
    maxUses: z.number().int().min(1).max(10000).optional(),
    grantsInviteQuota: z.number().int().min(0).max(20).optional(),
    customCode: z.string().min(4).max(40).optional(),
    note: z.string().max(200).optional(),
    creatorSeat: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("grant"),
    userId: z.string().optional(),
    username: z.string().optional(),
    role: z.enum(["player", "moderator", "admin"]).optional(),
    grantsInviteQuota: z.number().int().min(0).max(20).optional(),
    note: z.string().max(200).optional(),
  }),
  z.object({
    action: z.literal("revoke"),
    code: z.string().optional(),
    userId: z.string().optional(),
    username: z.string().optional(),
  }),
]);

export const GET = withAdminRoute(async (_auth, request: Request) => {
  const { searchParams } = new URL(request.url);
  const db = await getDb();
  const limitRaw = Number(searchParams.get("limit") ?? "20");
  const status = await getWorldAccessStatus(db, {
    code: searchParams.get("code") ?? undefined,
    userId: searchParams.get("userId") ?? undefined,
    username: searchParams.get("username") ?? undefined,
    limit: Number.isFinite(limitRaw) ? limitRaw : 20,
  });
  return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
});

export const POST = withAdminRoute(async (auth, request: Request) => {
  const parsed = await parseJsonBody(request, actionSchema);
  if (!parsed.success) return errorResponse(parsed.status, parsed.error);

  const db = await getDb();
  const data = parsed.data;
  if (data.action === "mint") {
    const codes = await mintWorldAccessCodes(db, {
      count: data.count,
      maxUses: data.maxUses,
      grantsInviteQuota: data.grantsInviteQuota,
      customCode: data.customCode,
      note: data.note,
      creatorSeat: data.creatorSeat,
      actor: auth.admin.username,
    });
    return NextResponse.json({ ok: true, codes }, { headers: { "Cache-Control": "no-store" } });
  }
  if (data.action === "grant") {
    const result = await grantDirectWorldAccess(db, {
      userId: data.userId,
      username: data.username,
      role: data.role,
      grantsInviteQuota: data.grantsInviteQuota,
      note: data.note,
      actor: auth.admin.username,
    });
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  }
  const result = await revokeWorldAccess(db, {
    code: data.code,
    userId: data.userId,
    username: data.username,
    actor: auth.admin.username,
  });
  return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
});

import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getDb } from "@/lib/mongodb";
import { canAnnounce, sendAnnouncement } from "@/lib/executive/announcements/send";

async function context(request: Request, params: Promise<{ code: string }>) {
  const countryId = (await params).code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId])
    return { ok: false, response: errorResponse(400, "Invalid country") } as const;
  const auth = await requireHumanSessionWithCharacter(request);
  if (!auth.ok) return { ok: false, response: auth.response } as const;
  if (auth.user.character.countryId !== countryId)
    return { ok: false, response: errorResponse(403, "Wrong country") } as const;
  return { ok: true, countryId, character: auth.user.character } as const;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ code: string }> }
): Promise<NextResponse> {
  try {
    const ctx = await context(request, params);
    if (!ctx.ok) return ctx.response;
    const allowed = await canAnnounce(await getDb(), ctx.countryId, ctx.character._id);
    return NextResponse.json({ allowed }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string }> }
): Promise<NextResponse> {
  try {
    const ctx = await context(request, params);
    if (!ctx.ok) return ctx.response;
    const parsed = await parseJsonBody(
      request,
      z.object({
        title: z.string().trim().min(1).max(120),
        message: z.string().trim().min(1).max(2000),
      }),
      { maxBytes: 10000 }
    );
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const result = await sendAnnouncement(await getDb(), {
      countryId: ctx.countryId,
      characterId: ctx.character._id,
      ...parsed.data,
    });
    if (result === "forbidden")
      return errorResponse(403, "Only the head of government can send country announcements");
    if (result === "cooldown")
      return errorResponse(429, "You can send another announcement after 12 hours");
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
}

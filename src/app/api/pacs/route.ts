import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createPoliticalGroup } from "@/lib/pacs/commands/groups";
import { InvalidPacCountryError, loadPacsPageData } from "@/lib/pacs/loadPacsPage";

const createGroupSchema = z.object({
  name: z.string().trim().min(2).max(60),
  policyArea: z.string().trim().min(2).max(40),
  description: z.string().trim().max(240).optional(),
});

export async function GET(request: Request) {
  try {
    const requestedCountry = new URL(request.url).searchParams.get("country");
    const payload = await loadPacsPageData(requestedCountry);
    return NextResponse.json(payload, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof InvalidPacCountryError) {
      return errorResponse(400, "Invalid country code");
    }
    return handleRouteError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, createGroupSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const headerKey = request.headers.get("Idempotency-Key");
    if (headerKey !== null && (headerKey.length === 0 || headerKey.length > 128)) {
      return errorResponse(400, "Invalid Idempotency-Key header");
    }
    const db = await getDb();
    const { group, duplicate } = await createPoliticalGroup(db, auth.user.character, {
      ...parsed.data,
      idempotencyKey: headerKey ?? undefined,
    });
    return NextResponse.json({
      success: true,
      duplicate,
      group: {
        id: group._id.toString(),
        name: group.name,
        kind: group.kind,
        policyArea: group.policyArea,
        countryId: group.countryId,
        treasury: group.treasury,
        actionBudget: group.actionBudget,
        headCharacterId: group.headCharacterId?.toString() ?? null,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

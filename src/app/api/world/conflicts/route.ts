/**
 * GET /api/world/conflicts
 *
 * Every live conflict, as the minimum a picker needs: the theater key, the public
 * number, the name, and each side's label. Public, like the conflicts hub it
 * mirrors.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { requirePeaceNegotiator } from "@/lib/api/requirePeaceNegotiator";
import { parseJsonBody } from "@/lib/api/validate";
import type { CountryId } from "@/lib/constants/countries";
import { openWarRefuge } from "@/lib/livingConflict/warRefuge";
import { getDb } from "@/lib/mongodb";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { listActiveConflicts } from "@/lib/db/collections/conflicts";
import type { ConflictOption } from "@/lib/military/dto/conflictOption";

export async function GET() {
  try {
    const db = await getDb();
    const docs = await listActiveConflicts(db);
    const conflicts: ConflictOption[] = docs.map((d) => ({
      id: d._id,
      conflictId: d.conflictId,
      name: d.name,
      sideALabel: d.sideA.label,
      sideBLabel: d.sideB.label,
      declaredByBillId: d.declaredByBillId,
    }));

    return NextResponse.json({ conflicts });
  } catch (error) {
    return handleRouteError(error, { route: "GET /api/world/conflicts" });
  }
}

const refugeSchema = z.object({
  conflictId: z.string().trim().min(1),
  scale: z.enum(["limited", "open"]),
});

/**
 * POST /api/world/conflicts
 *
 * Offer refuge to people from the country a war is fought in.
 * Auth: head of government or foreign minister of a country outside the war.
 * Errors: 400, 401, 403, 409.
 */
export async function POST(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, refugeSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const hostCountry = auth.user.character.countryId as CountryId;
    const gate = await requirePeaceNegotiator(
      db,
      hostCountry,
      auth.user.character._id,
      auth.user.isAdmin === true
    );
    if (!gate.ok) return gate.response;

    const opened = await openWarRefuge(db, { ...parsed.data, hostCountry });
    if (!opened.ok) return errorResponse(409, opened.error);
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (error) {
    return handleRouteError(error, { route: "POST /api/world/conflicts" });
  }
}

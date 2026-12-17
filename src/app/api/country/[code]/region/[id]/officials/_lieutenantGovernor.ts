import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import { canonicalRegionId, COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import {
  electedGovernorFilter,
  listLieutenantGovernorCandidates,
  setLieutenantGovernor,
} from "@/lib/governorOffice/lieutenantGovernor";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

const appointmentSchema = z.object({
  appointee: z
    .object({
      id: z.string().refine((value) => ObjectId.isValid(value), "Invalid appointee."),
      kind: z.enum(["character", "npp"]),
    })
    .nullable(),
});

export async function getLieutenantGovernor(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    if (auth.user.isBanned) return errorResponse(403, "Account is banned.");
    const { code, id } = await params;
    if (code.toUpperCase() !== COUNTRY_CONFIGS.US.id)
      return errorResponse(404, "Office not found.");
    const state = canonicalRegionId(COUNTRY_CONFIGS.US.id, id).toUpperCase();
    const db = await getDb();
    const governor = await electedOfficialsCollection(db).findOne(
      electedGovernorFilter(state, auth.user.character._id),
      { projection: { lieutenantGovernor: 1 } }
    );
    if (!governor)
      return errorResponse(403, "Only the elected governor can make this appointment.");
    return NextResponse.json(
      {
        name: governor.lieutenantGovernor?.name ?? null,
        options: await listLieutenantGovernorCandidates(db, state),
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function appointLieutenantGovernor(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    if (auth.user.isBanned) return errorResponse(403, "Account is banned.");
    const { code, id } = await params;
    if (code.toUpperCase() !== COUNTRY_CONFIGS.US.id)
      return errorResponse(404, "Office not found.");
    const parsed = await parseJsonBody(request, appointmentSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { appointee } = parsed.data;
    return await withAtomicEconomicCommand(await getDb(), async (db) => {
      const result = await setLieutenantGovernor(db, {
        state: canonicalRegionId(COUNTRY_CONFIGS.US.id, id).toUpperCase(),
        actorId: auth.user.character._id,
        appointee: appointee
          ? { holderId: new ObjectId(appointee.id), kind: appointee.kind }
          : null,
        now: new Date(),
      });
      return result.ok
        ? NextResponse.json({ name: result.name })
        : errorResponse(result.status, result.error);
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

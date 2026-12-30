// PUT /api/country/[code]/general/assignments
// A Commanding General posts the generals of their own Command to Conflicts and
// designates one Theater Commander per Conflict. Auth: the CG of a Command in this
// country (authority comes from being commandingGeneralId, not from a cabinet seat).
// Errors: 400, 401, 403, 404.
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { withSessionDb } from "@/lib/db/sessionDb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireCommandingGeneral } from "@/lib/api/requireCommandingGeneral";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  getMilitaryFormations,
  getMilitaryFormationsCollection,
} from "@/lib/db/collections/militaryFormations";
import { validateAssignments } from "@/lib/military/assignments";
import { reconcileUnitTheaters } from "@/lib/military/reconcileTheaters";
import { verifyPosting } from "@/lib/military/rosterGate";

const assignmentSchema = z.object({
  theaterId: z.string(),
  generalCharacterId: z.string(),
  inCharge: z.boolean(),
});
const bodySchema = z.object({ conflictAssignments: z.array(assignmentSchema) });

interface RouteParams {
  params: Promise<{ code: string }>;
}

export async function PUT(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }

    const db = await getDb();

    const characterId = auth.user.character?._id?.toString() ?? null;
    const cg = await requireCommandingGeneral(db, countryId, characterId);
    if (!cg.ok) return cg.response;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const submitted = parsed.data.conflictAssignments;

    // A CG commands their own Command, not the whole army.
    const ownGenerals = new Set(cg.command.commanderIds);
    if (submitted.some((a) => !ownGenerals.has(a.generalCharacterId))) {
      return errorResponse(400, "You can post only the generals of your own command.");
    }

    // Every posting must name a live conflict (or homeland reserve) — conflicts are
    // created during play, so this is a DB check, not a static-set membership test.
    for (const a of submitted) {
      const verdict = await verifyPosting(db, countryId, a.theaterId);
      if (verdict === "unknown-theatre") {
        return errorResponse(
          400,
          "That conflict is no longer live — a general cannot be posted to it."
        );
      }
      if (verdict === "not-a-belligerent") {
        return errorResponse(
          400,
          "Your nation is not a belligerent in that conflict. Entry is decided by a bloc resolution and a vote of your legislature."
        );
      }
    }

    // Merge, don't replace: every CG in the country writes to one shared array, so
    // rewriting it wholesale would wipe the other commands' postings. Drop only the
    // rows this CG owns, then splice their submission back in.
    // The roster this caller was authorized against, so "who is a general here" has
    // one answer per request.
    const validGenerals = new Set(cg.roster.map((g) => g.id));
    // Rows belonging to another commanding general are carried through — but only
    // for generals the country still has. A general who emigrated or was dismissed
    // keeps their posting row until somebody saves, and validating the merged whole
    // against the live roster would then refuse EVERY commanding general's save
    // over a name none of them owns and none of them can reach. They cannot hold a
    // front any more, so the row goes.
    // Read and write together, so two commands saving at once keep both postings.
    return await withSessionDb(db, async (txDb) => {
      const { conflictAssignments: stored } = await getMilitaryFormations(txDb, countryId);
      const others = stored.filter(
        (a) => !ownGenerals.has(a.generalCharacterId) && validGenerals.has(a.generalCharacterId)
      );
      const merged = [...others, ...submitted];

      // Validate the merged whole: invariants like one-TC-per-conflict span commands.
      const error = validateAssignments(merged, { validGenerals });
      if (error) return errorResponse(400, error);

      await getMilitaryFormationsCollection(txDb).updateOne(
        { countryId },
        { $set: { conflictAssignments: merged }, $setOnInsert: { countryId } },
        { upsert: true }
      );
      // Re-posting a general moves the units assigned to them: reconcile their theaters.
      await reconcileUnitTheaters(txDb, countryId, merged);
      return NextResponse.json({ ok: true, conflictAssignments: merged });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

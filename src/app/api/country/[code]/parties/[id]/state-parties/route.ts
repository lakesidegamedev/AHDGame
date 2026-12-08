import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import type { NPP } from "@/lib/db/types/npp";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getStateLean } from "@/lib/utils/demographics";
import { buildStatePartyRows } from "@/lib/states/buildStatePartyRows";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";

// GET /api/country/[code]/parties/[id]/state-parties — Aggregate per-region party data
//   (org%, PS, treasury, registration%, lean, chair, NPP count, priority target) for the
//   National HQ surface.
// Auth: requireAuthWithCharacter — party member / chair / vice / admin (read-only).
// Errors: 400, 401, 403, 404
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;
    const auth = authResult.user;

    const db = await getDb();
    const party = await findPartyBySequentialId(db, id, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }
    const partyIdStr = String(party.sequentialId);

    // Read-only aggregate — any same-party member (or chair/VC/admin) may view.
    const charId = auth.character._id.toString();
    const isMember = (auth.character as { party?: string }).party === partyIdStr;
    const isChair = party.chairId?.toString() === charId;
    const isViceChair = party.viceChairId?.toString() === charId;
    if (!auth.isAdmin && !isMember && !isChair && !isViceChair) {
      return errorResponse(403, "Not authorized");
    }

    const states = await statesCollection(db)
      .find(
        { countryId },
        { projection: { _id: 1, name: 1, cachedEconomicLean: 1, cachedSocialLean: 1 } }
      )
      .toArray();
    const orgRows = await statePartyOrgCollection(db)
      .find({ partyId: partyIdStr, countryId })
      .toArray();

    const nppAgg = await nppsCollection(db)
      .aggregate<{ _id: string; count: number }>([
        { $match: { party: partyIdStr, retiredAt: null } },
        { $group: { _id: "$homeState", count: { $sum: 1 } } },
      ])
      .toArray();
    const nppCountByState: Record<string, number> = {};
    for (const a of nppAgg) nppCountByState[a._id] = a.count;

    const chairIds = orgRows
      .map((o) => o.chairId)
      .filter((c): c is NonNullable<typeof c> => c != null);
    const chairs = chairIds.length
      ? await charactersCollection(db)
          .find({ _id: { $in: chairIds } }, { projection: { _id: 1, name: 1 } })
          .toArray()
      : [];
    const chairNameById: Record<string, string> = {};
    for (const c of chairs) chairNameById[c._id.toString()] = c.name;

    const targetStateIds = party.priorityRegion?.stateIds ?? [];

    const leanByState: Record<string, number> = {};
    for (const s of states) leanByState[s._id] = getStateLean(s, s._id);

    const rows = buildStatePartyRows({
      states: states.map((s) => ({ _id: s._id, name: s.name })),
      orgRows: orgRows.map((o) => ({
        stateId: o.stateId,
        organization: o.organization,
        politicalStrength: o.politicalStrength,
        treasury: o.treasury,
        registration: o.registration,
        chairId: o.chairId ? o.chairId.toString() : null,
        hasPresence: o.hasPresence,
      })),
      nppCountByState,
      chairNameById,
      targetStateIds,
      leanByState,
    });

    return NextResponse.json({ rows });
  } catch (error) {
    return handleRouteError(error);
  }
}

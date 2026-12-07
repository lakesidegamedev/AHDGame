import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { requireHumanSessionWithCharacter, requireAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse, statusResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import {
  COUNTRY_CONFIGS,
  getEndorseableElectionTypes,
  type CountryId,
} from "@/lib/constants/countries";
import { getOfficeHolderRow } from "@/lib/governorOffice/queries";
import { createEndorsement } from "@/lib/governorOffice/endorsements/createEndorsement";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { GovernorEndorsement } from "@/lib/db/types/governorEndorsement";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { governorEndorsementsCollection } from "@/lib/db/repositories/governorEndorsements";

// POST /api/country/[code]/region/[id]/office/endorsements — Endorse a candidate.
// Auth: requireHumanSessionWithCharacter; must be the office-holder.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }
    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;

    const stateId = id.toUpperCase();
    const db = await getDb();
    const holder = await getOfficeHolderRow(db, countryId, stateId, auth.user.character._id);
    if (!holder) return errorResponse(403, "Not the office-holder");

    const parsed = await parseJsonBody(
      request,
      z.object({
        electionId: z.string().refine((v) => ObjectId.isValid(v), "Invalid electionId"),
        candidateId: z.string().refine((v) => ObjectId.isValid(v), "Invalid candidateId"),
      })
    );
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const result = await createEndorsement(db, {
      countryId,
      stateId,
      character: auth.user.character,
      electionId: new ObjectId(parsed.data.electionId),
      candidateId: new ObjectId(parsed.data.candidateId),
    });
    return statusResponse(result.status, result.body);
  } catch (error) {
    return handleRouteError(error);
  }
}

// GET /api/country/[code]/region/[id]/office/endorsements — active + available races.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const stateId = id.toUpperCase();
    const db = await getDb();
    const characterId = auth.user.character?._id;

    // Endorseable types come from the same allowlist as `createEndorsement`
    // so the GET payload matches what the POST will accept. Includes federal
    // chambers (US House/Senate, UK Commons, etc.) and presidential where
    // applicable, in addition to sub-national/state chambers.
    const allowedTypes = getEndorseableElectionTypes(countryId);
    // Presidential rows live with `state` set to the country code, not the
    // governor's state, so fetch them separately and merge — matches the SSR
    // path in office/page.tsx.
    const [scopedElections, presidentialElection] = await Promise.all([
      electionsCollection(db)
        .find({ state: stateId, countryId, status: "active", electionType: { $in: allowedTypes } })
        .toArray(),
      allowedTypes.includes("president")
        ? electionsCollection(db).findOne({
            electionType: "president",
            countryId,
            status: "active",
          })
        : Promise.resolve(null),
    ]);
    const elections: Election[] = presidentialElection
      ? [...scopedElections, presidentialElection]
      : scopedElections;

    const active = characterId
      ? await governorEndorsementsCollection(db)
          .find({
            countryId,
            stateId,
            endorsedByCharacterId: characterId,
            isActive: true,
          })
          .toArray()
      : [];

    const candidatesByElection: Record<string, ElectionCandidate[]> = {};
    for (const e of elections) candidatesByElection[e._id.toString()] = [];
    if (elections.length > 0) {
      const allCandidates = await electionCandidatesCollection(db)
        .find({ electionId: { $in: elections.map((e) => e._id) }, status: "active" })
        .toArray();
      for (const c of allCandidates) {
        candidatesByElection[c.electionId.toString()]?.push(c);
      }
    }

    return NextResponse.json({ elections, candidatesByElection, active });
  } catch (error) {
    return handleRouteError(error);
  }
}

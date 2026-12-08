import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuth, requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import {
  ensureSlate,
  findSlateForElection,
  isSlateRowVisibleToChair,
  listSlateCandidates,
  listStateAssignedCandidateIds,
  materializeSlateAssignmentsFromTemplate,
} from "@/lib/db/recruitmentSlateLookup";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { RecruitmentSlate } from "@/lib/db/types/recruitmentSlate";
import { buildElectionPhaseStatusSummary } from "@/lib/elections/electionPhaseStatus";
import { resolveElection } from "@/lib/elections/resolveElection";
import { mapElectionResponseToDisplay } from "@/lib/elections/mapElectionResponseToDisplay";
import { getSlateAssignerRoleLabel, resolveSlateAuthority } from "@/lib/slateAuthority";
import { countSlateAssignmentUsage } from "@/lib/slateAssignmentCap";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { recruitmentSlatesCollection } from "@/lib/db/repositories/recruitmentSlates";

interface RouteParams {
  params: Promise<{ code: string; id: string; electionId: string }>;
}

// GET /api/country/[code]/parties/[id]/slate/[electionId] — Slate detail with candidate rows
// Auth: requireAuth
// Errors: 400, 401, 404
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { code, id, electionId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    if (!ObjectId.isValid(electionId)) {
      return errorResponse(400, "Invalid election id");
    }

    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const party = await findPartyBySequentialId(db, id, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }
    const partyId = String(party.sequentialId);
    const electionObjId = new ObjectId(electionId);
    const election = await electionsCollection(db).findOne({ _id: electionObjId });
    if (!election || election.countryId !== countryId) {
      return errorResponse(404, "Election not found");
    }
    const resolvedElection = await resolveElection(db, election, {
      view: "summary",
      userId: auth.user.userId?.toString?.() ?? null,
      isAdmin: auth.user.isAdmin,
      activeCharacterId: auth.user.character?._id?.toString?.() ?? null,
    });
    if (!resolvedElection) {
      return errorResponse(404, "Election not found");
    }
    const electionDisplay = mapElectionResponseToDisplay(resolvedElection);

    const stateAssignedCandidateIds = await listStateAssignedCandidateIds(db, {
      countryId,
      partyId,
      state: election.state,
    });

    // Candidacies the party already holds on this race. An NPP the turn loop
    // filed has no slate row behind it, so the board would otherwise show a
    // free slot the filing pass will refuse to use.
    const activeCandidacies = (
      await electionCandidatesCollection(db)
        .find(
          { electionId: electionObjId, party: partyId, status: "active" },
          { projection: { characterId: 1, status: 1, isNPP: 1, nppId: 1 } }
        )
        .toArray()
    ).map((candidacy) => ({
      characterId: candidacy.characterId.toString(),
      isNPP: candidacy.isNPP,
      nppId: candidacy.nppId,
      status: candidacy.status,
    }));

    const slate =
      (await findSlateForElection(db, countryId, partyId, electionObjId)) ??
      (await materializeSlateAssignmentsFromTemplate({
        db,
        countryId,
        partyId,
        election,
        now: new Date(),
      }));

    if (!slate) {
      // Slate hasn't been opened yet — return a stub so the UI can render an
      // empty pane and the chair can still issue invites (which will get-or-
      // create the slate row on POST).
      return NextResponse.json({
        slate: {
          id: null,
          electionId: electionId,
          electionType: election.electionType,
          state: election.state,
          priority: "none",
          notes: null,
          archivedAt: null,
        },
        candidates: [],
        election: {
          id: election._id.toString(),
          electionType: election.electionType,
          state: election.state,
          status: election.status,
          cycle: election.cycle,
          primaryEndTime: election.primaryEndTime?.toISOString() ?? null,
          phaseStatus: buildElectionPhaseStatusSummary(election),
        },
        electionDisplay,
        stateAssignedCandidateIds,
        assignment: countSlateAssignmentUsage([], activeCandidacies),
      });
    }

    const slateRows = await listSlateCandidates(db, slate._id);
    // Counted from every row, not just the ones the board shows: a withdrawn
    // row is hidden when it carries no reason, and it holds no slot either, so
    // the two filters agree without depending on each other.
    const assignment = countSlateAssignmentUsage(
      slateRows.map((row) => ({ candidateId: row.candidateId.toString(), status: row.status })),
      activeCandidacies
    );
    const candidates = slateRows.filter(isSlateRowVisibleToChair);
    return NextResponse.json({
      slate: {
        id: slate._id.toString(),
        electionId: slate.electionId.toString(),
        electionType: slate.electionType,
        state: slate.state,
        priority: slate.priority,
        notes: slate.notes ?? null,
        archivedAt: slate.archivedAt?.toISOString() ?? null,
        createdAt: slate.createdAt.toISOString(),
        updatedAt: slate.updatedAt.toISOString(),
      },
      candidates: candidates.map((c) => ({
        id: c._id.toString(),
        candidateType: c.candidateType,
        candidateId: c.candidateId.toString(),
        candidateName: c.candidateName,
        homeState: c.homeState,
        assignedByCharacterId: c.assignedByCharacterId?.toString() ?? null,
        assignedByCharacterName: c.assignedByCharacterName ?? null,
        assignedByRole: c.assignedByRole ?? null,
        assignedByRoleLabel: getSlateAssignerRoleLabel(c.assignedByRole),
        status: c.status,
        fitScore: c.fitScore,
        invitationNote: c.invitationNote ?? null,
        refusalReason: c.refusalReason,
        autoFilled: c.autoFilled,
        invitedAt: c.invitedAt.toISOString(),
        respondedAt: c.respondedAt?.toISOString() ?? null,
        filedAt: c.filedAt?.toISOString() ?? null,
      })),
      election: {
        id: election._id.toString(),
        electionType: election.electionType,
        state: election.state,
        status: election.status,
        cycle: election.cycle,
        primaryEndTime: election.primaryEndTime?.toISOString() ?? null,
        phaseStatus: buildElectionPhaseStatusSummary(election),
      },
      electionDisplay,
      stateAssignedCandidateIds,
      assignment,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

const patchSchema = z.object({
  priority: z.enum(["high", "defend", "primary_threat", "none"]).optional(),
  notes: z.string().trim().max(500).optional(),
});

// PATCH /api/country/[code]/parties/[id]/slate/[electionId] — Party leadership edits priority/notes (creates the slate if missing)
// Auth: requireAuthWithCharacter (must be the national or state chair / vice chair for this race)
// Errors: 400, 401, 403, 404
export async function PATCH(request: Request, { params }: RouteParams) {
  try {
    const { code, id, electionId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    if (!ObjectId.isValid(electionId)) {
      return errorResponse(400, "Invalid election id");
    }

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, patchSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const party = await findPartyBySequentialId(db, id, countryId);
    if (!party) return errorResponse(404, "Party not found");
    const partyId = String(party.sequentialId);
    const electionObjId = new ObjectId(electionId);
    const election = await electionsCollection(db).findOne({ _id: electionObjId, countryId });
    if (!election) return errorResponse(404, "Election not found");
    const authority = await resolveSlateAuthority({
      db,
      party,
      stateId: election.state,
      actorId: auth.user.character._id,
      isAdmin: !!auth.user.isAdmin,
    });
    if (!authority.canManage) {
      return errorResponse(
        403,
        "Only the national or state party chair / vice chair for this race can edit slates."
      );
    }

    const now = new Date();
    const slate = await ensureSlate(db, {
      countryId,
      partyId,
      election,
      createdBy: auth.user.character._id,
      now,
      priority: parsed.data.priority,
    });

    const setFields: Partial<RecruitmentSlate> = { updatedAt: now };
    if (parsed.data.priority !== undefined) setFields.priority = parsed.data.priority;
    if (parsed.data.notes !== undefined) setFields.notes = parsed.data.notes;

    await recruitmentSlatesCollection(db).updateOne({ _id: slate._id }, { $set: setFields });

    return NextResponse.json({ success: true, id: slate._id.toString() });
  } catch (error) {
    return handleRouteError(error);
  }
}

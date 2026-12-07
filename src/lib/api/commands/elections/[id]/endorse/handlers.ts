import { withSessionDb } from "@/lib/db/sessionDb";
import { NextResponse } from "next/server";
import { ApiError, handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { recordAudit } from "@/lib/audit/recordAudit";
import { claimPlayerEndorsementLock } from "@/lib/elections/playerEndorsementLock";
import { requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { resolveElectionRouteParam } from "@/lib/elections/electionParamResolution";
import { isPrimaryPhaseOpen } from "@/lib/elections/playerEndorsements";
import { getGameTime } from "@/lib/time/gameTime";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { assertSameCountry } from "@/lib/api/sameCountry";
import { transitionPlayerEndorsement } from "@/lib/elections/campaigns/supportEvents";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { playerEndorsementsCollection } from "@/lib/db/repositories/playerEndorsements";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// POST /api/elections/[id]/endorse: Endorse a candidate in a presidential election, replacing any prior endorsement.
// Auth: requireHumanSessionWithCharacter (bot tokens rejected)
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/elections/[id]/endorse:${auth.user.userId}`, 20, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const character = auth.user.character;

    const { id: electionId } = await params;

    const parsed = await parseJsonBody(request, z.object({ candidateId: schemas.objectId }));
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { candidateId } = parsed.data;

    const db = await getDb();
    const resolved = await resolveElectionRouteParam(db, electionId);
    if (!resolved.ok) {
      if (resolved.reason === "invalid_id") {
        return errorResponse(400, "Invalid election ID");
      }
      return errorResponse(404, "Election not found");
    }

    const election = resolved.election;
    const electionObjectId = election._id;
    const candidateObjectId = new ObjectId(candidateId);
    if (election.electionType !== "president") {
      return errorResponse(400, "Endorsements are only available for presidential elections");
    }
    if (election.status === "completed" || election.status === "resolved") {
      return errorResponse(400, "This election has ended");
    }
    assertSameCountry(character, election, {
      message: "You cannot endorse candidates in elections from other countries",
    });

    // Verify candidate exists in this election
    const candidate = await electionCandidatesCollection(db).findOne({
      _id: candidateObjectId,
      electionId: electionObjectId,
      status: "active",
    });
    if (!candidate) {
      return errorResponse(404, "Candidate not found in this election");
    }

    // Cannot endorse yourself
    if (candidate.characterId?.equals(character._id)) {
      return errorResponse(400, "You cannot endorse yourself");
    }

    // Primaries are intra-party contests: only allow same-party endorsements
    // while the primary phase is open. Cross-party endorsements open in the
    // general phase.
    const { effectiveNow, currentTurn } = await getGameTime();
    const inPrimary = isPrimaryPhaseOpen(election, { currentTurn, now: effectiveNow });
    if (inPrimary && candidate.party && candidate.party !== character.party) {
      return errorResponse(
        403,
        "You can only endorse candidates in your own party while the primary is running"
      );
    }

    const releaseEndorsementLock = await claimPlayerEndorsementLock(
      db,
      character._id,
      electionObjectId
    );
    if (!releaseEndorsementLock) {
      return errorResponse(409, "Your endorsement is already being updated. Try again.");
    }

    try {
      const endorsement = await withSessionDb(db, async (db) => {
        const ownCandidacy = await electionCandidatesCollection(db).findOne({
          electionId: electionObjectId,
          characterId: character._id,
          status: "active",
        });
        if (ownCandidacy?.campaignSuspended) {
          throw new ApiError(
            400,
            "Suspended presidential candidates cannot issue player endorsements"
          );
        }
        const target = await electionCandidatesCollection(db).findOne({
          _id: candidate._id,
          electionId: electionObjectId,
          status: "active",
        });
        if (!target) throw new ApiError(404, "Candidate not found in this election");
        const result = await transitionPlayerEndorsement(db, {
          characterId: character._id,
          characterName: character.name,
          electionId: electionObjectId,
          candidate: target,
          now: new Date(),
        });
        if (!result.endorsement) throw new Error("Missing player endorsement");
        return result.endorsement;
      }).catch(async (error: unknown) => {
        // A concurrent endorsement won the unique active-per-election index. The
        // transaction is already aborted, so read the winning row outside it and
        // report that endorsement rather than failing the request.
        if ((error as { code?: number } | undefined)?.code !== 11000) throw error;
        const winner = await playerEndorsementsCollection(db).findOne({
          characterId: character._id,
          electionId: electionObjectId,
          isActive: true,
        });
        if (!winner) throw error;
        return winner;
      });

      recordAudit({
        source: "api",
        action: "election.endorse",
        category: "election",
        subject: { type: "election", id: electionObjectId, name: `president: ${election.state}` },
        counterparty: {
          type: "character",
          id: candidate.characterId ?? candidateObjectId,
          name: candidate.characterName,
        },
        refs: { electionId: electionObjectId },
        meta: { candidateId: candidateObjectId.toString() },
        outcome: "ok",
      });

      return NextResponse.json({
        success: true,
        electionType: election.electionType,
        phase: inPrimary ? "primary" : "general",
        endorsement: {
          id: endorsement._id.toString(),
          candidateId: candidate._id.toString(),
          candidateName: candidate.characterName,
        },
      });
    } finally {
      await releaseEndorsementLock();
    }
  } catch (error) {
    return handleRouteError(error);
  }
}

// DELETE /api/elections/[id]/endorse: Withdraw the authenticated character's active endorsement from a presidential election.
// Auth: requireHumanSessionWithCharacter
// Errors: 400, 401, 403, 404, 429
export async function DELETE(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;

    const rateLimitDel = checkRateLimit(
      `api/elections/[id]/endorse:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimitDel.ok) return rateLimitResponse(rateLimitDel.retryAfter);
    const character = auth.user.character;

    const { id: electionId } = await params;

    const db = await getDb();
    const resolved = await resolveElectionRouteParam(db, electionId);
    if (!resolved.ok) {
      if (resolved.reason === "invalid_id") {
        return errorResponse(400, "Invalid election ID");
      }
      return errorResponse(404, "Election not found");
    }

    const election = resolved.election;
    const electionObjectId = election._id;

    const releaseEndorsementLock = await claimPlayerEndorsementLock(
      db,
      character._id,
      electionObjectId
    );
    if (!releaseEndorsementLock) {
      return errorResponse(409, "Your endorsement is already being updated. Try again.");
    }

    try {
      const { withdrawn } = await withSessionDb(db, (db) =>
        transitionPlayerEndorsement(db, {
          characterId: character._id,
          characterName: character.name,
          electionId: electionObjectId,
          now: new Date(),
        })
      );

      if (withdrawn.length > 0) {
        recordAudit({
          source: "api",
          action: "election.endorse_withdraw",
          category: "election",
          subject: { type: "election", id: electionObjectId },
          refs: { electionId: electionObjectId },
          meta: {
            withdrawnCount: withdrawn.length,
            candidateIds: withdrawn.map((e) => e.candidateId.toString()),
          },
          outcome: "ok",
        });
      }

      return NextResponse.json({
        success: true,
        withdrawn: withdrawn.length,
        electionType: election.electionType,
        phase: "unknown",
      });
    } finally {
      await releaseEndorsementLock();
    }
  } catch (error) {
    return handleRouteError(error);
  }
}

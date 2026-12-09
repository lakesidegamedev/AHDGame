/**
 * GET /api/admin/elections/[id]/place-candidate-options
 * Admin: List characters and NPPs available to place in a presidential election.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import type { Election } from "@/lib/db/types/election";
import type { NPP } from "@/lib/db/types/npp";
import type { PoliticalParty } from "@/lib/db/types/party";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import type { Document } from "mongodb";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// GET /api/admin/elections/[id]/place-candidate-options — Lists characters and NPPs available to place in a presidential election.
// Auth: requireAdmin
// Errors: 400, 403, 404
export async function GET(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { id: electionId } = await params;
    let electionObjectId: ObjectId;
    try {
      electionObjectId = new ObjectId(electionId);
    } catch {
      return errorResponse(400, "Invalid election ID");
    }

    const db = await getDb();
    const election = await electionsCollection(db).findOne({
      _id: electionObjectId,
    });

    if (!election || election.electionType !== "president") {
      return errorResponse(404, "Not a presidential election");
    }

    const existingCandidateIds = await electionCandidatesCollection<Document>(db)
      .find({ electionId: electionObjectId, status: "active" })
      .project({ characterId: 1, nppId: 1, isNPP: 1 })
      .toArray();

    const existingCharIds = new Set(
      existingCandidateIds
        .filter((c) => c.characterId && !c.isNPP)
        .map((c) => c.characterId!.toString())
    );
    const existingNppIds = new Set(
      existingCandidateIds.filter((c) => c.nppId).map((c) => c.nppId!.toString())
    );

    const [characters, npps, parties] = await Promise.all([
      charactersCollection(db)
        .find({})
        .project({ _id: 1, name: 1, party: 1, homeState: 1 })
        .sort({ name: 1 })
        .toArray(),
      nppsCollection(db)
        .find({})
        .project({ _id: 1, name: 1, party: 1 })
        .sort({ name: 1 })
        .toArray(),
      politicalPartiesCollection(db).find({}).project({ _id: 1, name: 1 }).toArray(),
    ]);

    const characterOptions = characters.map((c) => ({
      id: c._id.toString(),
      name: c.name,
      party: c.party,
      homeState: c.homeState,
      inRace: existingCharIds.has(c._id.toString()),
    }));

    const nppOptions = npps.map((n) => ({
      id: n._id.toString(),
      name: n.name,
      party: n.party,
      inRace: existingNppIds.has(n._id.toString()),
    }));

    const partyOptions = parties.map((p) => ({
      id: p._id as string,
      name: p.name as string,
    }));

    return NextResponse.json({
      characters: characterOptions,
      npps: nppOptions,
      parties: partyOptions,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { nppInfluenceAttemptsCollection } from "@/lib/db/repositories/nppInfluenceAttempts";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid election");
    const db = await getDb();
    const attempts = await nppInfluenceAttemptsCollection(db)
      .find(
        { "publicElectionPosition.electionId": new ObjectId(id), outcome: "success" },
        { projection: { publicElectionPosition: 1, createdAt: 1 } }
      )
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();
    return NextResponse.json({
      positions: attempts.map((attempt) => ({
        id: attempt._id.toString(),
        ...attempt.publicElectionPosition,
        createdAt: attempt.createdAt,
      })),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

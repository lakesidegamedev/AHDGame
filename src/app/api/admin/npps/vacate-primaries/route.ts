import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError } from "@/lib/api/errors";
import { archiveCampaignsForCandidates } from "@/lib/campaigns/archiveWithdrawnCampaigns";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { NPP } from "@/lib/db/types/npp";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";

// POST /api/admin/npps/vacate-primaries — Withdraws all NPP candidates from every active election
// Auth: requireAdmin
// Errors: 403
export async function POST() {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const now = new Date();

    // Get all NPP IDs (the authoritative source)
    const allNPPs = await nppsCollection(db).find({}).project({ _id: 1 }).toArray();
    const nppIds = allNPPs.map((n) => n._id);

    // Find all active elections
    const activeElections = await electionsCollection(db)
      .find({ status: "active" })
      .project({ _id: 1 })
      .toArray();

    const electionIds = activeElections.map((e) => e._id);

    if (electionIds.length === 0) {
      return NextResponse.json({
        success: true,
        withdrawn: 0,
        message: "No active elections found",
      });
    }

    // Withdraw candidates where characterId is an NPP
    // This catches all NPP candidates regardless of isNPP/nppId tagging
    const vacated = await electionCandidatesCollection(db)
      .find({
        electionId: { $in: electionIds },
        characterId: { $in: nppIds },
        status: "active",
      })
      .toArray();
    const result = await electionCandidatesCollection(db).updateMany(
      {
        _id: { $in: vacated.map((c) => c._id) },
      },
      {
        $set: {
          status: "withdrawn",
          withdrawnAt: now,
        },
      }
    );
    // Withdrawn candidates' campaigns must leave active surfaces (ticket #1313).
    await archiveCampaignsForCandidates({
      db,
      candidates: vacated.map((c) => ({
        electionId: c.electionId,
        characterId: c.characterId,
        isNPP: c.isNPP,
        nppId: c.nppId,
      })),
      reason: "withdrawn",
      now,
    });

    // Also fix tagging on these candidates for consistency
    await electionCandidatesCollection(db).updateMany(
      {
        characterId: { $in: nppIds },
        $or: [{ isNPP: { $ne: true } }, { nppId: { $exists: false } }],
      },
      [
        {
          $set: {
            isNPP: true,
            nppId: "$characterId",
          },
        },
      ]
    );

    return NextResponse.json({
      success: true,
      withdrawn: result.modifiedCount,
      electionsChecked: electionIds.length,
      nppCount: nppIds.length,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

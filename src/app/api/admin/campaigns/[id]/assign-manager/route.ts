import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { schemas } from "@/lib/api/validate";
import type { Campaign } from "@/lib/db/types/campaign";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";

const assignManagerSchema = z.object({
  characterId: schemas.objectId,
});

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { id: campaignId } = await params;

    if (!ObjectId.isValid(campaignId)) {
      return errorResponse(400, "Invalid campaign ID");
    }

    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, assignManagerSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { characterId } = parsed.data;

    const db = await getDb();
    const campaignOid = new ObjectId(campaignId);
    const characterOid = new ObjectId(characterId);

    // Verify campaign exists
    const campaign = await campaignsCollection(db).findOne({ _id: campaignOid });

    if (!campaign) {
      return errorResponse(404, "Campaign not found");
    }

    // Verify character exists
    const character = await charactersCollection(db).findOne({ _id: characterOid });

    if (!character) {
      return errorResponse(404, "Character not found");
    }

    // Assign manager. Admin assignment REPLACES the roster with a single
    // manager rather than appending — it is an override tool, and leaving a
    // partially-overridden list would be more confusing than a clean reset.
    // Legacy pair stays mirrored to managers[0] (see campaigns/access.ts).
    const now = new Date();
    await campaignsCollection(db).updateOne(
      { _id: campaignOid },
      {
        $set: {
          managers: [{ userId: character.userId, characterId: character._id, appointedAt: now }],
          managerId: character.userId,
          managerCharacterId: character._id,
          updatedAt: now,
        },
      }
    );

    return NextResponse.json({
      success: true,
      campaign: {
        id: campaignOid.toString(),
        managerId: character.userId.toString(),
        managerCharacterId: character._id.toString(),
        managerName: character.name,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(request: Request, { params }: RouteParams) {
  try {
    const { id: campaignId } = await params;

    if (!ObjectId.isValid(campaignId)) {
      return errorResponse(400, "Invalid campaign ID");
    }

    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const campaignOid = new ObjectId(campaignId);

    await campaignsCollection(db).updateOne(
      { _id: campaignOid },
      {
        $set: {
          managers: [],
          managerId: null,
          managerCharacterId: null,
          updatedAt: new Date(),
        },
      }
    );

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}

import { withNoStore } from "@/lib/api/withNoStore";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { getAuthUserWithCharacter, type AuthUserWithCharacter } from "@/lib/auth"; // Optional auth - intentionally uses getAuthUserWithCharacter()
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getCampaignDetail } from "@/lib/campaigns/queries/campaignQueries";
import { ObjectId } from "mongodb";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// GET /api/campaigns/[id] - Returns campaign details with access-level-appropriate fog of war applied.
// Auth: public
// Errors: 400, 404
async function handleGET({ params }: RouteParams) {
  try {
    const { id: campaignId } = await params;

    if (!ObjectId.isValid(campaignId)) {
      return errorResponse(400, "Invalid campaign ID");
    }

    // Auth is optional - public can view with fog of war.
    let user: AuthUserWithCharacter | null = null;
    try {
      user = await getAuthUserWithCharacter();
    } catch {
      // Not authenticated - will see public fog of war.
    }

    const db = await getDb();
    const campaign = await getCampaignDetail(db, new ObjectId(campaignId), user);
    return NextResponse.json({ campaign });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(async (request: Request, context: RouteParams) => {
  const response = await handleGET(context);
  response.headers.set("Cache-Control", "private, no-store, no-transform");
  return response;
});

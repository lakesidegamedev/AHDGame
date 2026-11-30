import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { withNoStore } from "@/lib/api/withNoStore";
import { usersCollection } from "@/lib/db/repositories/users";
import { getPlayerBannerAdsCollection } from "@/lib/db/collections/playerBannerAds";

export const POST = withNoStore(async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const rateLimit = checkRateLimit(`hide-player-ad:${auth.user.userId}`, 30, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const { id } = await params;
    if (!/^[0-9a-f]{24}$/i.test(id)) return errorResponse(400, "Invalid ad ID.");
    const db = await getDb();
    const adId = new ObjectId(id);
    const ads = await getPlayerBannerAdsCollection(db);
    if (!(await ads.findOne({ _id: adId }, { projection: { _id: 1 } }))) {
      return errorResponse(404, "Advertisement not found.");
    }
    const updated = await usersCollection(db).updateOne(
      { _id: new ObjectId(auth.user.userId) },
      { $addToSet: { hiddenPlayerBannerAdIds: adId } }
    );
    if (!updated.matchedCount) return errorResponse(401, "Account is no longer available.");
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

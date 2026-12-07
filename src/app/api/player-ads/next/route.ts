import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getAuthUser } from "@/lib/auth";
import { getDb } from "@/lib/mongodb";
import { usersCollection } from "@/lib/db/repositories/users";
import { withNoStore } from "@/lib/api/withNoStore";
import { getPlayerBannerAdsCollection } from "@/lib/db/collections/playerBannerAds";
import { handleRouteError, errorResponse } from "@/lib/api/errors";

// GET /api/player-ads/next — returns the active ad with the lowest viewCount.
// Public endpoint — no auth required.
async function selectAd() {
  try {
    const viewer = await getAuthUser();
    const db = await getDb();
    const user = viewer
      ? await usersCollection(db).findOne(
          { _id: new ObjectId(viewer.userId) },
          { projection: { hiddenPlayerBannerAdIds: 1 } }
        )
      : null;
    if (viewer && !user) return errorResponse(401, "Account is no longer available.");
    const ads = await getPlayerBannerAdsCollection(db);
    // Only admin-approved ads may serve publicly (Google ads share these
    // pages). Legacy docs without moderationStatus predate the gate and are
    // grandfathered as approved.
    const ad = await ads.findOne(
      {
        isActive: true,
        ...(user?.hiddenPlayerBannerAdIds?.length
          ? { _id: { $nin: user.hiddenPlayerBannerAdIds } }
          : {}),
        $or: [{ moderationStatus: "approved" }, { moderationStatus: { $exists: false } }],
      },
      {
        sort: { viewCount: 1, createdAt: 1 },
        projection: {
          _id: 1,
          imageUrl: 1,
          linkUrl: 1,
          altText: 1,
          characterName: 1,
          viewCount: 1,
        },
      }
    );

    if (!ad) {
      return NextResponse.json({ ad: null });
    }

    return NextResponse.json({
      ad: {
        _id: ad._id.toString(),
        imageUrl: ad.imageUrl,
        linkUrl: ad.linkUrl ?? null,
        altText: ad.altText ?? null,
        characterName: ad.characterName,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(async function GET() {
  const response = await selectAd();
  response.headers.set("Cache-Control", "private, no-store, no-transform");
  response.headers.append("Vary", "Cookie");
  return response;
});

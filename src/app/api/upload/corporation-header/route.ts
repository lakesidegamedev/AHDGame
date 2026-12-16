import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { requireCeoOrDirectingParent } from "@/lib/api/corporations/resolveQuery";
import { writeParentBranding } from "@/lib/corporations/subsidiaries/parentBrandingWrite";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { optimizeImage, IMAGE_PRESETS } from "@/lib/imageOptimize";
import { isR2Enabled, uploadFile, deleteFileByUrl } from "@/lib/r2";
import { assertLocalUploadsAllowed } from "@/lib/config/localUploads";
import { parseFormData } from "@/lib/api/validate";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const MAX_SIZE = 4 * 1024 * 1024; // 4 MB (banner assets)

async function removeStoredHeader(url: string | undefined, corporationId: ObjectId): Promise<void> {
  if (!url) return;
  try {
    const prefix = `corporation-headers/${corporationId.toString()}-`;
    if (isR2Enabled()) {
      if (new URL(url).pathname.includes(`/${prefix}`)) await deleteFileByUrl(url);
    } else {
      const localPrefix = `/api/uploads/${prefix}`;
      if (!url.startsWith(localPrefix)) return;
      const filename = url.split("/").at(-1)!;
      if (!/^[a-f0-9-]+\.(png|jpg|jpeg|webp|gif)$/.test(filename)) return;
      const fs = await import("fs/promises");
      const path = await import("path");
      await fs.unlink(path.join(process.cwd(), "uploads", "corporation-headers", filename));
    }
  } catch {
    /* Cleanup must not affect the saved banner. */
  }
}

// POST /api/upload/corporation-header — Uploads a corporation hero banner image; the requester must be the active CEO of the corporation.
// Auth: requireBasicAuth
// Errors: 400, 401, 403, 429
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/upload/corporation-header:${auth.user.userId}`,
      10,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseFormData(request);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const formData = parsed.data;
    const file = formData.get("file");
    const corpIdRaw = formData.get("corporationId");

    if (!corpIdRaw || typeof corpIdRaw !== "string") {
      return errorResponse(400, "corporationId is required");
    }

    if (!file || !(file instanceof Blob)) {
      return errorResponse(400, "No file uploaded");
    }
    if (!ALLOWED_TYPES.has(file.type)) {
      return errorResponse(400, "Only JPEG, PNG, WebP, and GIF images are allowed.");
    }
    if (file.size > MAX_SIZE) {
      return errorResponse(400, "File must be under 4 MB.");
    }

    let corpObjectId: ObjectId;
    try {
      corpObjectId = new ObjectId(corpIdRaw);
    } catch {
      return errorResponse(400, "Invalid corporation id");
    }

    const db = await getDb();
    const corporation = await corporationsCollection(db).findOne(
      { _id: corpObjectId },
      {
        projection: {
          _id: 1,
          userId: 1,
          ceoId: 1,
          ceoType: 1,
          ceoVacant: 1,
          caretakerCeo: 1,
          countryOwnerId: 1,
          subsidiaryFormalizedAtTurn: 1,
          "shareholders.corporationId": 1,
          "shareholders.shares": 1,
          "shareholders.superShares": 1,
          superShareMultiplier: 1,
          totalShares: 1,
          publicFloat: 1,
          pendingIpoShares: 1,
          "pendingShareIssuance.issuedUpfront": 1,
          "pendingShareIssuance.source": 1,
          "pendingShareIssuance.remainingShares": 1,
          headerImageUrl: 1,
        },
      }
    );
    if (!corporation) return errorResponse(403, "You are not the CEO of this corporation");
    const authorization = await requireCeoOrDirectingParent(db, corporation, auth.user);
    if (!authorization.ok) return authorization.response;

    // Optimize: resize and convert to WebP (GIFs preserved as-is)
    const rawBuffer = Buffer.from(await file.arrayBuffer());
    const { buffer: optimized, ext } = await optimizeImage(
      rawBuffer,
      file.type,
      IMAGE_PRESETS.corporationHeader
    );

    const timestamp = randomUUID();
    let url: string;

    if (isR2Enabled()) {
      url = await uploadFile(
        `corporation-headers/${corporation._id.toString()}-${timestamp}.${ext}`,
        optimized
      );
    } else {
      assertLocalUploadsAllowed();
      const fs = await import("fs/promises");
      const path = await import("path");

      const uploadsDir = path.join(process.cwd(), "uploads", "corporation-headers");
      await fs.mkdir(uploadsDir, { recursive: true });

      const filename = `${corporation._id.toString()}-${timestamp}.${ext}`;
      const filePath = path.join(uploadsDir, filename);
      await fs.writeFile(filePath, optimized);

      url = `/api/uploads/corporation-headers/${filename}`;
    }

    const update = { $set: { headerImageUrl: url, updatedAt: new Date() } };
    const saved = authorization.directingParentId
      ? await writeParentBranding(
          db,
          auth.user,
          corporation._id,
          authorization.directingParentId,
          { headerImageUrl: corporation.headerImageUrl ?? null },
          update
        )
      : (
          await corporationsCollection(db).updateOne(
            {
              _id: corporation._id,
              ceoId: corporation.ceoId ?? null,
              userId: corporation.userId ?? null,
              ceoVacant: { $ne: true },
              ...(corporation.headerImageUrl != null
                ? { headerImageUrl: corporation.headerImageUrl }
                : {
                    $or: [
                      { headerImageUrl: { $exists: false } },
                      { headerImageUrl: { $type: "null" as const } },
                    ],
                  }),
            },
            update
          )
        ).matchedCount === 1;
    if (!saved) {
      await removeStoredHeader(url, corporation._id);
      return errorResponse(409, "The corporation or CEO changed. Refresh and try again.");
    }
    if (corporation.headerImageUrl !== url)
      await removeStoredHeader(corporation.headerImageUrl, corporation._id);

    return NextResponse.json({ url });
  } catch (error) {
    return handleRouteError(error);
  }
}

/**
 * POST /api/upload/news-image
 *
 * Multipart field "file" — JPEG/PNG/WebP, max 8 MB. Optimized to a wide hero (newsHero preset).
 * Stores on Vercel Blob as news-images/{characterId}-{timestamp}.webp or local uploads in dev.
 *
 * Returns { url } — absolute Blob URL or same-origin path /api/uploads/news-images/...
 * Auth: requireBasicAuth + character
 * Errors: 400, 401, 403, 429
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseFormData } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { optimizeImage, IMAGE_PRESETS } from "@/lib/imageOptimize";
import { isR2Enabled, uploadFile } from "@/lib/r2";
import { assertLocalUploadsAllowed } from "@/lib/config/localUploads";
import { charactersCollection } from "@/lib/db/repositories/characters";

const ALLOWED_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_SIZE = 8 * 1024 * 1024;

export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/upload/news-image:${auth.user.userId}`, 15, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseFormData(request);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const formData = parsed.data;

    const file = formData.get("file");
    if (!file || !(file instanceof Blob)) {
      return errorResponse(400, "No file uploaded");
    }
    if (!ALLOWED_TYPES.has(file.type)) {
      return errorResponse(400, "Only PNG, JPEG, and WebP images are allowed for news images.");
    }
    if (file.size > MAX_SIZE) {
      return errorResponse(400, "Image must be under 8 MB.");
    }

    const db = await getDb();
    const character = await charactersCollection(db).findOne(
      { userId: new ObjectId(auth.user.userId) },
      { projection: { _id: 1 } }
    );
    if (!character) {
      return errorResponse(403, "Character required");
    }

    const rawBuffer = Buffer.from(await file.arrayBuffer());
    const { buffer: optimized, ext } = await optimizeImage(
      rawBuffer,
      file.type,
      IMAGE_PRESETS.newsHero
    );

    const timestamp = Date.now();
    const cid = character._id.toString();
    let url: string;

    if (isR2Enabled()) {
      url = await uploadFile(`news-images/${cid}-${timestamp}.${ext}`, optimized);
    } else {
      assertLocalUploadsAllowed();
      const fs = await import("fs/promises");
      const path = await import("path");
      const dir = path.join(process.cwd(), "uploads", "news-images");
      await fs.mkdir(dir, { recursive: true });
      const filename = `${cid}-${timestamp}.${ext}`;
      await fs.writeFile(path.join(dir, filename), optimized);
      url = `/api/uploads/news-images/${filename}`;
    }

    return NextResponse.json({ url });
  } catch (error) {
    return handleRouteError(error);
  }
}

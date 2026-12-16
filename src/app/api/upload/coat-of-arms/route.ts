import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import type { User } from "@/lib/db/types/user";
import type { ImperialCharacter } from "@/lib/db/types/imperialCharacter";
import { optimizeImage, IMAGE_PRESETS } from "@/lib/imageOptimize";
import { isR2Enabled, uploadFile, deleteByPrefix } from "@/lib/r2";
import { assertLocalUploadsAllowed } from "@/lib/config/localUploads";
import { parseFormData } from "@/lib/api/validate";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { usersCollection } from "@/lib/db/repositories/users";

const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_SIZE = 2 * 1024 * 1024; // 2 MB

/**
 * POST /api/upload/coat-of-arms — Uploads a coat of arms image for an imperial character.
 * Auth: requireBasicAuth + must have an active imperial character.
 * Errors: 400 (no file, invalid type, no imperial char), 401, 429.
 */
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const rateLimit = checkRateLimit(`api/upload/coat-of-arms:${authUser.userId}`, 10, 60000);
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
      return errorResponse(400, "Only JPEG, PNG, and WebP images are allowed.");
    }
    if (file.size > MAX_SIZE) {
      return errorResponse(400, "File must be under 2 MB.");
    }

    const db = await getDb();
    const user = await usersCollection(db).findOne({ _id: new ObjectId(authUser.userId) });

    if (!user?.activeImperialCharacterId) {
      return errorResponse(400, "No imperial character found for this account");
    }

    const imperial = await imperialCharactersCollection(db).findOne({
      _id: user.activeImperialCharacterId,
      userId: new ObjectId(authUser.userId),
    });

    if (!imperial) {
      return errorResponse(400, "Imperial character not found");
    }

    const rawBuffer = Buffer.from(await file.arrayBuffer());
    const { buffer: optimized, ext } = await optimizeImage(
      rawBuffer,
      file.type,
      IMAGE_PRESETS.coatOfArms
    );

    const timestamp = Date.now();
    let url: string;

    if (isR2Enabled()) {
      try {
        await deleteByPrefix(`coat-of-arms/${imperial._id.toString()}`);
      } catch {
        /* ignore */
      }

      url = await uploadFile(
        `coat-of-arms/${imperial._id.toString()}-${timestamp}.${ext}`,
        optimized
      );
    } else {
      assertLocalUploadsAllowed();
      const fs = await import("fs/promises");
      const path = await import("path");

      const uploadsDir = path.join(process.cwd(), "uploads", "coat-of-arms");
      await fs.mkdir(uploadsDir, { recursive: true });

      try {
        const files = await fs.readdir(uploadsDir);
        const charPrefix = imperial._id.toString();
        const oldFiles = files.filter((f) => f.startsWith(charPrefix));
        await Promise.all(oldFiles.map((f) => fs.unlink(path.join(uploadsDir, f)).catch(() => {})));
      } catch {
        /* ignore */
      }

      const filename = `${imperial._id.toString()}-${timestamp}.${ext}`;
      const filePath = path.join(uploadsDir, filename);
      await fs.writeFile(filePath, optimized);

      url = `/api/uploads/coat-of-arms/${filename}`;
    }

    await imperialCharactersCollection(db).updateOne(
      { _id: imperial._id },
      { $set: { coatOfArmsUrl: url, updatedAt: new Date() } }
    );

    return NextResponse.json({ url });
  } catch (error) {
    return handleRouteError(error);
  }
}

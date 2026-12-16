import { assertLocalUploadsAllowed } from "@/lib/config/localUploads";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseFormData, parseJsonBody } from "@/lib/api/validate";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { containsBlockedName } from "@/lib/moderation";
import { MIN_UNION_NAME_LENGTH, MAX_UNION_NAME_LENGTH } from "@/lib/unions/unionFounding";
import { resolveOwnedUnion } from "@/lib/unions/commands/unionActions";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { optimizeImage, IMAGE_PRESETS } from "@/lib/imageOptimize";
import { isR2Enabled, uploadFile, deleteFileByUrl } from "@/lib/r2";

const nameSchema = z.object({
  name: z
    .string()
    .trim()
    .min(MIN_UNION_NAME_LENGTH)
    .max(MAX_UNION_NAME_LENGTH)
    .refine((v) => !containsBlockedName(v), "Union name contains prohibited language"),
});
const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
type Params = { params: Promise<{ id: string }> };

async function authorize(params: Params["params"]) {
  const auth = await requireAuthWithCharacter();
  if (!auth.ok) return { ok: false as const, response: auth.response };
  const rate = checkRateLimit(`union-branding:${auth.user.userId}`, 10, 60000);
  if (!rate.ok) return { ok: false as const, response: rateLimitResponse(rate.retryAfter) };
  const { id } = await params;
  const db = await getDb();
  const result = await resolveOwnedUnion(db, auth.user.character, id);
  if (!result.ok)
    return { ok: false as const, response: errorResponse(result.status, result.error) };
  if (result.union.ownerType === "npp")
    return {
      ok: false as const,
      response: errorResponse(403, "Only the human union leader can change its identity."),
    };
  return { ok: true as const, db, union: result.union, character: auth.user.character };
}

export async function PATCH(request: Request, { params }: Params) {
  try {
    const auth = await authorize(params);
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, nameSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { union, db, character } = auth;
    const names = await unionsCollection(db)
      .find(
        { countryId: union.countryId, sectorType: union.sectorType },
        { projection: { name: 1 } }
      )
      .toArray();
    if (
      names.some(
        (other) =>
          !other._id.equals(union._id) &&
          (other.name ?? "").trim().toLowerCase() === parsed.data.name.toLowerCase()
      )
    )
      return errorResponse(
        409,
        "A union with this name already exists in this country and industry."
      );
    const result = await unionsCollection(db).updateOne(
      { _id: union._id, ownerId: character._id, ownerType: { $ne: "npp" } },
      { $set: { name: parsed.data.name, updatedAt: new Date() } }
    );
    if (!result.matchedCount)
      return errorResponse(409, "Union leadership changed. Reload and try again.");
    return NextResponse.json({ success: true, name: parsed.data.name });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const auth = await authorize(params);
    if (!auth.ok) return auth.response;
    const parsed = await parseFormData(request);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const file = parsed.data.get("file");
    if (!(file instanceof Blob)) return errorResponse(400, "No file uploaded");
    if (!allowedTypes.has(file.type))
      return errorResponse(400, "Only JPEG, PNG, WebP, and GIF images are allowed.");
    if (file.size > 2 * 1024 * 1024) return errorResponse(400, "File must be under 2 MB.");
    const { buffer, ext } = await optimizeImage(
      Buffer.from(await file.arrayBuffer()),
      file.type,
      IMAGE_PRESETS.partyLogo
    );
    const filename = `${auth.union._id.toString()}-${randomUUID()}.${ext}`;
    const remote = isR2Enabled();
    let url: string;
    let localPath: string | undefined;
    if (remote) url = await uploadFile(`union-logos/${filename}`, buffer);
    else {
      assertLocalUploadsAllowed();
      const fs = await import("fs/promises");
      const path = await import("path");
      const dir = path.join(process.cwd(), "uploads", "union-logos");
      await fs.mkdir(dir, { recursive: true });
      localPath = path.join(dir, filename);
      await fs.writeFile(localPath, buffer);
      url = `/api/uploads/union-logos/${filename}`;
    }
    const result = await unionsCollection(auth.db).updateOne(
      { _id: auth.union._id, ownerId: auth.character._id, ownerType: { $ne: "npp" } },
      { $set: { logoUrl: url, updatedAt: new Date() } }
    );
    if (!result.matchedCount) {
      if (remote) await deleteFileByUrl(url).catch(() => {});
      else if (localPath) await (await import("fs/promises")).unlink(localPath).catch(() => {});
      return errorResponse(409, "Union leadership changed. Reload and try again.");
    }
    return NextResponse.json({ success: true, logoUrl: url });
  } catch (error) {
    return handleRouteError(error);
  }
}

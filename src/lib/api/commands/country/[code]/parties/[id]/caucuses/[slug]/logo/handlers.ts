import { assertLocalUploadsAllowed } from "@/lib/config/localUploads";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseFormData } from "@/lib/api/validate";
import { findPartyBySequentialId, parseCountryParam } from "@/lib/db/partyLookup";
import { findCaucusBySlug } from "@/lib/db/caucusLookup";
import { caucusesCollection } from "@/lib/db/repositories/caucuses";
import { optimizeImage, IMAGE_PRESETS } from "@/lib/imageOptimize";
import { isR2Enabled, uploadFile } from "@/lib/r2";
import { PARTY_LOGO_ALLOWED_TYPES, PARTY_LOGO_MAX_SIZE } from "@/lib/partyLogoStorage";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string; slug: string }> }
) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const limit = checkRateLimit(`api/upload/caucus-logo:${auth.user.userId}`, 10, 60000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const { code, id, slug } = await params;
    const country = parseCountryParam(code);
    if (!country) return errorResponse(400, "Invalid country code");
    const parsed = await parseFormData(request);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const file = parsed.data.get("file");
    if (!(file instanceof Blob)) return errorResponse(400, "No file uploaded");
    if (!PARTY_LOGO_ALLOWED_TYPES.has(file.type))
      return errorResponse(400, "Only JPEG, PNG, WebP, and GIF images are allowed.");
    if (file.size > PARTY_LOGO_MAX_SIZE) return errorResponse(400, "File must be under 2 MB.");
    const db = await getDb();
    const party = await findPartyBySequentialId(db, id, country);
    if (!party) return errorResponse(404, "Party not found");
    const resolved = await findCaucusBySlug(db, country, String(party.sequentialId), slug);
    if (!resolved) return errorResponse(404, "Caucus not found");
    const caucus = resolved.caucus;
    if (!caucus.chairId?.equals(auth.user.character._id))
      return errorResponse(403, "Only the caucus chair can upload a logo.");
    const { buffer, ext } = await optimizeImage(
      Buffer.from(await file.arrayBuffer()),
      file.type,
      IMAGE_PRESETS.partyLogo
    );
    const filename = `caucus-${caucus._id.toString()}-${crypto.randomUUID()}.${ext}`;
    let url: string;
    if (isR2Enabled()) url = await uploadFile(`party-logos/${filename}`, buffer);
    else {
      assertLocalUploadsAllowed();
      const fs = await import("fs/promises");
      const path = await import("path");
      const dir = path.join(process.cwd(), "uploads", "party-logos");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, filename), buffer);
      url = `/api/uploads/party-logos/${filename}`;
    }
    const result = await caucusesCollection(db).updateOne(
      { _id: caucus._id, chairId: auth.user.character._id, disbandedAt: null },
      { $set: { logoUrl: url, updatedAt: new Date() } }
    );
    if (!result.matchedCount)
      return errorResponse(409, "Caucus chair changed; upload was not applied.");
    return NextResponse.json({ url });
  } catch (error) {
    return handleRouteError(error);
  }
}
